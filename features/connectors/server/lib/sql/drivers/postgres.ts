import { Buffer } from "node:buffer";

import pg from "pg";

import type { ConnectorQuerySettings } from "#layers/connectors/server/lib/drivers";
import type { SqlDriver } from "#layers/connectors/server/lib/sql";
import type { ConnectorConfig } from "#layers/connectors/shared/connector";
import { connectionUrl, toRow } from "#layers/connectors/server/lib/sql/drivers/common";
import { ResultTooLargeError } from "#layers/connectors/server/lib/sql/errors";
import { PostgresConnectorType } from "#layers/connectors/shared/sql/definitions/postgres";
import { pinnedSockets } from "#layers/core/server/lib/network";

const DEFAULT_PORT = 5432;
const URL_OPTIONS = new Set(["ssl", "sslmode", "application_name", "options"]);

const SYNTAX_ERROR = "42601";

const DATE_TYPES: ReadonlySet<unknown> = new Set([
  pg.types.builtins.DATE,
  pg.types.builtins.TIMESTAMP,
  pg.types.builtins.TIMESTAMPTZ,
]);
const types: pg.CustomTypesConfig = {
  getTypeParser: (oid, format) => {
    return DATE_TYPES.has(oid) ? (value: string) => value : (pg.types.getTypeParser(oid, format) as unknown);
  },
};

export class PostgresDriver implements SqlDriver {
  readonly validationQuery = "SELECT 1";

  async execute(
    connectorConfig: ConnectorConfig,
    sql: string,
    settings: ConnectorQuerySettings,
  ): Promise<Record<string, unknown>[]> {
    const config = PostgresConnectorType.configSchema.parse(connectorConfig);

    const url = connectionUrl(config, URL_OPTIONS);
    const clientConfig = {
      connectionString: url.toString(),
      connectionTimeoutMillis: settings.requestTimeoutMs,
      types,
      stream: pinnedSockets(url.hostname, Number(url.port || DEFAULT_PORT)),
    };
    const client = new pg.Client(clientConfig);

    let pid: number | undefined;
    const cancel = async (): Promise<void> => {
      const canceller = new pg.Client({ ...clientConfig, query_timeout: settings.requestTimeoutMs });
      try {
        await canceller.connect();
        await canceller.query("SELECT pg_cancel_backend($1)", [pid]);
      } catch {
        // Cancellation is best effort once the server stops responding
      } finally {
        await canceller.end().catch(() => undefined);
      }
    };
    const onAbort = (): void => {
      if (pid !== undefined) {
        void cancel();
      }
      // Closing the socket releases the query even if the server never acknowledges cancellation
      client.connection.stream.destroy();
    };

    client.on("error", () => undefined);

    try {
      settings.signal?.throwIfAborted();
      settings.signal?.addEventListener("abort", onAbort, { once: true });
      await client.connect();

      const { maxBytes } = settings;
      if (maxBytes) {
        let bytes = 0;
        client.connection.stream.on("data", (chunk: Uint8Array) => {
          bytes += chunk.byteLength;
          if (bytes > maxBytes) {
            client.connection.stream.destroy(new ResultTooLargeError(maxBytes));
          }
        });
      }

      if (settings.signal) {
        const backend = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        pid = backend.rows[0]?.pid;
      }
      await client.query("BEGIN TRANSACTION READ ONLY");
      if (settings.statementTimeoutMs) {
        await client.query(`SET LOCAL statement_timeout = ${String(settings.statementTimeoutMs)}`);
      }

      const run = (text: string): Promise<Record<string, unknown>[]> => {
        return new Promise((resolve, reject) => {
          const rows: Record<string, unknown>[] = [];
          let bytes = 0;
          const queryConfig: pg.QueryArrayConfig & { queryMode: "extended" } = {
            text,
            rowMode: "array",
            queryMode: "extended",
          };
          const query = client.query(new pg.Query<unknown[]>(queryConfig));
          query.on("row", (values, result) => {
            if (settings.maxRows && rows.length >= settings.maxRows) {
              resolve(rows);
              return;
            }

            const row = toRow(result?.fields.map((field) => field.name) ?? [], values);
            rows.push(row);
            bytes += Buffer.byteLength(JSON.stringify(row));
            if (settings.maxBytes && bytes > settings.maxBytes) {
              reject(new ResultTooLargeError(settings.maxBytes));
            }
          });
          query.on("end", () => {
            resolve(rows);
          });
          query.on("error", reject);
        });
      };
      const statement = sql.trimEnd().replace(/;$/, "");
      if (!settings.maxRows) {
        return await run(statement);
      }
      await client.query("SAVEPOINT connector_limit");
      try {
        return await run(`SELECT * FROM (\n${statement}\n) AS connector_rows LIMIT ${String(settings.maxRows)}`);
      } catch (error) {
        if ((error as { code?: string }).code !== SYNTAX_ERROR) {
          throw error;
        }
        await client.query("ROLLBACK TO SAVEPOINT connector_limit");
        return await run(statement);
      }
    } catch (error) {
      settings.signal?.throwIfAborted();
      throw error;
    } finally {
      settings.signal?.removeEventListener("abort", onAbort);
      await client.end().catch(() => undefined);
    }
  }
}
