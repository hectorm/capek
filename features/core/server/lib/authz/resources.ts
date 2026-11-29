import type { Kysely, RawBuilder, SqlBool } from "kysely";
import { sql } from "kysely";

import type { AuthUser } from "#layers/core/server/lib/authn/strategies";
import type { ResourceSelectAction } from "#layers/core/server/lib/database/security";
import type { PermissionName, Principal, PrincipalAccess, PrincipalRole } from "#layers/core/shared/rbac";
import type { Database } from "#layers/core/shared/schema";
import { can } from "#layers/core/server/lib/authz/permissions";
import { RLSViolationError } from "#layers/core/server/lib/database/errors";
import { hasAccess, resourceAccess } from "#layers/core/server/lib/database/security";
import { principalAccessKey } from "#layers/core/shared/rbac";

export const RESOURCE_ACCESS_LIMIT = 1000;

// Resource that an access table shares with users, groups or everyone as editors or as users
export interface SharedResource {
  // Prefix of the permissions such as `<type>:read:own` and first argument of `security.has_access()`
  readonly type: string;
  readonly table: string;
  readonly accessTable: string;
  // Access table column referencing the resource
  readonly foreignKey: string;
  // Column with the name that identifies each resource
  readonly nameColumn: string;
}

export const defineSharedResource = (resource: {
  type: string;
  table: string;
  accessTable?: string;
  foreignKey?: string;
  nameColumn?: string;
}): SharedResource => ({
  type: resource.type,
  table: resource.table,
  accessTable: resource.accessTable ?? `${resource.type}_access`,
  foreignKey: resource.foreignKey ?? `${resource.type}_id`,
  nameColumn: resource.nameColumn ?? "name",
});

export interface ResourceName {
  id: string;
  name: string;
}

export type ResourceFilter =
  { ids: readonly string[] } | { names: readonly string[] } | { search?: string; limit: number };

// The caller can only list resources visible to this database connection
export const listResources = async (
  db: Kysely<Database>,
  resource: SharedResource,
  filter: ResourceFilter,
  condition: RawBuilder<SqlBool> = sql`TRUE`,
): Promise<ResourceName[]> => {
  const name = sql.ref(resource.nameColumn);

  let match = sql`TRUE`;
  let limit = sql``;
  if ("ids" in filter || "names" in filter) {
    const values = "ids" in filter ? filter.ids : filter.names;
    if (values.length === 0) {
      return [];
    }
    match = sql`${"ids" in filter ? sql.ref("id") : name} IN (${sql.join(values)})`;
  } else {
    if (filter.search) {
      match = sql`${name} ILIKE ${`%${filter.search}%`}`;
    }
    limit = sql`LIMIT ${filter.limit}`;
  }

  const result = await sql<ResourceName>`
    SELECT id, ${name} AS name
    FROM ${sql.table(resource.table)}
    WHERE ${match} AND (${condition})
    ORDER BY ${name}, id
    ${limit}
  `.execute(db);
  return result.rows;
};

// A list that filters by the grants of the user starts from them
export const resourceAccessFilter = (
  user: AuthUser,
  resource: SharedResource,
  action: ResourceSelectAction,
  column: string,
): RawBuilder<SqlBool> => {
  if (can(user, `${resource.type}:${action}:all` as PermissionName)) {
    return sql<SqlBool>`TRUE`;
  }

  return sql.raw<SqlBool>(hasAccess(resource, column));
};

// The transaction checks use access for each requested resource
export const usableResourceIds = async (
  db: Kysely<Database>,
  resource: SharedResource,
  ids: readonly string[],
): Promise<string[]> => {
  if (ids.length === 0) {
    return [];
  }

  const result = await sql<{ id: string }>`
    SELECT ids.id FROM unnest(ARRAY[${sql.join(ids)}]::UUID[]) AS ids(id)
    WHERE ${sql.raw(resourceAccess(resource, "use", "ids.id"))}
  `.execute(db);
  return result.rows.map((row) => row.id);
};

