import type { Kysely } from "kysely";
import { TRPCError } from "@trpc/server";
import { sql } from "kysely";

import type { ConnectorQuerySettings } from "#layers/connectors/server/lib/drivers";
import type { Connection } from "#layers/connectors/shared/schema";
import type { AuthUser } from "#layers/core/server/lib/authn/strategies";
import type { ResourceFilter, ResourceName } from "#layers/core/server/lib/authz/resources";
import type { Database } from "#layers/core/shared/schema";
import { selectConnections } from "#layers/connectors/server/lib/connections";
import { findConnectorDriver, getConnectorDrivers } from "#layers/connectors/server/lib/drivers";
import { ConnectionResource } from "#layers/connectors/server/lib/resources";
import { decryptConnectionConfig } from "#layers/connectors/server/lib/secrets";
import { listResources } from "#layers/core/server/lib/authz/resources";
import { withResourceTransaction } from "#layers/core/server/lib/database";
import { useLogger } from "#layers/core/server/lib/logger";

const logger = useLogger();

const listQueryTypes = async (): Promise<string[]> => {
  const drivers = await getConnectorDrivers();

  return drivers.filter((driver) => driver.capabilities.query).map((driver) => driver.type);
};

export const listQueryConnectionNames = async (
  db: Kysely<Database>,
  filter: ResourceFilter,
): Promise<ResourceName[]> => {
  const types = await listQueryTypes();

  return listResources(db, ConnectionResource, filter, sql`${sql.ref("type")} = ANY(${types}::TEXT[])`);
};

export const listQueryConnections = async (
  db: Kysely<Database>,
  ids: readonly string[],
): Promise<Pick<Connection, "id" | "name" | "type" | "documentation">[]> => {
  if (ids.length === 0) {
    return [];
  }

  const types = await listQueryTypes();

  return db
    .selectFrom("connectorsConnections")
    .select(["id", "name", "type", "documentation"])
    .where("id", "in", ids)
    .where("type", "in", types)
    .orderBy("name")
    .execute();
};

export const queryConnection = async (
  user: AuthUser,
  connection: Pick<Connection, "id" | "type">,
  statement: string,
  settings: ConnectorQuerySettings,
): Promise<Record<string, unknown>[]> => {
  const driver = await findConnectorDriver(connection.type);
  const stored = await withResourceTransaction(user, ConnectionResource.type, "use", (trx) => {
    return selectConnections(trx, connection.type).select("config").where("id", "=", connection.id).executeTakeFirst();
  });
  if (!stored || !driver?.capabilities.query) {
    logger.warn({ connectionId: connection.id }, "Connection not found");
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Connection not found",
    });
  }

  try {
    return await driver.capabilities.query(decryptConnectionConfig(stored.config), statement, settings);
  } catch (error) {
    logger.warn({ connectionId: connection.id, error }, "Connection query failed");
    throw error;
  }
};
