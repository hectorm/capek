import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AgentToolset } from "#layers/ai/server/lib/tools";
import type { ToolContext } from "#layers/ai/server/lib/tools/define";
import type { AuthUser } from "#layers/core/server/lib/authn/strategies";
import type { ServerFeature } from "#layers/core/server/lib/features/define";
import type { Database } from "#layers/core/shared/schema";
import aiFeature from "#layers/ai/server/feature";
import { buildCodeInterpreterPrompt, buildToolsetsPrompt } from "#layers/ai/server/lib/agents/prompts";
import { createVFS } from "#layers/ai/server/lib/code/generators";
import { executeCode } from "#layers/ai/server/lib/code/interpreter";
import { SkillResource } from "#layers/ai/server/lib/resources";
import { loadAgentToolsets, syncAgentToolResources } from "#layers/ai/server/lib/tools";
import { collectToolProviders, defineToolProvider } from "#layers/ai/server/lib/tools/define";
import { AiPermissions } from "#layers/ai/shared/rbac";
import {
  asUser,
  closeDb,
  createAiTestDb,
  insertAgent,
  insertSkill,
  insertUsers,
} from "#layers/ai/tests/unit/helpers/db";
import coreFeature from "#layers/core/server/feature";
import { listResources } from "#layers/core/server/lib/authz/resources";

let db: Kysely<Database>;

const alice = crypto.randomUUID();

let agentId: string;
let usableSkillId: string;
let otherSkillId: string;

// Skills stand in for the resources of another feature
const notesProvider = defineToolProvider({
  name: "notes",
  label: "notes.tools.label",
  resource: SkillResource,
  async load(toolsDb, resourceIds) {
    const resources = await listResources(toolsDb, SkillResource, { ids: resourceIds });
    return {
      tools: [
        {
          name: "notes_read",
          description: "Read a note",
          parameters: {
            type: "object",
            properties: { note: { type: "string", enum: resources.map((resource) => resource.name) } },
            required: ["note"],
          },
          execute: (args) => {
            if (!resources.some((resource) => resource.name === args.note)) {
              return Promise.reject(new Error(`Note "${String(args.note)}" not found`));
            }
            return Promise.resolve(JSON.stringify({ note: args.note, content: "hello" }));
          },
        },
      ],
      instructions: "## Notes\n\nUse `notes_read` to read a note.",
      documents: Object.fromEntries(resources.map((resource) => [`${resource.name}.md`, `About ${resource.name}`])),
    };
  },
});
// Provider without resources that an agent switches on in its settings
const profileProvider = defineToolProvider({
  name: "notes_profile",
  label: "notes.tools.profile.label",
  load: (_db, resourceIds) => {
    return Promise.resolve({
      tools: [
        {
          name: "notes_whoami",
          description: "Identify the user",
          parameters: { type: "object", properties: {} },
          execute: (_args, { user }) => Promise.resolve(JSON.stringify({ userId: user.id, resources: resourceIds })),
        },
      ],
    });
  },
});
const notesFeature: ServerFeature = { name: "notes", tools: [notesProvider, profileProvider] };
const providers = collectToolProviders([coreFeature, aiFeature, notesFeature]);

const agentEditor = [AiPermissions.AgentUpdateOwn, AiPermissions.AgentReadOwn];
const skillUser = [AiPermissions.SkillReadOwn, AiPermissions.SkillUseOwn];
const caller = { id: alice, groups: [], permissions: skillUser } as unknown as AuthUser;

beforeAll(async () => {
  db = await createAiTestDb();

  await insertUsers(db, { alice });

  agentId = await insertAgent(db, "tools-agent");
  usableSkillId = await insertSkill(db, "usable-note");
  otherSkillId = await insertSkill(db, "other-note");

  await db.insertInto("aiAgentAccess").values({ agentId, userId: alice, role: "editor" }).execute();
  await db.insertInto("aiSkillAccess").values({ skillId: usableSkillId, userId: alice, role: "user" }).execute();
  await db
    .insertInto("aiAgentToolResources")
    .values({ agentId, resourceType: SkillResource.type, resourceId: usableSkillId })
    .execute();
});

afterAll(async () => {
  await closeDb();
});

