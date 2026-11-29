import { TRPCError } from "@trpc/server";
import { ZodError } from "zod/v4";

import type { ConnectorDriver, ConnectorQuerySettings } from "#layers/connectors/server/lib/drivers";
import type { ConnectorConfig } from "#layers/connectors/shared/connector";
import type { SqlConnectorType } from "#layers/connectors/shared/sql";
import { ClickHouseDriver } from "#layers/connectors/server/lib/sql/drivers/clickhouse";
import { MariaDBDriver } from "#layers/connectors/server/lib/sql/drivers/mariadb";
import { PostgresDriver } from "#layers/connectors/server/lib/sql/drivers/postgres";
import { SqlServerDriver } from "#layers/connectors/server/lib/sql/drivers/sqlserver";
import { executeQuery, testConnection } from "#layers/connectors/server/lib/sql/query";
import { SqlConnectorSecretsError } from "#layers/connectors/shared/sql";
import { ClickHouseConnectorType } from "#layers/connectors/shared/sql/definitions/clickhouse";
import { MariaDBConnectorType } from "#layers/connectors/shared/sql/definitions/mariadb";
import { PostgresConnectorType } from "#layers/connectors/shared/sql/definitions/postgres";
import { SqlServerConnectorType } from "#layers/connectors/shared/sql/definitions/sqlserver";

// Runs the queries of a type of connector in read-only mode
export interface SqlDriver {
  readonly validationQuery: string;
  execute: (
    connectorConfig: ConnectorConfig,
    sql: string,
    settings: ConnectorQuerySettings,
  ) => Promise<Record<string, unknown>[]>;
}

export interface SqlConnector {
  definition: SqlConnectorType;
  driver: SqlDriver;
}

const sqlConnectors: readonly SqlConnector[] = [
  { definition: ClickHouseConnectorType, driver: new ClickHouseDriver() },
  { definition: MariaDBConnectorType, driver: new MariaDBDriver() },
  { definition: PostgresConnectorType, driver: new PostgresDriver() },
  { definition: SqlServerConnectorType, driver: new SqlServerDriver() },
];

export const sqlConnectorDrivers: readonly ConnectorDriver[] = sqlConnectors.map((connector) => ({
  type: connector.definition.type,
  capabilities: { query: (config, sql, settings) => executeQuery(connector, config, sql, settings) },

  redactConfig(config) {
    return connector.definition.redactConfig(config);
  },

  resolveConfig(incoming, stored) {
    try {
      return connector.definition.resolveConfig(incoming, stored ?? {});
    } catch (error) {
      if (error instanceof ZodError) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Invalid connection configuration",
          cause: error,
        });
      }
      if (error instanceof SqlConnectorSecretsError) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error.message,
        });
      }
      throw error;
    }
  },

  testConnection(config, signal) {
    return testConnection(connector, config, signal);
  },
}));
