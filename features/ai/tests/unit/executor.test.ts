import type { Kysely } from "kysely";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { FeatureToolProvider } from "#layers/ai/server/lib/tools/define";
import type { ChatTablePart } from "#layers/ai/shared/chat";
import type { OpenAICompletionRequest, OpenAIToolCall } from "#layers/ai/shared/openai";
import type { AgentExecution, AgentToolCall, ChatMessage, ChatTable, NewAgent } from "#layers/ai/shared/schema";
import type { AuthUser } from "#layers/core/server/lib/authn/strategies";
import type { Database } from "#layers/core/shared/schema";
import { AgentExecutor } from "#layers/ai/server/lib/agents/executor";
import {
  MaxIterationsError,
  MaxOutputTokensError,
  MCPAuthorizationError,
  RefusalError,
  TimeoutError,
} from "#layers/ai/server/lib/errors";
import { withAuthorization } from "#layers/ai/server/lib/mcp/authorization";
import { loadTable } from "#layers/ai/server/lib/tables";
import { getToolProviders } from "#layers/ai/server/lib/tools";
import { AiRolePermissions } from "#layers/ai/shared/rbac";
import {
  closeDb,
  createAiTestDb,
  insertAgent,
  insertChatSession,
  insertLlmProvider,
  insertMcpServer,
  insertSkill,
  insertUsers,
} from "#layers/ai/tests/unit/helpers/db";
import { decodeRequestBody } from "#layers/ai/tests/unit/helpers/http";
import { chatCompletion, chatCompletionStream } from "#layers/ai/tests/unit/helpers/llm";
import { fetchEndpoint } from "#layers/core/server/lib/http";
import { CoreRolePermissions, Roles } from "#layers/core/shared/rbac";

vi.mock("#layers/core/server/lib/http", { spy: true });
vi.mock("#layers/ai/server/lib/tools", { spy: true });
vi.mock("#layers/ai/server/lib/mcp/authorization", { spy: true });

// Stand-in tools of another feature include one that tells what it does and others that show a chart or a table
const provider: FeatureToolProvider = {
  name: "notes",
  feature: "notes",
  label: "notes.tools.label",
  load: () => {
    return Promise.resolve({
      tools: [
        {
          name: "notes_read",
          description: "Read a note",
          parameters: { type: "object", properties: { note: { type: "string" } }, required: ["note"] },
          execute: (args) => Promise.resolve(`Content of ${String(args.note)}: ${"hello ".repeat(100)}`),
          describe: (args) => `Reads the note "${String(args.note)}"`,
        },
        {
          name: "notes_export",
          description: "Export the notes",
          parameters: { type: "object", properties: {} },
          execute: () => Promise.resolve("note ".repeat(1000)),
        },
        {
          name: "notes_count",
          description: "Count the notes",
          parameters: { type: "object", properties: {} },
          execute: () => Promise.resolve("3"),
        },
        {
          name: "notes_scan",
          description: "Scan a note",
          parameters: { type: "object", properties: {} },
          execute: () => Promise.resolve("Scanned \ud83d\0"),
        },
        {
          name: "notes_chart",
          description: "Chart the notes",
          parameters: { type: "object", properties: { points: { type: "number" } } },
          execute: (args, context) => {
            const data = Array<number>(Number(args.points ?? 1)).fill(3);
            context.show?.({ type: "chart", name: "Notes", option: { series: [{ type: "bar", data }] } });
            return Promise.resolve("Shown");
          },
        },
        {
          name: "notes_table",
          description: "List the notes",
          parameters: { type: "object", properties: { rows: { type: "number" } } },
          execute: (args, context) => {
            const rows = Array.from({ length: Number(args.rows) }, (_, index) => [`note ${String(index)}`]);
            context.show?.({ type: "table", name: "Notes", columns: ["note"], rows });
            return Promise.resolve("Shown");
          },
        },
      ],
    });
  },
};
vi.mocked(getToolProviders).mockReturnValue([provider]);

