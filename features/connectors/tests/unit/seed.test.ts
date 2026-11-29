import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Database } from "#layers/core/shared/schema";
import connectorsFeature from "#layers/connectors/server/feature";
import { connectorsSeed } from "#layers/connectors/server/seed";
import coreFeature from "#layers/core/server/feature";
import { closeDb, createTestDb, insertUsers, runSeed } from "#layers/core/tests/unit/helpers/db";

let db: Kysely<Database>;

const alice = crypto.randomUUID();

beforeAll(async () => {
  db = await createTestDb([connectorsFeature]);
  await insertUsers(db, { alice });
});

afterAll(async () => {
  await closeDb();
});

describe("connectors seed", () => {
  it("creates the connections with their access once", async () => {
    const config = {
      connections: [
        {
          name: "sales",
          type: "postgres",
          config: { connectionString: "postgres://db.example.com:5432/sales", authType: "none" },
          access: { users: { users: ["alice"] } },
        },
      ],
    };
    const features = [coreFeature, connectorsFeature];
    await runSeed(db, features, connectorsSeed, config);
    await runSeed(db, features, connectorsSeed, config);

    const connections = await db
      .selectFrom("connectorsConnections")
      .innerJoin("connectorsConnectionAccess", "connectorsConnectionAccess.connectionId", "connectorsConnections.id")
      .select(["connectorsConnections.name", "connectorsConnectionAccess.userId", "connectorsConnectionAccess.role"])
      .execute();
    expect(connections).toEqual([{ name: "sales", userId: alice, role: "user" }]);

    await expect(
      runSeed(db, features, connectorsSeed, {
        connections: [{ ...config.connections[0], name: "legacy", type: "removed" }],
      }),
    ).rejects.toThrow('Connector type "removed" of "legacy" is not supported');
  });

  it("names the connection whose configuration it rejects", async () => {
    await expect(
      runSeed(db, [coreFeature, connectorsFeature], connectorsSeed, {
        connections: [{ name: "orders", type: "postgres", config: { authType: "none" } }],
      }),
    ).rejects.toThrow('Configuration of connection "orders" is not valid');
  });

  it("shares a connection with everyone when its access says so", async () => {
    await runSeed(db, [coreFeature, connectorsFeature], connectorsSeed, {
      connections: [
        {
          name: "open",
          type: "postgres",
          config: { connectionString: "postgres://db.example.com:5432/open", authType: "none" },
          access: { users: { everyone: true } },
        },
      ],
    });

    const grants = await db
      .selectFrom("connectorsConnections")
      .innerJoin("connectorsConnectionAccess", "connectorsConnectionAccess.connectionId", "connectorsConnections.id")
      .select(["connectorsConnectionAccess.everyone", "connectorsConnectionAccess.role"])
      .where("connectorsConnections.name", "=", "open")
      .execute();
    expect(grants).toEqual([{ everyone: true, role: "user" }]);
  });
});