export const listResourceAccess = async (
  db: Kysely<Database>,
  resource: SharedResource,
  resourceId: string,
): Promise<Principal[]> => {
  const result = await sql<{
    userId: string | null;
    groupId: string | null;
    everyone: boolean;
    role: PrincipalRole;
    username: string | null;
    email: string | null;
    groupname: string | null;
  }>`
    SELECT a.user_id, a.group_id, a.everyone, a.role, u.username, u.email, g.name AS groupname
    FROM ${sql.table(resource.accessTable)} AS a
    LEFT JOIN users AS u ON u.id = a.user_id
    LEFT JOIN groups AS g ON g.id = a.group_id
    WHERE ${sql.ref(`a.${resource.foreignKey}`)} = ${resourceId}
  `.execute(db);

  const principals: Principal[] = [];
  for (const row of result.rows) {
    if (row.userId !== null && row.username !== null && row.email !== null) {
      principals.push({ id: row.userId, type: "user", role: row.role, username: row.username, email: row.email });
    } else if (row.groupId !== null && row.groupname !== null) {
      principals.push({ id: row.groupId, type: "group", role: row.role, groupname: row.groupname });
    } else if (row.everyone) {
      principals.push({ type: "everyone", role: "user" });
    }
  }

  return principals;
};

export const grantResourceAccess = async (
  db: Kysely<Database>,
  resource: SharedResource,
  resourceId: string,
  access: readonly PrincipalAccess[],
  options: { ignoreDuplicates?: boolean } = {},
): Promise<void> => {
  if (access.length === 0) {
    return;
  }

  await sql`
    INSERT INTO ${sql.table(resource.accessTable)} (${sql.ref(resource.foreignKey)}, user_id, group_id, everyone, role)
    VALUES ${sql.join(
      access.map((entry) => {
        const userId = entry.type === "user" ? entry.id : null;
        const groupId = entry.type === "group" ? entry.id : null;
        return sql`(${resourceId}, ${userId}, ${groupId}, ${entry.type === "everyone"}, ${entry.role})`;
      }),
    )}
    ${options.ignoreDuplicates ? sql`ON CONFLICT DO NOTHING` : sql``}
  `.execute(db);
};

export const revokeResourceAccess = async (
  db: Kysely<Database>,
  resource: SharedResource,
  resourceId: string,
  access: readonly PrincipalAccess[],
): Promise<void> => {
  if (access.length === 0) {
    return;
  }

  const result = await sql`
    DELETE FROM ${sql.table(resource.accessTable)}
    WHERE ${sql.ref(resource.foreignKey)} = ${resourceId}
    AND (${sql.join(
      access.map((entry) => {
        if (entry.type === "everyone") {
          return sql`everyone`;
        }
        return entry.type === "user"
          ? sql`(user_id = ${entry.id} AND role = ${entry.role})`
          : sql`(group_id = ${entry.id} AND role = ${entry.role})`;
      }),
      sql` OR `,
    )})
  `.execute(db);

  if (Number(result.numAffectedRows ?? 0) < access.length) {
    throw new RLSViolationError(`Access to ${resource.type} "${resourceId}" could not be revoked`);
  }
};

export const syncResourceAccess = async (
  db: Kysely<Database>,
  resource: SharedResource,
  resourceId: string,
  access: readonly PrincipalAccess[],
): Promise<{ added: number; removed: number }> => {
  const result = await sql<{ userId: string | null; groupId: string | null; everyone: boolean; role: PrincipalRole }>`
    SELECT user_id, group_id, everyone, role
    FROM ${sql.table(resource.accessTable)}
    WHERE ${sql.ref(resource.foreignKey)} = ${resourceId}
  `.execute(db);

  const current = result.rows.map((row): PrincipalAccess => {
    if (row.everyone) {
      return { type: "everyone", role: "user" };
    }
    return row.userId !== null
      ? { id: row.userId, type: "user", role: row.role }
      : { id: row.groupId ?? "", type: "group", role: row.role };
  });

  const currentKeys = new Set(current.map(principalAccessKey));
  const targetKeys = new Set(access.map(principalAccessKey));

  const toAdd = access.filter((a) => !currentKeys.has(principalAccessKey(a)));
  const toRemove = current.filter((c) => !targetKeys.has(principalAccessKey(c)));

  // Grant access before revoking it so the editor can finish the update
  await grantResourceAccess(db, resource, resourceId, toAdd);
  await revokeResourceAccess(db, resource, resourceId, toRemove);

  return { added: toAdd.length, removed: toRemove.length };
};