let db: Kysely<Database>;
let llmProviderId: string;

const alice = crypto.randomUUID();
const bob = crypto.randomUUID();
const admin = {
  id: alice,
  groups: [],
  permissions: [...CoreRolePermissions[Roles.Admin], ...AiRolePermissions[Roles.Admin]],
} as unknown as AuthUser;
const member = {
  id: bob,
  groups: [],
  permissions: [...CoreRolePermissions[Roles.Member], ...AiRolePermissions[Roles.Member]],
} as unknown as AuthUser;

const readNote = { id: "call-1", type: "function", function: { name: "notes_read", arguments: '{"note":"a"}' } };
const countNotes = { id: "call-2", type: "function", function: { name: "notes_count", arguments: "{}" } };
const chartNotes = { id: "call-3", type: "function", function: { name: "notes_chart", arguments: "{}" } };
const listNotes = (rows: number): OpenAIToolCall => {
  return { id: "call-4", type: "function", function: { name: "notes_table", arguments: JSON.stringify({ rows }) } };
};
const callSkill = (name: string): OpenAIToolCall => {
  return { id: "call-5", type: "function", function: { name: `skill_${name}`, arguments: "{}" } };
};

beforeAll(async () => {
  db = await createAiTestDb();
  await insertUsers(db, { alice, bob });
  llmProviderId = await insertLlmProvider(db, "executor-provider");
});

afterEach(() => {
  vi.mocked(fetchEndpoint).mockReset();
});

afterAll(async () => {
  await closeDb();
});

interface TestChat {
  sessionId: string;
  agentId: string;
  user: AuthUser;
}

// A chat with a new agent that answers briefly with the tools of the notes unless the settings say otherwise
const createChat = async (settings: Partial<NewAgent> = {}, user: AuthUser = admin): Promise<TestChat> => {
  const agentId = await insertAgent(db, `agent-${crypto.randomUUID()}`, {
    instructions: "Be brief.",
    llmProviderId,
    toolProviders: ["notes"],
    streaming: false,
    ...settings,
  });
  const sessionId = await insertChatSession(db, user.id, { agentId });
  return { sessionId, agentId, user };
};

const fakeModel = (responses: Response[]): OpenAICompletionRequest[] => {
  const requests: OpenAICompletionRequest[] = [];
  vi.mocked(fetchEndpoint).mockImplementation((_url, init = {}) => {
    requests.push(JSON.parse(decodeRequestBody(init.body) ?? "") as OpenAICompletionRequest);
    return Promise.resolve(responses.shift() ?? Response.error());
  });
  return requests;
};

const answer = (content: string | null, toolCalls?: unknown[], finishReason = "stop"): Response => {
  return Response.json(chatCompletion({ content, tool_calls: toolCalls }, finishReason));
};

const streamedAnswer = (deltas: Record<string, unknown>[]): Response => {
  return new Response(chatCompletionStream(deltas));
};

const decoder = new TextDecoder();

interface TestAnswer {
  tokens: string;
  parts: unknown[];
  error: unknown;
}

const send = async ({ sessionId, agentId, user }: TestChat, message: string): Promise<TestAnswer> => {
  const executor = new AgentExecutor({ sessionId, user, message });

  let tokens = "";
  const parts: unknown[] = [];
  let error: unknown;
  try {
    for await (const bytes of executor.executeStream(agentId)) {
      const [, event, data] = /^event: (.*)\ndata: (.*)\n\n$/.exec(decoder.decode(bytes)) ?? [];
      if (event === "token" && data) {
        tokens += JSON.parse(data) as string;
      } else if (event === "part" && data) {
        parts.push(JSON.parse(data));
      }
    }
  } catch (caught) {
    error = caught;
  }

  return { tokens, parts, error };
};

