import type { Kysely, SelectQueryBuilder } from "kysely";
import { sql } from "kysely";

import type { ConnectorConfig } from "#layers/connectors/shared/connector";
import type { ResourceName } from "#layers/core/server/lib/authz/resources";
import type { Database } from "#layers/core/shared/schema";
import { ConnectionResource } from "#layers/connectors/server/lib/resources";
import { decryptConnectionConfig } from "#layers/connectors/server/lib/secrets";
import { resourceAccess } from "#layers/core/server/lib/database/security";

export type ConnectionReference = { id: string } | { name: string };

export const selectConnections = (
  db: Kysely<Database>,
  type: string,
): SelectQueryBuilder<Database, "connectorsConnections", ResourceName> => {
  return db.selectFrom("connectorsConnections").select(["id", "name"]).where("type", "=", type);
};

const findReferencedConnection = (
  query: SelectQueryBuilder<Database, "connectorsConnections", ResourceName>,
  reference: ConnectionReference,
): Promise<ResourceName | undefined> => {
  return (
    "id" in reference ? query.where("id", "=", reference.id) : query.where("name", "=", reference.name)
  ).executeTakeFirst();
};

export const findConnection = (
  db: Kysely<Database>,
  type: string,
  reference: ConnectionReference,
): Promise<ResourceName | undefined> => {
  return findReferencedConnection(selectConnections(db, type), reference);
};

// The transaction of another feature has no use scope for the policies to narrow this lookup
export const findUsableConnection = (
  db: Kysely<Database>,
  type: string,
  reference: ConnectionReference,
): Promise<ResourceName | undefined> => {
  const usable = sql.raw<boolean>(resourceAccess(ConnectionResource, "use", `${ConnectionResource.table}.id`));

  return findReferencedConnection(selectConnections(db, type).where(usable), reference);
};

// The caller authorizes whoever receives what the configuration gives access to
export const findConnectionConfig = async (
  db: Kysely<Database>,
  type: string,
  id: string,
): Promise<ConnectorConfig | undefined> => {
  const connection = await db
    .selectFrom("connectorsConnections")
    .select("config")
    .where("id", "=", id)
    .where("type", "=", type)
    .executeTakeFirst();

  return connection && decryptConnectionConfig(connection.config);
};
