import type { Kysely } from "kysely";

import type { NewAgent, NewChatSession, NewLlmProvider, NewMcpServer, NewSkill } from "#layers/ai/shared/schema";
import type { Database } from "#layers/core/shared/schema";
import aiFeature from "#layers/ai/server/feature";
import {
  encryptLlmProviderSecrets,
  encryptMcpServerClientSecret,
  encryptMcpServerHeaders,
} from "#layers/ai/server/lib/secrets";
import { createTestDb } from "#layers/core/tests/unit/helpers/db";

export { asUser, closeDb, createTestCaller, insertUsers, isSuperuser } from "#layers/core/tests/unit/helpers/db";

export const createAiTestDb = (): Promise<Kysely<Database>> => createTestDb([aiFeature]);

export const insertLlmProvider = async (
  db: Kysely<Database>,
  name: string,
  { apiKey = "hunter2", ...values }: Partial<Omit<NewLlmProvider, "headers">> = {},
): Promise<string> => {
  const row = await db
    .insertInto("aiLlmProviders")
    .values({
      name,
      description: "",
      apiUrl: "http://llm.localhost/v1",
      apiType: "chat-completions",
      ...encryptLlmProviderSecrets({ apiKey, headers: [] }),
      ...values,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
};

export const insertMcpServer = async (
  db: Kysely<Database>,
  name: string,
  values: Partial<NewMcpServer> = {},
): Promise<string> => {
  const row = await db
    .insertInto("aiMcpServers")
    .values({
      name,
      description: "",
      url: "http://mcp.localhost/mcp",
      headers: encryptMcpServerHeaders([]),
      authType: "headers",
      oauthClientId: "",
      oauthClientSecret: encryptMcpServerClientSecret(""),
      oauthIssuer: "",
      oauthResourceIndicator: true,
      oauthRegistration: null,
      stateful: false,
      toolCallTimeoutSec: null,
      cachedTools: JSON.stringify([]),
      ...values,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
};

export const insertAgent = async (
  db: Kysely<Database>,
  name: string,
  values: Partial<NewAgent> = {},
): Promise<string> => {
  const row = await db
    .insertInto("aiAgents")
    .values({
      name,
      description: "",
      instructions: "",
      greetingMessage: "",
      priority: 0,
      type: "specialist",
      llmProviderId: null,
      model: "m",
      summaryModel: "",
      reasoningEffort: "",
      codeInterpreter: false,
      showToolCalls: true,
      streaming: true,
      temperature: null,
      maxTokens: null,
      topP: null,
      frequencyPenalty: null,
      presencePenalty: null,
      maxIterations: null,
      timeoutSec: null,
      maxContextChars: null,
      maxToolResponseChars: null,
      maxToolPartsChars: null,
      ...values,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
};

export const insertSkill = async (
  db: Kysely<Database>,
  name: string,
  values: Partial<NewSkill> = {},
): Promise<string> => {
  const row = await db
    .insertInto("aiSkills")
    .values({ name, description: "", documentation: null, code: null, ...values })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
};

export const insertChatSession = async (
  db: Kysely<Database>,
  userId: string,
  values: Partial<NewChatSession> = {},
): Promise<string> => {
  const row = await db
    .insertInto("aiChatSessions")
    .values({ userId, agentId: null, title: "", ...values })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
};
