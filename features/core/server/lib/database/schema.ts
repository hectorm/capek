import type { Kysely, RawBuilder } from "kysely";
import { sql } from "kysely";

import type { SharedResource } from "#layers/core/server/lib/authz/resources";
import type { Database } from "#layers/core/shared/schema";

// The core migrations create this natural sort collation for user facing text if ICU is available
export const naturalCollation = async (db: Kysely<Database>): Promise<RawBuilder<unknown>> => {
  const result = await sql<{ found: boolean }>`
    SELECT EXISTS (SELECT 1 FROM pg_collation WHERE collname = 'natural_cs') AS found
  `.execute(db);
  return result.rows[0]?.found ? sql.raw("natural_cs") : sql.raw(`"default"`);
};

export const createAccessTable = async (db: Kysely<Database>, resource: SharedResource): Promise<void> => {
  const { table, accessTable, foreignKey } = resource;
  const naturalCs = await naturalCollation(db);

  await db.schema
    .createTable(`public.${accessTable}`)
    .addColumn("id", "serial", (col) => col.primaryKey())
    .addColumn(foreignKey, "uuid", (col) => col.references(`public.${table}.id`).onDelete("cascade").notNull())
    .addColumn("user_id", "uuid", (col) => col.references("public.users.id").onDelete("cascade"))
    .addColumn("group_id", "uuid", (col) => col.references("public.groups.id").onDelete("cascade"))
    .addColumn("everyone", "boolean", (col) => col.defaultTo(false).notNull())
    .addColumn("role", sql`varchar(20) COLLATE ${naturalCs}`, (col) => col.notNull())
    .addColumn("created_at", "timestamptz", (col) => col.defaultTo(sql`CURRENT_TIMESTAMP`).notNull())
    .addCheckConstraint(
      `${accessTable}_principal_check`,
      sql`num_nonnulls(user_id, group_id, NULLIF(everyone, FALSE)) = 1`,
    )
    .addCheckConstraint(`${accessTable}_role_check`, sql`role IN ('editor', 'user')`)
    .addCheckConstraint(`${accessTable}_everyone_role_check`, sql`NOT everyone OR role = 'user'`)
    .execute();

  await db.schema
    .createIndex(`${accessTable}_${foreignKey}_idx`)
    .on(`public.${accessTable}`)
    .column(foreignKey)
    .execute();

  await db.schema
    .createIndex(`${accessTable}_user_id_idx`)
    .on(`public.${accessTable}`)
    .column("user_id")
    .where(sql.ref("user_id"), "is not", null)
    .execute();

  await db.schema
    .createIndex(`${accessTable}_group_id_idx`)
    .on(`public.${accessTable}`)
    .column("group_id")
    .where(sql.ref("group_id"), "is not", null)
    .execute();

  await db.schema
    .createIndex(`${accessTable}_unique_user`)
    .on(`public.${accessTable}`)
    .columns([foreignKey, "user_id", "role"])
    .where(sql.ref("user_id"), "is not", null)
    .unique()
    .execute();

  await db.schema
    .createIndex(`${accessTable}_unique_group`)
    .on(`public.${accessTable}`)
    .columns([foreignKey, "group_id", "role"])
    .where(sql.ref("group_id"), "is not", null)
    .unique()
    .execute();

  await db.schema
    .createIndex(`${accessTable}_unique_everyone`)
    .on(`public.${accessTable}`)
    .column(foreignKey)
    .where(sql.ref("everyone"), "=", true)
    .unique()
    .execute();
};
