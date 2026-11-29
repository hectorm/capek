import type { Kysely } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConnectorDriver, ConnectorQuery } from "#layers/connectors/server/lib/drivers";
import type { Database } from "#layers/core/shared/schema";
import connectorsFeature from "#layers/connectors/server/feature";
import {
  listQueryConnectionNames,
  listQueryConnections,
  queryConnection,
} from "#layers/connectors/server/lib/query-connections";
import { encryptConnectionConfig } from "#layers/connectors/server/lib/secrets";
import { ConnectorsPermissions } from "#layers/connectors/shared/rbac";
import { getServerFeatures } from "#layers/core/server/lib/features";
import { authUser, closeDb, createTestDb, insertUsers } from "#layers/core/tests/unit/helpers/db";

vi.mock("#layers/core/server/lib/features", () => ({ getServerFeatures: vi.fn() }));

let db: Kysely<Database>;

const alice = authUser({ id: crypto.randomUUID(), permissions: [ConnectorsPermissions.ConnectionUseOwn] });
const ordersId = crypto.randomUUID();
const hiddenId = crypto.randomUUID();
const plainId = crypto.randomUUID();
const legacyId = crypto.randomUUID();

const config = { secret: "fixture" };
const settings = { maxRows: 10 };

const query = vi.fn<ConnectorQuery>();
const driver = (type: string, capabilities: ConnectorDriver["capabilities"]): ConnectorDriver => ({
  type,
  capabilities,
  redactConfig: () => ({}),
  resolveConfig: (incoming) => incoming,
  testConnection: vi.fn(),
});

beforeAll(async () => {
  vi.mocked(getServerFeatures).mockReturnValue([
    connectorsFeature,
    { name: "example", connectors: [driver("example", { query }), driver("example_plain", {})] },
  ]);
  db = await createTestDb([connectorsFeature]);

  await insertUsers(db, { alice: alice.id });
  await db
    .insertInto("connectorsConnections")
    .values(
      [
        { id: ordersId, name: "orders", type: "example" },
        { id: hiddenId, name: "hidden", type: "example" },
        { id: plainId, name: "plain", type: "example_plain" },
        { id: legacyId, name: "legacy", type: "removed" },
      ].map((connection) => ({
        ...connection,
        description: "",
        documentation: null,
        config: encryptConnectionConfig(config),
      })),
    )
    .execute();
  await db
    .insertInto("connectorsConnectionAccess")
    .values([ordersId, plainId, legacyId].map((connectionId) => ({ connectionId, userId: alice.id, role: "user" })))
    .execute();
});

beforeEach(() => {
  query.mockReset();
});

afterAll(async () => {
  await closeDb();
});

describe("query connections", () => {
  it("are listed only for the types that run queries", async () => {
    const names = [
      { id: hiddenId, name: "hidden" },
      { id: ordersId, name: "orders" },
    ];

    expect(await listQueryConnectionNames(db, { limit: 10 })).toEqual(names);
    expect(await listQueryConnectionNames(db, { search: "ORD", limit: 10 })).toEqual([names[1]]);
    expect(await listQueryConnectionNames(db, { names: ["orders", "plain", "legacy"] })).toEqual([names[1]]);
    expect(await listQueryConnectionNames(db, { ids: [] })).toEqual([]);
    expect(await listQueryConnections(db, [ordersId, plainId, legacyId])).toEqual([
      { id: ordersId, name: "orders", type: "example", documentation: null },
    ]);
  });

  it("run a query with the stored configuration for a user of the connection", async () => {
    query.mockResolvedValue([{ total: 1 }]);

    await expect(queryConnection(alice, { id: ordersId, type: "example" }, "SELECT 1", settings)).resolves.toEqual([
      { total: 1 },
    ]);
    expect(query).toHaveBeenCalledWith(config, "SELECT 1", settings);
  });

  it("reject a connection that the user cannot use or whose type runs no queries", async () => {
    const run = (id: string, type: string): Promise<Record<string, unknown>[]> => {
      return queryConnection(alice, { id, type }, "SELECT 1", settings);
    };

    await expect(run(hiddenId, "example")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(run(plainId, "example_plain")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(run(legacyId, "removed")).rejects.toMatchObject({ code: "NOT_FOUND" });

    const reader = authUser({ id: alice.id, permissions: [ConnectorsPermissions.ConnectionReadOwn] });
    await expect(
      queryConnection(reader, { id: ordersId, type: "example" }, "SELECT 1", settings),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(query).not.toHaveBeenCalled();
  });
});
