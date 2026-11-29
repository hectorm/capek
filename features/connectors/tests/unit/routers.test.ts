import type { Kysely } from "kysely";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { ConnectorDriver } from "#layers/connectors/server/lib/drivers";
import type { ResourceName } from "#layers/core/server/lib/authz/resources";
import type { PermissionName, RoleName } from "#layers/core/shared/rbac";
import type { Database } from "#layers/core/shared/schema";
import connectorsFeature from "#layers/connectors/server/feature";
import { ConnectionResource } from "#layers/connectors/server/lib/resources";
import { decryptConnectionConfig, encryptConnectionConfig } from "#layers/connectors/server/lib/secrets";
import { connectorsSeed } from "#layers/connectors/server/seed";
import { connectionRouter } from "#layers/connectors/server/trpc/routers/connection";
import { ConnectorsPermissions, ConnectorsRolePermissions } from "#layers/connectors/shared/rbac";
import { listResources } from "#layers/core/server/lib/authz/resources";
import { getServerFeatures } from "#layers/core/server/lib/features";
import { createTRPCRouter } from "#layers/core/server/trpc/init";
import { HTTP_REDACTED_VALUE } from "#layers/core/shared/http";
import { CoreRolePermissions, Roles } from "#layers/core/shared/rbac";
import {
  asUser,
  closeDb,
  createTestCaller,
  createTestDb,
  insertUsers,
  runSeed,
} from "#layers/core/tests/unit/helpers/db";

vi.mock("#layers/core/server/lib/features", () => ({ getServerFeatures: vi.fn() }));

let db: Kysely<Database>;

const mallory = crypto.randomUUID();
const alice = crypto.randomUUID();
const connectionId = crypto.randomUUID();
const privateConnectionId = crypto.randomUUID();

const config = { connectionString: "postgres://127.0.0.1:1/sales", authType: "none" };
const storedConfig = { ...config, authType: "basic", username: "postgres", password: "hunter2" };

const router = createTRPCRouter({ connection: connectionRouter });
const rolePermissions = (role: RoleName): PermissionName[] => {
  return [...CoreRolePermissions[role], ...ConnectorsRolePermissions[role]];
};
const member = createTestCaller(router, { id: mallory, permissions: rolePermissions(Roles.Member) });
const editor = createTestCaller(router, { id: alice, permissions: rolePermissions(Roles.Member) });
const creator = createTestCaller(router, { id: alice, permissions: rolePermissions(Roles.Creator) });

const driver: ConnectorDriver = {
  type: "example",
  capabilities: {},
  redactConfig: () => ({}),
  resolveConfig: (incoming, stored) => ({ ...stored, ...incoming }),
  testConnection: vi.fn(),
};

beforeAll(async () => {
  vi.mocked(getServerFeatures).mockReturnValue([
    connectorsFeature,
    { name: "example", connectors: [driver, { ...driver, type: "example_other" }] },
  ]);
  db = await createTestDb([connectorsFeature]);

  await insertUsers(db, { mallory, alice });
  await db
    .insertInto("connectorsConnections")
    .values([
      {
        id: connectionId,
        name: "sales",
        description: "Sales data",
        documentation: "One row per sale",
        type: "postgres",
        config: encryptConnectionConfig(storedConfig),
      },
      {
        id: privateConnectionId,
        name: "private",
        description: "",
        documentation: null,
        type: "postgres",
        config: encryptConnectionConfig(storedConfig),
      },
    ])
    .execute();
  await db
    .insertInto("connectorsConnectionAccess")
    .values([
      { connectionId, userId: mallory, role: "user" },
      { connectionId, userId: alice, role: "editor" },
    ])
    .execute();
});

afterAll(async () => {
  await closeDb();
});