const answers = ({ sessionId }: TestChat): Promise<Pick<ChatMessage, "content" | "items">[]> => {
  return db
    .selectFrom("aiChatMessages")
    .select(["content", "items"])
    .where("sessionId", "=", sessionId)
    .where("role", "=", "assistant")
    .orderBy("createdAt")
    .execute();
};

const executions = ({ sessionId }: TestChat): Promise<Pick<AgentExecution, "status" | "errorMessage">[]> => {
  return db
    .selectFrom("aiAgentExecutions")
    .select(["status", "errorMessage"])
    .where("sessionId", "=", sessionId)
    .orderBy("createdAt")
    .execute();
};

const tables = ({ sessionId }: TestChat): Promise<Pick<ChatTable, "id">[]> => {
  return db.selectFrom("aiChatTables").select("id").where("sessionId", "=", sessionId).execute();
};

const notesToolCalls = ({
  sessionId,
}: TestChat): Promise<Pick<AgentToolCall, "toolName" | "arguments" | "result" | "errorMessage">[]> => {
  return db
    .selectFrom("aiAgentToolCalls")
    .innerJoin("aiAgentExecutions", "aiAgentExecutions.id", "aiAgentToolCalls.executionId")
    .select(["toolName", "arguments", "result", "aiAgentToolCalls.errorMessage"])
    .where("sessionId", "=", sessionId)
    .where("toolProvider", "=", "notes")
    .execute();
};

const roles = (request?: OpenAICompletionRequest): string[] => {
  return (request?.messages ?? []).map((message) => (message.tool_calls ? `${message.role} with tools` : message.role));
};

