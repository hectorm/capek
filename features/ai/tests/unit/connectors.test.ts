import type { Kysely } from "kysely";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Tool, ToolContext } from "#layers/ai/server/lib/tools/define";
import type { ToolPart } from "#layers/ai/shared/tools";
import type { Database } from "#layers/core/shared/schema";
import aiFeature from "#layers/ai/server/feature";
import { AI_SQL_QUERY_TOOL, aiConnectorsToolProvider } from "#layers/ai/server/integrations/connectors";
import { collectToolProviders, listToolResources } from "#layers/ai/server/lib/tools/define";
import { agentRouter } from "#layers/ai/server/trpc/routers/agent";
import { AiRolePermissions } from "#layers/ai/shared/rbac";
import connectorsFeature from "#layers/connectors/server/feature";
import { ConnectionResource } from "#layers/connectors/server/lib/resources";
import { encryptConnectionConfig } from "#layers/connectors/server/lib/secrets";
import { ConnectorsPermissions, ConnectorsRolePermissions } from "#layers/connectors/shared/rbac";
import { withUserTransaction } from "#layers/core/server/lib/database";
import { createTRPCRouter } from "#layers/core/server/trpc/init";
import { CoreRolePermissions, Roles } from "#layers/core/shared/rbac";
import { authUser, closeDb, createTestCaller, createTestDb, insertUsers } from "#layers/core/tests/unit/helpers/db";
import { runtimeConfig } from "#layers/core/tests/unit/helpers/nitro-config";

let db: Kysely<Database>;

let salesDb: PGlite;
let salesServer: PGLiteSocketServer;

const alice = crypto.randomUUID();
const salesId = crypto.randomUUID();
const legacyId = crypto.randomUUID();

const context: ToolContext = { user: authUser({ id: alice, permissions: [ConnectorsPermissions.ConnectionUseOwn] }) };

beforeAll(async () => {
  salesDb = new PGlite();
  await salesDb.exec(
    "CREATE TABLE orders (id INT PRIMARY KEY, total INT); INSERT INTO orders VALUES (1, 10), (2, 20);",
  );
  salesServer = new PGLiteSocketServer({ db: salesDb, host: "127.0.0.1", port: 0 });
  await salesServer.start();
  Object.assign(runtimeConfig, { allowedPrivateHosts: salesServer.getServerConn() });

  db = await createTestDb([connectorsFeature, aiFeature]);

  await insertUsers(db, { alice });
  await db
    .insertInto("connectorsConnections")
    .values([
      {
        id: salesId,
        name: "sales",
        description: "",
        documentation: "Table `orders(id, total)`",
        type: "postgres",
        config: encryptConnectionConfig({
          connectionString: `postgres://${salesServer.getServerConn()}/postgres`,
          authType: "basic",
          username: "postgres",
          password: "postgres",
        }),
      },
      {
        id: legacyId,
        name: "legacy",
        description: "",
        documentation: null,
        type: "removed",
        config: encryptConnectionConfig({}),
      },
    ])
    .execute();
  await db
    .insertInto("connectorsConnectionAccess")
    .values({ connectionId: salesId, userId: alice, role: "user" })
    .execute();
});

afterAll(async () => {
  await closeDb();
  await salesServer.stop();
  await salesDb.close();
});

const loadQueryTool = async (user = context.user): Promise<Tool> => {
  const { tools } = await withUserTransaction(user, (trx) => aiConnectorsToolProvider.load(trx, [salesId, legacyId]));
  const tool = tools.find((candidate) => candidate.name === AI_SQL_QUERY_TOOL);
  if (!tool) {
    throw new Error("Query tool not found");
  }
  return tool;
};

