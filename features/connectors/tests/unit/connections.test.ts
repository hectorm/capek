import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Database } from "#layers/core/shared/schema";
import connectorsFeature from "#layers/connectors/server/feature";
import { findConnection, findConnectionConfig, findUsableConnection } from "#layers/connectors/server/lib/connections";
import { encryptConnectionConfig } from "#layers/connectors/server/lib/secrets";
import { ConnectorsPermissions } from "#layers/connectors/shared/rbac";
import { asUser, authUser, closeDb, createTestDb, insertUsers } from "#layers/core/tests/unit/helpers/db";

let db: Kysely<Database>;

const alice = authUser({ id: crypto.randomUUID(), permissions: [ConnectorsPermissions.ConnectionUseOwn] });
const ordersId = crypto.randomUUID();
const hiddenId = crypto.randomUUID();

const config = { secret: "fixture" };

beforeAll(async () => {
  db = await createTestDb([connectorsFeature]);

  await insertUsers(db, { alice: alice.id });
  await db
    .insertInto("connectorsConnections")
    .values(
      [
        { id: ordersId, name: "orders", type: "example" },
        { id: hiddenId, name: "hidden", type: "example" },
        { id: crypto.randomUUID(), name: "sales", type: "postgres" },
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
    .values({ connectionId: ordersId, userId: alice.id, role: "user" })
    .execute();
});

afterAll(async () => {
  await closeDb();
});

describe("connections of a type", () => {
  it("are found by ID or by name only under their own type", async () => {
    const orders = { id: ordersId, name: "orders" };

    expect(await findConnection(db, "example", { id: ordersId })).toEqual(orders);
    expect(await findConnection(db, "example", { name: "orders" })).toEqual(orders);
    expect(await findConnection(db, "example", { name: "sales" })).toBeUndefined();
    expect(await findConnection(db, "postgres", { id: ordersId })).toBeUndefined();
  });

  it("are found as usable only by the users that can use them", async () => {
    const find = (name: string): Promise<{ id: string; name: string } | undefined> => {
      return asUser(alice, (trx) => findUsableConnection(trx, "example", { name }));
    };

    expect(await find("orders")).toEqual({ id: ordersId, name: "orders" });
    expect(await find("hidden")).toBeUndefined();

    const reader = authUser({ id: alice.id, permissions: [ConnectorsPermissions.ConnectionReadOwn] });
    expect(await asUser(reader, (trx) => findUsableConnection(trx, "example", { id: ordersId }))).toBeUndefined();
  });

  it("give their stored configuration only under their own type", async () => {
    expect(await findConnectionConfig(db, "example", ordersId)).toEqual(config);
    expect(await findConnectionConfig(db, "postgres", ordersId)).toBeUndefined();
    expect(await findConnectionConfig(db, "example", crypto.randomUUID())).toBeUndefined();
  });
});