describe("agent executor", () => {
  it("keeps the tool calls of an answer for the next turns", async () => {
    const chat = await createChat();

    const requests = fakeModel([answer(null, [readNote]), answer("The note says hello.")]);
    const { tokens, parts } = await send(chat, "What does the note a say?");

    expect(tokens).toBe("The note says hello.");
    expect(parts).toEqual([{ type: "tool", id: "call-1", name: "notes_read", description: 'Reads the note "a"' }]);
    expect(requests[1]?.messages.slice(-2)).toMatchObject([
      { role: "assistant", tool_calls: [{ id: "call-1", function: { name: "notes_read" } }] },
      { role: "tool", tool_call_id: "call-1", content: expect.stringContaining("Content of a") as string },
    ]);
    expect(await answers(chat)).toEqual([
      {
        content: "The note says hello.",
        items: [
          {
            type: "function_call",
            call_id: "call-1",
            name: "notes_read",
            arguments: '{"note":"a"}',
            description: 'Reads the note "a"',
          },
          {
            type: "function_call_output",
            call_id: "call-1",
            output: expect.stringContaining("Content of a") as string,
          },
          { type: "message", role: "assistant", content: "The note says hello." },
        ],
      },
    ]);

    const nextRequests = fakeModel([answer("Bye.")]);
    await send(chat, "Thanks, bye.");

    expect(roles(nextRequests[0])).toEqual(["system", "user", "assistant with tools", "tool", "assistant", "user"]);
  });

  it("sends the settings of the agent to the model", async () => {
    const chat = await createChat({ temperature: 0.2, maxTokens: 100, reasoningEffort: "low" });

    const requests = fakeModel([answer("Hello.")]);
    await send(chat, "Hi");

    expect(requests[0]).toMatchObject({ temperature: 0.2, max_completion_tokens: 100, reasoning_effort: "low" });
  });

  it("streams an answer with the provider data of its tool calls", async () => {
    const chat = await createChat({ streaming: true });
    const signature = { google: { thought_signature: "signature" } };

    const requests = fakeModel([
      streamedAnswer([{ role: "assistant", tool_calls: [{ ...readNote, index: 0, extra_content: signature }] }]),
      streamedAnswer([{ content: "The note " }, { content: "says hello." }]),
    ]);
    const { tokens } = await send(chat, "What does the note a say?");

    expect(tokens).toBe("The note says hello.");
    expect(requests[1]?.messages.at(-2)).toMatchObject({ tool_calls: [{ id: "call-1", extra_content: signature }] });
    expect((await answers(chat)).map((message) => message.items.map((item) => item.type))).toEqual([
      ["function_call", "function_call_output", "message"],
    ]);
  });

  it("only gives the model the skills that the user can use", async () => {
    const code = "export default async function () { return 1; }";
    const usable = await insertSkill(db, "usable", { code });
    const other = await insertSkill(db, "other", { code });
    await db.insertInto("aiSkillAccess").values({ skillId: usable, userId: bob, role: "user" }).execute();

    const chat = await createChat({ toolProviders: [] }, member);
    await db.insertInto("aiAgentAccess").values({ agentId: chat.agentId, userId: bob, role: "user" }).execute();
    await db
      .insertInto("aiAgentSkills")
      .values([
        { agentId: chat.agentId, skillId: usable },
        { agentId: chat.agentId, skillId: other },
      ])
      .execute();

    const requests = fakeModel([answer("Hello.")]);
    await send(chat, "Hi");

    expect(requests[0]?.tools?.map((tool) => tool.function.name)).toEqual(["skill_usable"]);
  });

  it("runs the feature tools of the agent in a skill tool and saves their calls", async () => {
    const chat = await createChat();
    const code = [
      "import { $notes_chart } from '/tools/index.js';",
      "export default async function () {",
      "  return await $notes_chart({ points: 2 });",
      "}",
    ].join("\n");
    const skillId = await insertSkill(db, "chart_notes", { code });
    await db.insertInto("aiAgentSkills").values({ agentId: chat.agentId, skillId }).execute();

    const requests = fakeModel([answer(null, [callSkill("chart_notes")]), answer("There are 3 notes.")]);
    const { parts } = await send(chat, "Chart the notes.");

    expect(requests[1]?.messages.at(-1)?.content).toBe("Shown");
    expect(parts).toEqual([{ type: "chart", name: "Notes", option: { series: [{ type: "bar", data: [3, 3] }] } }]);
    expect(await notesToolCalls(chat)).toEqual([
      { toolName: "notes_chart", arguments: '{"points":2}', result: "Shown", errorMessage: null },
    ]);
  });

  it("saves the failed feature tool calls of a skill tool", async () => {
    const chat = await createChat();
    const code = [
      "import { $notes_table } from '/tools/index.js';",
      "export default async function () {",
      "  return await $notes_table({ rows: 5001 });",
      "}",
    ].join("\n");
    const skillId = await insertSkill(db, "list_notes", { code });
    await db.insertInto("aiAgentSkills").values({ agentId: chat.agentId, skillId }).execute();

    const requests = fakeModel([answer(null, [callSkill("list_notes")]), answer("There are too many notes.")]);
    const { parts } = await send(chat, "List the notes.");

    expect(parts).toEqual([]);
    expect(requests[1]?.messages.at(-1)?.content).toContain("A table cannot have more than 5000 rows");
    expect(await notesToolCalls(chat)).toEqual([
      {
        toolName: "notes_table",
        arguments: '{"rows":5001}',
        result: null,
        errorMessage: expect.stringContaining("A table cannot have more than 5000 rows") as string,
      },
    ]);
  });

  it("does not give a skill tool the feature tools that the agent does not have", async () => {
    const chat = await createChat({ toolProviders: [] });
    const code = [
      "import { $notes_count } from '/tools/index.js';",
      "export default async function () {",
      "  return await $notes_count({});",
      "}",
    ].join("\n");
    const skillId = await insertSkill(db, "count_notes", { code });
    await db.insertInto("aiAgentSkills").values({ agentId: chat.agentId, skillId }).execute();

    const requests = fakeModel([answer(null, [callSkill("count_notes")]), answer("The notes are unavailable.")]);
    await send(chat, "Count the notes.");

    expect(requests[1]?.messages.at(-1)?.content).toContain("Module not found: /tools/index.js");
  });

  it("drops the tool calls that do not fit in the context", async () => {
    const chat = await createChat({ maxContextChars: 300 });

    fakeModel([answer(null, [readNote]), answer("The note says hello.")]);
    await send(chat, "What does the note a say?");

    const requests = fakeModel([answer("Bye.")]);
    await send(chat, "Thanks, bye.");

    expect(roles(requests[0])).toEqual(["system", "user", "assistant", "user"]);
  });

  it("saves the answer of an agent that finishes on its last iteration", async () => {
    const chat = await createChat({ maxIterations: 1 });

    fakeModel([answer("Hello.")]);
    const { error } = await send(chat, "Hi");

    expect(error).toBeUndefined();
    expect((await answers(chat)).map((message) => message.content)).toEqual(["Hello."]);
  });

  it("keeps an answer without text only when a tool call describes it", async () => {
    const counted = await createChat({ maxIterations: 1 });
    fakeModel([answer(null, [countNotes])]);
    const { error } = await send(counted, "How many notes are there?");

    expect(error).toBeInstanceOf(MaxIterationsError);
    expect(await answers(counted)).toEqual([]);

    const read = await createChat({ maxIterations: 1 });
    fakeModel([answer(null, [readNote])]);
    await send(read, "What does the note a say?");

    expect(await answers(read)).toMatchObject([
      {
        content: "",
        items: [{ type: "function_call", description: 'Reads the note "a"' }, { type: "function_call_output" }],
      },
    ]);
  });

  it("hides the tool calls of an agent that does not show them", async () => {
    const chat = await createChat({ showToolCalls: false });

    fakeModel([answer(null, [readNote]), answer("The note says hello.")]);
    const { parts } = await send(chat, "What does the note a say?");

    expect(parts).toEqual([]);
    expect((await answers(chat)).flatMap((message) => message.items)).toEqual([
      { type: "function_call", call_id: "call-1", name: "notes_read", arguments: '{"note":"a"}' },
      { type: "function_call_output", call_id: "call-1", output: expect.stringContaining("Content of a") as string },
      { type: "message", role: "assistant", content: "The note says hello." },
    ]);
  });

  it("keeps the charts of the tool calls with the answer", async () => {
    const chat = await createChat({ showToolCalls: false });
    const option = { series: [{ type: "bar", data: [3] }] };

    fakeModel([answer(null, [chartNotes]), answer("There are 3 notes.")]);
    const { parts } = await send(chat, "Chart the notes.");

    expect(parts).toEqual([{ type: "chart", name: "Notes", option }]);
    expect((await answers(chat)).flatMap((message) => message.items)).toMatchObject([
      { type: "function_call", name: "notes_chart", parts: [{ type: "chart", name: "Notes", option }] },
      { type: "function_call_output", output: "Shown" },
      { type: "message", content: "There are 3 notes." },
    ]);
  });

  it("stores the tables of the tool calls apart from the answer", async () => {
    const chat = await createChat({ showToolCalls: false });

    fakeModel([answer(null, [listNotes(150)]), answer("There are 150 notes.")]);
    const { parts } = await send(chat, "List the notes.");

    const [part] = parts as ChatTablePart[];
    expect(part).toMatchObject({ type: "table", name: "Notes", columns: ["note"], rowCount: 150 });
    expect(part?.rows).toHaveLength(100);
    expect((await answers(chat)).flatMap((message) => message.items)).toMatchObject([
      { type: "function_call", name: "notes_table", parts: [part] },
      { type: "function_call_output", output: "Shown" },
      { type: "message", content: "There are 150 notes." },
    ]);
    const tableId = part?.id ?? "";
    const notes = Array.from({ length: 150 }, (_, index) => [`note ${String(index)}`]);
    expect(await loadTable(tableId, admin)).toBe(JSON.stringify({ columns: ["note"], rows: notes }));

    // The table goes with its answer
    await db
      .deleteFrom("aiChatMessages")
      .where("sessionId", "=", chat.sessionId)
      .where("role", "=", "assistant")
      .execute();
    expect(await loadTable(tableId, admin)).toBeUndefined();
  });

  it("rejects the tables that exceed the limits", async () => {
    const chat = await createChat();

    const tooManyRows = fakeModel([answer(null, [listNotes(5001)]), answer("There are too many notes.")]);
    expect((await send(chat, "List every note.")).parts).toEqual([]);
    expect(tooManyRows[1]?.messages.at(-1)?.content).toContain("A table cannot have more than 5000 rows");

    const message = await db
      .insertInto("aiChatMessages")
      .values({ sessionId: chat.sessionId, role: "assistant", content: "" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("aiChatTables")
      .values({ sessionId: chat.sessionId, messageId: message.id, data: Buffer.from(""), size: 50_000_000 })
      .execute();

    const fullChat = fakeModel([answer(null, [listNotes(1)]), answer("The chat is full.")]);
    expect((await send(chat, "List one note.")).parts).toEqual([]);
    expect(fullChat[1]?.messages.at(-1)?.content).toContain("The tables of a chat cannot have more than");
    expect(await tables(chat)).toHaveLength(1);
  });

  it("discards the tables of the answers that were not saved", async () => {
    const chat = await createChat();
    await db
      .insertInto("aiChatTables")
      .values({ sessionId: chat.sessionId, data: Buffer.from(""), size: 10 })
      .execute();

    fakeModel([answer("Hello.")]);
    await send(chat, "Hi");

    expect(await tables(chat)).toEqual([]);
  });

  it("limits the size of what the tool calls show", async () => {
    const chat = await createChat({ maxToolPartsChars: 1000 });
    const chartManyNotes = (id: string): OpenAIToolCall => {
      return { id, type: "function", function: { name: "notes_chart", arguments: '{"points":300}' } };
    };

    const requests = fakeModel([
      answer(null, [chartManyNotes("call-4"), chartManyNotes("call-5")]),
      answer("That is too much to show."),
    ]);
    const { parts } = await send(chat, "Chart many notes, twice.");

    expect(parts).toHaveLength(1);
    expect(requests[1]?.messages.slice(-2)).toMatchObject([
      { role: "tool", tool_call_id: "call-4", content: "Shown" },
      {
        role: "tool",
        tool_call_id: "call-5",
        content: expect.stringContaining("cannot show the user more than 1000 characters") as string,
      },
    ]);
  });

  it("hides the tool calls of the specialists from a triage agent", async () => {
    const specialistId = await insertAgent(db, `agent-${crypto.randomUUID()}`, {
      instructions: "Be brief.",
      llmProviderId,
      toolProviders: ["notes"],
      streaming: false,
    });
    const chat = await createChat({ type: "triage", toolProviders: [] });
    await db
      .insertInto("aiTriageSpecialists")
      .values({ triageAgentId: chat.agentId, specialistAgentId: specialistId })
      .execute();
    const route = {
      id: "call-0",
      type: "function",
      function: { name: "route_to_specialist", arguments: JSON.stringify({ specialistId, routingReason: "Notes" }) },
    };

    fakeModel([answer(null, [route]), answer(null, [readNote]), answer("The note says hello.")]);
    await send(chat, "What does the note a say?");

    const requests = fakeModel([answer(null, [route]), answer("Bye.")]);
    await send(chat, "Thanks, bye.");

    expect(requests[0]?.tools?.map((tool) => tool.function.name)).toEqual(["route_to_specialist"]);
    expect(roles(requests[0])).toEqual(["system", "user", "assistant", "user"]);
    expect(roles(requests[1])).toEqual(["system", "user", "assistant with tools", "tool", "assistant", "user"]);
  });

  it("fails the answers that the model declines or leaves unfinished", async () => {
    const chat = await createChat();

    fakeModel([answer(null, undefined, "content_filter")]);
    const declined = await send(chat, "Do something that is not allowed");
    expect(declined.error).toBeInstanceOf(RefusalError);
    expect(await answers(chat)).toHaveLength(0);

    fakeModel([answer("Once upon a", undefined, "length")]);
    const cut = await send(chat, "Tell me a long story");
    expect(cut.error).toBeInstanceOf(MaxOutputTokensError);
    expect(cut.tokens).toBe("Once upon a");
    expect((await answers(chat)).map((row) => row.content)).toEqual(["Once upon a"]);

    expect((await executions(chat)).map((execution) => execution.status)).toEqual(["failed", "failed"]);
  });

  it("cancels the execution when the agent runs out of time", async () => {
    const chat = await createChat({ timeoutSec: 1 });
    const mcpServerId = await insertMcpServer(db, `mcp-${crypto.randomUUID()}`);
    await db.insertInto("aiAgentMcpServers").values({ agentId: chat.agentId, mcpServerId }).execute();

    vi.mocked(fetchEndpoint).mockImplementation((_url, init = {}) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason as Error);
        });
      });
    });
    const late = await send(chat, "Are you there?");
    expect(late.error).toBeInstanceOf(TimeoutError);
    expect(await executions(chat)).toEqual([{ status: "cancelled", errorMessage: "The operation timed out" }]);
  }, 3000);

  it("cancels the execution when the client stops reading", async () => {
    const chat = await createChat({ streaming: true });

    fakeModel([streamedAnswer([{ content: "One " }, { content: "two " }, { content: "three" }])]);
    const stopped = new AgentExecutor({ sessionId: chat.sessionId, user: admin, message: "Count to three" });
    const stream = stopped.executeStream(chat.agentId);
    await stream.next();
    await stream.return(undefined);
    expect(await executions(chat)).toEqual([{ status: "cancelled", errorMessage: "The operation was aborted" }]);

    fakeModel([streamedAnswer([{ content: "Four" }])]);
    const next = await send(chat, "And the next one?");
    expect(next.error).toBeUndefined();
    expect(next.tokens).toBe("Four");
  });

  it("fails the executions that stopped reporting activity", async () => {
    const chat = await createChat();
    const { sessionId, agentId } = chat;
    const execution = (lastActivityAt: Date): Promise<Pick<AgentExecution, "id">> => {
      return db
        .insertInto("aiAgentExecutions")
        .values({ sessionId, agentId, userId: alice, status: "running", startedAt: lastActivityAt, lastActivityAt })
        .returning("id")
        .executeTakeFirstOrThrow();
    };

    const alive = await execution(new Date());
    expect(await AgentExecutor.failAbandonedExecutions(db, sessionId)).toBe(0);

    await db
      .updateTable("aiAgentExecutions")
      .set({ lastActivityAt: new Date(Date.now() - 60 * 60 * 1000) })
      .where("id", "=", alive.id)
      .execute();
    expect(await AgentExecutor.failAbandonedExecutions(db, crypto.randomUUID())).toBe(0);
    expect(await AgentExecutor.failAbandonedExecutions(db, sessionId)).toBe(1);
    expect((await executions(chat)).map((row) => row.status)).toEqual(["failed"]);

    fakeModel([answer("Hello again.")]);
    expect((await send(chat, "Hello?")).tokens).toBe("Hello again.");
  });

  it("stores the tool responses as truncated for the model", async () => {
    const chat = await createChat({ maxToolResponseChars: 1000 });
    const exportNotes = { id: "call-4", type: "function", function: { name: "notes_export", arguments: "{}" } };

    const requests = fakeModel([answer(null, [exportNotes]), answer("Exported.")]);
    await send(chat, "Export the notes");

    const sent = requests[1]?.messages.find((message) => message.role === "tool")?.content;
    expect(sent).toContain("[Response truncated: 5000 characters, showing first 1000]");

    expect(await notesToolCalls(chat)).toEqual([
      { toolName: "notes_export", arguments: "{}", result: sent, errorMessage: null },
    ]);
  });

  it("truncates the tool responses to fit in the context", async () => {
    const chat = await createChat({ maxContextChars: 300 });

    const requests = fakeModel([answer(null, [readNote]), answer(null, [readNote]), answer("The note says hello.")]);
    await send(chat, "What does the note a say?");

    const sent = requests[2]?.messages.filter((message) => message.role === "tool").map((message) => message.content);
    expect(sent).toEqual([
      expect.stringContaining("[Response truncated: 614 characters") as string,
      "\n\n[Response truncated: 614 characters, showing first 0]",
    ]);
  });

  it.each([
    { label: "answers", streaming: false },
    { label: "streamed answers", streaming: true },
  ])("replaces the characters of $label that cannot be stored", async ({ streaming }) => {
    const chat = await createChat({ streaming });

    fakeModel([streaming ? streamedAnswer([{ content: "Scanned \u0000." }]) : answer("Scanned \u0000.")]);
    await send(chat, "Scan the note");

    expect((await answers(chat)).map((message) => message.content)).toEqual(["Scanned \uFFFD."]);
  });

  it("replaces the characters of tool responses that cannot be stored", async () => {
    const chat = await createChat();
    const scanNotes = { id: "call-5", type: "function", function: { name: "notes_scan", arguments: "{}" } };

    const requests = fakeModel([answer(null, [scanNotes]), answer("Scanned.")]);
    await send(chat, "Scan the note");

    expect(requests[1]?.messages.at(-1)?.content).toBe("Scanned \uFFFD\uFFFD");
    expect((await answers(chat)).map((message) => message.content)).toEqual(["Scanned."]);
  });

  it("answers without an MCP server that the user has not connected", async () => {
    const chat = await createChat();
    const id = await insertMcpServer(db, `oauth-${crypto.randomUUID()}`, { authType: "oauth" });
    await db.insertInto("aiAgentMcpServers").values({ agentId: chat.agentId, mcpServerId: id }).execute();
    vi.mocked(withAuthorization).mockRejectedValueOnce(new MCPAuthorizationError({ id, name: "Search" }));

    fakeModel([answer("Done.")]);
    const result = await send(chat, "Search.");

    expect(result.parts).toEqual([{ type: "authorization", mcpServerId: id, name: "Search", scope: null }]);
    expect((await answers(chat)).map((message) => message.content)).toEqual(["Done."]);
  });

  it("asks the user to connect an MCP server that denies a tool call", async () => {
    const chat = await createChat();
    const id = await insertMcpServer(db, `oauth-${crypto.randomUUID()}`, { authType: "oauth" });
    await db.insertInto("aiAgentMcpServers").values({ agentId: chat.agentId, mcpServerId: id }).execute();
    vi.mocked(withAuthorization)
      .mockResolvedValueOnce({ tools: [{ name: "search", inputSchema: { type: "object" } }], ttlMs: 1000 })
      .mockRejectedValueOnce(new MCPAuthorizationError({ id, name: "Search" }, "search"));
    const search = { id: "call-9", type: "function", function: { name: "search", arguments: "{}" } };

    const requests = fakeModel([answer(null, [search]), answer("Done.")]);
    const result = await send(chat, "Search.");

    expect(result.parts).toEqual([{ type: "authorization", mcpServerId: id, name: "Search", scope: "search" }]);
    expect(requests[1]?.messages.at(-1)).toMatchObject({
      role: "tool",
      content: 'Error: Connect the MCP server "Search" to continue',
    });
    expect((await answers(chat)).map((message) => message.content)).toEqual(["Done."]);
  });
});