describe("SQL query tool", () => {
  it("is loaded for the assigned connections", async () => {
    expect(collectToolProviders([aiFeature])).toContainEqual(
      expect.objectContaining({ name: "ai_connectors", feature: "ai" }),
    );

    expect(await listToolResources(db, aiConnectorsToolProvider, { ids: [salesId, legacyId] })).toEqual([
      { id: salesId, name: "sales" },
    ]);
    const toolset = await aiConnectorsToolProvider.load(db, [salesId, legacyId, crypto.randomUUID()]);
    expect(toolset.tools.map((candidate) => candidate.name)).toEqual([AI_SQL_QUERY_TOOL]);
    expect(toolset.documents).toEqual({ "sales.md": "Table `orders(id, total)`" });
    expect(toolset.instructions).toContain(`- "sales" (postgres)`);
    expect(toolset.tools[0]?.parameters.properties.connection).toMatchObject({ enum: ["sales"] });

    expect(await aiConnectorsToolProvider.load(db, [crypto.randomUUID()])).toEqual({ tools: [] });
  });

  it("is assigned only the connections that it can query", async () => {
    const { agent } = createTestCaller(createTRPCRouter({ agent: agentRouter }), {
      id: alice,
      permissions: [
        ...CoreRolePermissions[Roles.Admin],
        ...AiRolePermissions[Roles.Admin],
        ...ConnectorsRolePermissions[Roles.Admin],
      ],
    });
    const assigned = (ids: string[]): { toolResources: Record<string, string[]> } => {
      return { toolResources: { ai_connectors: ids } };
    };

    const { id } = await agent.create({ name: "analyst", type: "specialist", model: "m", ...assigned([salesId]) });
    await expect(agent.update({ id, ...assigned([salesId, legacyId]) })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "One or more tool resources are unavailable",
    });

    // A connection assigned before its type was removed does not block the update
    await db
      .insertInto("aiAgentToolResources")
      .values({ agentId: id, resourceType: ConnectionResource.type, resourceId: legacyId })
      .execute();
    await expect(agent.update({ id, ...assigned([salesId, legacyId]) })).resolves.toMatchObject({ id });
  });

  it("is offered only the connections that the user can use", async () => {
    const permissions = [
      ...CoreRolePermissions[Roles.Auditor],
      ...AiRolePermissions[Roles.Auditor],
      ...ConnectorsRolePermissions[Roles.Auditor],
    ];
    const search = (id: string): Promise<{ id: string; name: string }[]> => {
      const { agent } = createTestCaller(createTRPCRouter({ agent: agentRouter }), { id, permissions });
      return agent.searchToolResources({ provider: "ai_connectors", limit: 25 });
    };

    await expect(search(alice)).resolves.toEqual([{ id: salesId, name: "sales" }]);
    await expect(search(crypto.randomUUID())).resolves.toEqual([]);
  });

  it("returns the rows of a query and whether they were cut", async () => {
    const tool = await loadQueryTool();

    const sum = { connection: "sales", sql: "SELECT sum(total)::INT AS total FROM orders" };
    expect(await tool.execute(sum, context)).toBe(JSON.stringify({ rows: [{ total: 30 }], truncated: false }));
    expect(tool.describe?.(sum)).toBe("```sql\nSELECT sum(total)::INT AS total FROM orders\n```");

    const series = { connection: "sales", sql: "SELECT generate_series(1, 101) AS id" };
    const rows = Array.from({ length: 100 }, (_, index) => ({ id: index + 1 }));
    expect(await tool.execute(series, context)).toBe(JSON.stringify({ rows, truncated: true }));
  });

  it("shows the rows of a query as a table", async () => {
    const tool = await loadQueryTool();
    const parts: ToolPart[] = [];
    const show = (part: ToolPart): void => {
      parts.push(part);
    };

    const series = { connection: "sales", sql: "SELECT generate_series(1, 101) AS id", show: true };
    expect(await tool.execute({ ...series, name: "Series" }, { ...context, show })).toBe(
      JSON.stringify({ shown: 101, truncated: false }),
    );
    expect(parts).toEqual([
      { type: "table", name: "Series", columns: ["id"], rows: Array.from({ length: 101 }, (_, index) => [index + 1]) },
    ]);
    await expect(tool.execute(series, { ...context, show })).rejects.toThrow("Missing required 'name' field");
  });

  it("denies a query when access is revoked after the tool is loaded", async () => {
    const auditor = authUser({
      id: crypto.randomUUID(),
      permissions: [ConnectorsPermissions.ConnectionReadAll, ConnectorsPermissions.ConnectionUseOwn],
    });

    await insertUsers(db, { auditor: auditor.id });
    await db
      .insertInto("connectorsConnectionAccess")
      .values({ connectionId: salesId, userId: auditor.id, role: "user" })
      .execute();
    const tool = await loadQueryTool(auditor);

    await db.deleteFrom("connectorsConnectionAccess").where("userId", "=", auditor.id).execute();
    await expect(tool.execute({ connection: "sales", sql: "SELECT 1" }, { user: auditor })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("rejects the queries of the connections that it was not loaded with", async () => {
    const tool = await loadQueryTool();

    await expect(tool.execute({ connection: "other", sql: "SELECT 1" }, context)).rejects.toThrow(/not found/);
    await expect(tool.execute({ connection: "legacy", sql: "SELECT 1" }, context)).rejects.toThrow(/not found/);
  });
});