describe("agent tools", () => {
  it("requires use access to the resources assigned to an agent", async () => {
    const permissions = [...agentEditor, ...skillUser];
    const syncedAgentId = await insertAgent(db, "synced-agent");
    await db.insertInto("aiAgentAccess").values({ agentId: syncedAgentId, userId: alice, role: "editor" }).execute();

    await expect(
      asUser({ id: alice, permissions }, (trx) => {
        return syncAgentToolResources(trx, syncedAgentId, notesProvider, [otherSkillId]);
      }),
    ).rejects.toThrow(/row-level security/);

    // Assigning a resource also requires use access
    await expect(
      asUser({ id: alice, permissions: agentEditor }, (trx) => {
        return syncAgentToolResources(trx, syncedAgentId, notesProvider, [usableSkillId]);
      }),
    ).rejects.toThrow(/row-level security/);

    const result = await asUser({ id: alice, permissions }, (trx) => {
      return syncAgentToolResources(trx, syncedAgentId, notesProvider, [usableSkillId]);
    });
    expect(result).toEqual({ added: 1, removed: 0 });
  });

  it("loads the tools of the assigned resources that still exist", async () => {
    await db
      .insertInto("aiAgentToolResources")
      .values([
        { agentId, resourceType: SkillResource.type, resourceId: crypto.randomUUID() },
        { agentId, resourceType: "removed_feature_resource", resourceId: crypto.randomUUID() },
      ])
      .execute();

    const toolsets = await loadAgentToolsets(db, providers, agentId, caller);
    expect(toolsets.map((toolset) => toolset.provider)).toEqual(["notes"]);
    expect(toolsets[0]?.tools.map((tool) => tool.name)).toEqual(["notes_read"]);
    expect(toolsets[0]?.tools[0]?.parameters.properties.note).toEqual({ type: "string", enum: ["usable-note"] });

    expect(buildToolsetsPrompt(toolsets)).toBe(
      "## Notes\n\nUse `notes_read` to read a note.\n\n### usable-note\n\nAbout usable-note",
    );

    // The caller must have use access even when the resource is assigned
    await db
      .insertInto("aiAgentToolResources")
      .values({ agentId, resourceType: SkillResource.type, resourceId: otherSkillId })
      .execute();
    const [notes] = await loadAgentToolsets(db, providers, agentId, caller);
    expect(notes?.tools[0]?.parameters.properties.note).toEqual({ type: "string", enum: ["usable-note"] });

    const outsider = { id: crypto.randomUUID(), groups: [], permissions: skillUser } as unknown as AuthUser;
    expect(await loadAgentToolsets(db, providers, agentId, outsider)).toEqual([]);
  });

  it("loads the tools of the providers enabled for the agent", async () => {
    const loadedTools = async (): Promise<string[]> => {
      const loaded = await loadAgentToolsets(db, providers, agentId, caller);
      return loaded.flatMap((candidate) => candidate.tools.map((tool) => tool.name));
    };
    expect(await loadedTools()).toEqual(["notes_read"]);

    // A stored provider name can outlive its feature
    await db
      .updateTable("aiAgents")
      .set({ toolProviders: ["notes_profile", "removed_feature"] })
      .where("id", "=", agentId)
      .execute();
    expect(await loadedTools()).toEqual(["notes_read", "notes_whoami"]);

    // Tools run as the user who invokes them
    const [, toolset] = await loadAgentToolsets(db, providers, agentId, caller);
    const result = await toolset?.tools[0]?.execute({}, { user: { id: alice } } as ToolContext);
    expect(result).toBe(JSON.stringify({ userId: alice, resources: [] }));

    await db.updateTable("aiAgents").set({ toolProviders: [] }).where("id", "=", agentId).execute();
    expect(await loadedTools()).toEqual(["notes_read"]);
  });

  it("rejects tools that do not start with the name of their feature", async () => {
    const provider = defineToolProvider({
      ...notesProvider,
      load: () => {
        return Promise.resolve({
          tools: [
            {
              name: "read",
              description: "",
              parameters: { type: "object", properties: {} },
              execute: () => Promise.resolve(""),
            },
          ],
        });
      },
    });
    await expect(loadAgentToolsets(db, [{ ...provider, feature: "notes" }], agentId, caller)).rejects.toThrow(
      /Tool "read" of feature "notes" must start with "notes_"/,
    );
  });

  it("keeps the documents whose names only differ in characters that files cannot have", () => {
    const documents = { "Sales EU.md": "In euros", "Sales_EU.md": "In euros too" };
    const vfs = createVFS([], [], [{ provider: "notes", tools: [], documents }]);

    expect(vfs.readFile("/tools/notes/docs/Sales_EU.md")).toBe("# Sales EU\n\nIn euros");
    expect(vfs.readFile("/tools/notes/docs/Sales_EU_2.md")).toBe("# Sales_EU\n\nIn euros too");
  });

  it("exposes the tools in the code interpreter", async () => {
    const toolsets: AgentToolset[] = await loadAgentToolsets(db, providers, agentId, caller);
    const vfs = createVFS([], [], toolsets);

    expect(vfs.readFile("/tools/notes/README.md")).toContain("notes_read");
    expect(vfs.readFile("/tools/notes/docs/usable_note.md")).toBe("# usable-note\n\nAbout usable-note");
    expect(buildCodeInterpreterPrompt({ toolProviders: ["notes"] })).toContain("# Tools of one kind: notes");
    expect(buildCodeInterpreterPrompt()).not.toContain("/tools/");

    const context = { user: { id: alice } } as ToolContext;
    const options = {
      callMcpTool: () => Promise.reject(new Error("No MCP server")),
      vfs,
      mcpServers: [],
      tools: { toolsets, context },
      maxExecutionMs: 10_000,
      maxMemoryBytes: 25 * 1024 * 1024,
    };

    const found = await executeCode(
      `const { $notes_read } = await import("/tools/index.js"); return await $notes_read({ note: "usable-note" });`,
      options,
    );
    expect(found.error).toBeNull();
    expect(found.result).toEqual({ note: "usable-note", content: "hello" });
    expect(found.toolCallLogs).toMatchObject([{ provider: "notes", toolName: "notes_read", error: null }]);

    const missing = await executeCode(
      `const { $notes_read } = await import("/tools/notes/index.js"); return await $notes_read({ note: "other-note" });`,
      options,
    );
    expect(missing.error).toContain(`Note "other-note" not found`);
    expect(missing.toolCallLogs).toMatchObject([{ toolName: "notes_read", result: null }]);
  });
});