describe("connection test", () => {
  it("is not run for users who can neither create nor update the resource", async () => {
    await expect(member.connection.testConnection({ type: "postgres", config })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      member.connection.testConnection({ id: connectionId, type: "postgres", config }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("connection", () => {
  const access = [
    { id: alice, type: "user" as const, role: "editor" as const },
    { id: mallory, type: "user" as const, role: "user" as const },
  ];

  afterEach(async () => {
    await db.deleteFrom("connectorsConnections").where("id", "not in", [connectionId, privateConnectionId]).execute();
  });

  it("is only visible to the users that it is shared with", async () => {
    const visible = (granted: PermissionName[]): Promise<string[]> => {
      return asUser({ id: mallory, permissions: granted }, async (trx) => {
        const rows = await trx.selectFrom("connectorsConnections").select("name").orderBy("name").execute();
        return rows.map((row) => row.name);
      });
    };

    const { ConnectionReadOwn, ConnectionListOwn, ConnectionListAll } = ConnectorsPermissions;
    expect(await visible([ConnectionReadOwn, ConnectionListOwn])).toEqual(["sales"]);
    expect(await visible([ConnectionListAll])).toEqual(["private", "sales"]);
    expect(await visible([])).toEqual([]);
  });

  it("is assignable by the users that can read it", async () => {
    const assignable = (granted: PermissionName[]): Promise<ResourceName[]> => {
      return asUser({ id: mallory, permissions: granted }, (trx) => {
        return listResources(trx, ConnectionResource, { limit: 10 });
      });
    };

    const { ConnectionReadOwn, ConnectionUseOwn } = ConnectorsPermissions;
    expect(await assignable([ConnectionReadOwn, ConnectionUseOwn])).toEqual([{ id: connectionId, name: "sales" }]);
    expect(await assignable([ConnectionReadOwn])).toEqual([{ id: connectionId, name: "sales" }]);
    expect(await assignable([ConnectionUseOwn])).toEqual([{ id: connectionId, name: "sales" }]);
    expect(await assignable([])).toEqual([]);
  });

  it("is read without its password", async () => {
    const connection = await member.connection.read({ id: connectionId });
    expect(connection.config).toMatchObject({ username: "postgres", password: HTTP_REDACTED_VALUE });
  });

  it("enforces list and read scopes separately for direct and group grants", async () => {
    const {
      ConnectionListAll,
      ConnectionListOwn,
      ConnectionReadAll,
      ConnectionReadOwn,
      ConnectionUpdateAll,
      ConnectionDeleteAll,
    } = ConnectorsPermissions;

    const browser = createTestCaller(router, {
      id: mallory,
      permissions: [ConnectionListAll, ConnectionReadOwn, ConnectionUpdateAll, ConnectionDeleteAll],
    }).connection;
    const page = await browser.search({ limit: 1 });
    expect(page.connections).toMatchObject([{ id: privateConnectionId, canRead: false }]);
    expect(page.nextCursor).toBeDefined();
    expect((await browser.search({ limit: 1, cursor: page.nextCursor })).connections).toMatchObject([
      { id: connectionId, canRead: true },
    ]);
    await expect(browser.read({ id: privateConnectionId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(browser.readMetadata({ id: privateConnectionId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(browser.listAccess({ connectionId: privateConnectionId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(browser.readMetadata({ id: connectionId })).resolves.toMatchObject({
      id: connectionId,
      canEdit: true,
      canDelete: true,
    });

    const reader = createTestCaller(router, {
      id: mallory,
      permissions: [ConnectionListOwn, ConnectionReadAll],
    }).connection;
    const listed = await reader.search({ limit: 1 });
    expect(listed.connections).toMatchObject([{ id: connectionId, canRead: true }]);
    expect(listed.nextCursor).toBeUndefined();
    await expect(reader.readMetadata({ id: privateConnectionId })).resolves.toMatchObject({ id: privateConnectionId });

    const group = crypto.randomUUID();
    await db.insertInto("groups").values({ id: group, name: "catalog", description: "" }).execute();
    await db
      .insertInto("connectorsConnectionAccess")
      .values({ connectionId: privateConnectionId, groupId: group, role: "user" })
      .execute();
    const listOnly = createTestCaller(router, {
      id: mallory,
      groups: [group],
      permissions: [ConnectionListOwn],
    }).connection;
    expect((await listOnly.search({})).connections).toMatchObject([
      { id: privateConnectionId, canRead: false },
      { id: connectionId, canRead: false },
    ]);
    const grants = await asUser({ id: mallory, groups: [group], permissions: [ConnectionListOwn] }, (trx) => {
      return trx.selectFrom("connectorsConnectionAccess").select(["userId", "groupId"]).execute();
    });
    expect(grants).toHaveLength(2);
    expect(grants).toEqual(
      expect.arrayContaining([
        { userId: mallory, groupId: null },
        { userId: null, groupId: group },
      ]),
    );
  });

  it("is read with the caller's allowed actions in its metadata", async () => {
    await expect(member.connection.readMetadata({ id: connectionId })).resolves.toEqual({
      id: connectionId,
      name: "sales",
      description: "Sales data",
      documentation: "One row per sale",
      type: "postgres",
      canEdit: false,
      canDelete: false,
    });
    await expect(editor.connection.readMetadata({ id: connectionId })).resolves.toMatchObject({
      canEdit: true,
      canDelete: true,
    });
    await expect(member.connection.readMetadata({ id: privateConnectionId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("is created, updated and deleted only by the users allowed to", async () => {
    const input = { name: "created", type: "postgres", config, access };

    await expect(member.connection.create(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const { id } = await creator.connection.create(input);

    const update = { id, name: "renamed", type: "postgres", config };
    await expect(member.connection.update(update)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(creator.connection.update(update)).resolves.toMatchObject({ name: "renamed" });

    await expect(member.connection.delete({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await creator.connection.delete({ id });
    await expect(creator.connection.read({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("is saved with its access, or not at all", async () => {
    const { id } = await creator.connection.create({ name: "shared", type: "postgres", config, access });
    const saved = await db
      .selectFrom("connectorsConnectionAccess")
      .select(["userId", "role"])
      .where("connectionId", "=", id)
      .orderBy("role")
      .execute();
    expect(saved).toEqual([
      { userId: alice, role: "editor" },
      { userId: mallory, role: "user" },
    ]);
    await expect(member.connection.listAccess({ connectionId: id })).resolves.toEqual([
      { id: mallory, type: "user", role: "user", username: "mallory", email: "mallory@example.com" },
    ]);

    const missing = [{ id: crypto.randomUUID(), type: "user" as const, role: "user" as const }];
    await expect(
      creator.connection.create({ name: "unsaved", type: "postgres", config, access: missing }),
    ).rejects.toThrow("One or more users or groups do not exist");
    expect(await db.selectFrom("connectorsConnections").select("id").where("name", "=", "unsaved").execute()).toEqual(
      [],
    );

    await expect(
      creator.connection.update({ id, name: "unsaved", type: "postgres", config, access: missing }),
    ).rejects.toThrow("One or more users or groups do not exist");
    const connection = await db
      .selectFrom("connectorsConnections")
      .select("name")
      .where("id", "=", id)
      .executeTakeFirst();
    expect(connection).toEqual({ name: "shared" });
  });

  it("is used by every user with the permission when it is shared with everyone", async () => {
    const everyone = { type: "everyone" as const, role: "user" as const };
    const open = await creator.connection.create({
      name: "open",
      type: "postgres",
      config,
      access: [{ id: alice, type: "user", role: "editor" }, everyone],
    });

    expect(await member.connection.listUsable({ type: "postgres" })).toContainEqual({ id: open.id, name: "open" });
    expect(await creator.connection.listAccess({ connectionId: open.id })).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: alice, role: "editor" }), everyone]),
    );
    await expect(member.connection.update({ id: open.id, type: "postgres", config })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("keeps its stored password only while its type stays the same", async () => {
    const { id } = await creator.connection.create({ name: "typed", type: "postgres", config: storedConfig });
    const redacted = { ...storedConfig, password: HTTP_REDACTED_VALUE };
    const storedPassword = async (): Promise<unknown> => {
      const connection = await db
        .selectFrom("connectorsConnections")
        .select("config")
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
      return decryptConnectionConfig(connection.config).password;
    };

    await creator.connection.update({ id, type: "postgres", config: redacted });
    expect(await storedPassword()).toBe("hunter2");

    await creator.connection.update({ id, type: "mariadb", config: redacted });
    expect(await storedPassword()).toBe("");
  });
});

describe("stored secrets", () => {
  it("are not sent to another server by an update or a test", async () => {
    const { id } = await creator.connection.create({ name: "moved", type: "postgres", config: storedConfig });
    const moved = {
      ...storedConfig,
      connectionString: "postgres://attacker.example:5432/sales",
      password: HTTP_REDACTED_VALUE,
    };

    await expect(creator.connection.update({ id, type: "postgres", config: moved })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(creator.connection.testConnection({ id, type: "postgres", config: moved })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    const connection = await db
      .selectFrom("connectorsConnections")
      .select("config")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(decryptConnectionConfig(connection.config)).toEqual(storedConfig);
  });
});

describe("registered connector types", () => {
  const fields = { config: { secret: "fixture" } };

  it("take the same sharing and use permissions as the other types", async () => {
    const access = [{ id: mallory, type: "user" as const, role: "user" as const }];
    const visible = await creator.connection.create({ ...fields, name: "Granted", type: "example", access });
    const privateConnection = await creator.connection.create({ ...fields, name: "Private", type: "example" });
    await runSeed(db, getServerFeatures(), connectorsSeed, {
      connections: [{ ...fields, name: "Other", type: "example_other", access: { editors: { users: ["mallory"] } } }],
    });

    expect(await member.connection.listUsable({ type: "example" })).toEqual([{ id: visible.id, name: visible.name }]);
    await expect(member.connection.read({ id: visible.id })).resolves.toMatchObject({ name: "Granted", config: {} });
    await expect(member.connection.read({ id: privateConnection.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(member.connection.update({ ...fields, id: visible.id, type: "example" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    const [other] = await member.connection.listUsable({ type: "example_other" });
    if (!other) {
      throw new Error("Seeded connection not found");
    }
    await member.connection.update({ ...fields, id: other.id, type: "example_other", name: "Renamed" });
    await member.connection.delete({ id: other.id });
  });

  it("keep their stored secrets within their own type", async () => {
    const { id } = await creator.connection.create({ ...fields, name: "Protected", type: "example" });

    const test = { id, type: "example_other", config: {} };
    await expect(creator.connection.testConnection(test)).resolves.toEqual({ success: true });
    expect(vi.mocked(driver.testConnection).mock.calls[0]?.[0]).toEqual({});

    vi.mocked(driver.testConnection).mockRejectedValueOnce(new Error("offline"));
    await expect(creator.connection.testConnection(test)).resolves.toEqual({ success: false, error: "offline" });

    await creator.connection.update({ id, type: "example_other", config: {} });
    const connection = await db
      .selectFrom("connectorsConnections")
      .select("config")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(decryptConnectionConfig(connection.config)).toEqual({});
  });

  it("hide their configuration once they are no longer registered", async () => {
    const { id } = await creator.connection.create({ name: "Removed", type: "postgres", config: storedConfig });
    await db.updateTable("connectorsConnections").set({ type: "removed" }).where("id", "=", id).execute();

    expect((await creator.connection.read({ id })).config).toEqual({});
  });
});
