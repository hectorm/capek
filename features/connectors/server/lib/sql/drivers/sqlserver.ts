import { Buffer } from "node:buffer";
import { once } from "node:events";
import type { Socket } from "node:net";

import type { TokenCredential } from "@azure/identity";
import type { ConnectionAuthentication, ConnectionOptions } from "tedious";
import { ManagedIdentityCredential } from "@azure/identity";
import { parse } from "@tediousjs/connection-string";
import { Connection, Request } from "tedious";
import { instanceLookup } from "tedious/lib/instance-lookup.js";

import type { ConnectorQuerySettings } from "#layers/connectors/server/lib/drivers";
import type { SqlDriver } from "#layers/connectors/server/lib/sql";
import type { ConnectorConfig } from "#layers/connectors/shared/connector";
import { toRow } from "#layers/connectors/server/lib/sql/drivers/common";
import { ResultTooLargeError } from "#layers/connectors/server/lib/sql/errors";
import { SqlServerConnectorType } from "#layers/connectors/shared/sql/definitions/sqlserver";
import { allowedHost, allowedSocket, HostNotAllowedError } from "#layers/core/server/lib/network";

interface TediousColumn {
  metadata: { colName: string };
  value: unknown;
}

interface ParseTarget {
  server: string;
  options: ConnectionOptions;
}

type SqlServerConfig = ReturnType<typeof SqlServerConnectorType.configSchema.parse>;

const AZURE_DATABASE_HOST_SUFFIXES = [
  ".database.windows.net",
  ".database.usgovcloudapi.net",
  ".database.chinacloudapi.cn",
  ".database.cloudapi.de",
  ".sql.azuresynapse.net",
  ".datawarehouse.fabric.microsoft.com",
  ".database.fabric.microsoft.com",
];

const DATABASE_TOKEN_SCOPES = new Set([
  "https://database.windows.net/.default",
  "https://database.usgovcloudapi.net/.default",
  "https://database.chinacloudapi.cn/.default",
  "https://database.cloudapi.de/.default",
]);

const BROWSER_PORT = "1434";
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

const managedIdentities = new Map<string, ManagedIdentityCredential>();

export const databaseCredential = (clientId: string): TokenCredential => {
  let credential = managedIdentities.get(clientId);
  if (!credential) {
    credential = new ManagedIdentityCredential(clientId ? { clientId } : undefined);
    managedIdentities.set(clientId, credential);
  }

  return {
    getToken: (scopes, options) => {
      const requested = [scopes].flat();
      if (!requested.every((scope) => DATABASE_TOKEN_SCOPES.has(scope))) {
        return Promise.reject(
          new Error(`The server asked for a token for "${requested.join(", ")}", which is not a database`),
        );
      }
      return credential.getToken(scopes, options);
    },
  };
};

export class SqlServerDriver implements SqlDriver {
  readonly validationQuery = "SELECT 1";

  async execute(
    connectorConfig: ConnectorConfig,
    sql: string,
    settings: ConnectorQuerySettings,
  ): Promise<Record<string, unknown>[]> {
    const config = SqlServerConnectorType.configSchema.parse(connectorConfig);

    const { server, options } = this.parseConnectionString(config.connectionString);
    const authentication = this.buildAuthentication(config);

    if (config.authType === "azure-managed-identity") {
      if (!AZURE_DATABASE_HOST_SUFFIXES.some((suffix) => server.toLowerCase().endsWith(suffix))) {
        throw new Error(
          `Managed identities only connect to the databases of Azure, and "${server}" is not one of them`,
        );
      }
      options.encrypt = options.encrypt === "strict" ? "strict" : true;
      options.trustServerCertificate = false;
    }

    options.readOnlyIntent = true;
    // Closing the connection rolls back implicit transactions unless the batch commits them
    options.enableImplicitTransactions = true;
    if (settings.requestTimeoutMs) {
      options.connectTimeout = settings.requestTimeoutMs;
    }
    if (settings.statementTimeoutMs) {
      options.requestTimeout = settings.statementTimeoutMs;
    }
    if (settings.maxBytes) {
      options.textsize = 2 * settings.maxBytes;
    }
    if (options.instanceName !== undefined && !options.port) {
      const connectTimeout = options.connectTimeout ?? DEFAULT_CONNECT_TIMEOUT_MS;
      const deadline = AbortSignal.timeout(connectTimeout);
      const signal = settings.signal ? AbortSignal.any([settings.signal, deadline]) : deadline;
      const { lookup } = allowedHost(server, BROWSER_PORT);
      const { instanceName } = options;
      const aborted = once(signal, "abort").then(() => Promise.reject(signal.reason as Error));
      const lookedUp = instanceLookup({
        server,
        instanceName,
        timeout: connectTimeout,
        signal,
        lookup: lookup as Parameters<typeof instanceLookup>[0]["lookup"],
      });
      options.port = await Promise.race([lookedUp, aborted]).catch((error: unknown) => {
        settings.signal?.throwIfAborted();
        if (error instanceof HostNotAllowedError) {
          throw error;
        }
        throw new Error(`The instance "${instanceName}" of "${server}" could not be found`, { cause: error });
      });
      delete options.instanceName;
    }
    options.connector = (async (
      { host, port }: { host: string; port: number },
      _lookup: unknown,
      signal: AbortSignal,
    ) => {
      const socket = allowedSocket(host, port).connect();
      await once(socket, "connect", { signal }).catch((error: unknown) => {
        socket.destroy();
        throw error;
      });
      return socket;
    }) as () => Promise<Socket>;

    const connection = new Connection({ server, authentication, options });
    const onAbort = (): void => {
      connection.cancel();
    };

    try {
      settings.signal?.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        connection.once("connect", (error?: Error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
        connection.once("error", reject);
        connection.connect();
      });

      settings.signal?.addEventListener("abort", onAbort, { once: true });
      settings.signal?.throwIfAborted();
      return await new Promise<Record<string, unknown>[]>((resolve, reject) => {
        const rows: Record<string, unknown>[] = [];
        let bytes = 0;
        let hasResultSet = false;
        let cancelled = false;
        const request = new Request(sql, (error) => {
          if (error && !cancelled) {
            reject(error);
          } else if (!hasResultSet) {
            reject(new Error("The statement returned no result, and changes to data are not kept"));
          } else {
            resolve(rows);
          }
        });
        request.on("columnMetadata", () => {
          hasResultSet = true;
        });
        request.on("row", (columns: TediousColumn[]) => {
          if (cancelled) {
            return;
          }
          if (settings.maxRows && rows.length >= settings.maxRows) {
            cancelled = true;
            connection.cancel();
            return;
          }

          const row = toRow(
            columns.map((column) => column.metadata.colName),
            columns.map((column) => column.value),
          );
          rows.push(row);
          bytes += Buffer.byteLength(JSON.stringify(row));
          if (settings.maxBytes && bytes > settings.maxBytes) {
            cancelled = true;
            connection.cancel();
            reject(new ResultTooLargeError(settings.maxBytes));
          }
        });
        connection.execSqlBatch(request);
      });
    } finally {
      settings.signal?.removeEventListener("abort", onAbort);
      try {
        connection.close();
      } catch {
        // A close error must not replace the query result or error
      }
    }
  }

  private buildAuthentication(config: SqlServerConfig): ConnectionAuthentication {
    switch (config.authType) {
      case "basic":
        return {
          type: "default",
          options: {
            userName: config.username,
            password: config.password,
          },
        };
      case "azure-service-principal":
        return {
          type: "azure-active-directory-service-principal-secret",
          options: {
            tenantId: config.azureTenantId,
            clientId: config.azureClientId,
            clientSecret: config.azureClientSecret,
          },
        };
      case "azure-managed-identity":
        return {
          type: "token-credential",
          options: {
            credential: databaseCredential(config.azureClientId),
          },
        };
      case "none":
        return { type: "default", options: {} };
    }
  }

  private parseConnectionString(connectionString: string): ParseTarget {
    const target: ParseTarget = { server: "", options: {} };

    for (const [key, value] of parse(connectionString)) {
      switch (key) {
        case "addr":
        case "address":
        case "server":
        case "network address":
        case "data source": {
          // Parse "[tcp:]host[\instance][,port]"
          let host = value.trim().replace(/^tcp:\s*/i, "");
          const commaIndex = host.lastIndexOf(",");
          if (commaIndex >= 0) {
            const port = Number.parseInt(host.slice(commaIndex + 1).trim(), 10);
            if (!Number.isNaN(port)) {
              target.options.port = port;
              host = host.slice(0, commaIndex).trim();
            }
          }
          const backslashIndex = host.indexOf("\\");
          if (backslashIndex >= 0) {
            target.options.instanceName = host.slice(backslashIndex + 1).trim();
            host = host.slice(0, backslashIndex).trim();
          }
          target.server = host;
          break;
        }
        case "database":
        case "initial catalog":
          target.options.database = value;
          break;
        case "encrypt":
          target.options.encrypt = value.trim().toLowerCase() === "strict" ? "strict" : this.toBoolean(value);
          break;
        case "trustservercertificate":
          target.options.trustServerCertificate = this.toBoolean(value);
          break;
        case "packet size":
          target.options.packetSize = this.toNumber(value);
          break;
        case "connectretrycount":
          target.options.maxRetriesOnTransientErrors = this.toNumber(value);
          break;
        case "connectretryinterval":
          target.options.connectionRetryInterval = this.toNumber(value) * 1000;
          break;
        case "language":
        case "current language":
          target.options.language = value;
          break;
        case "wsid":
        case "workstation id":
          target.options.workstationId = value;
          break;
      }
    }

    return target;
  }

  private toBoolean(value: string): boolean {
    const trimmed = value.trim();
    if (/^(true|yes|1)$/i.test(trimmed)) {
      return true;
    }
    if (/^(false|no|0)$/i.test(trimmed)) {
      return false;
    }
    throw new Error(`The value "${value}" of the connection string is not a boolean`);
  }

  private toNumber(value: string): number {
    const trimmed = value.trim();
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isFinite(parsed)) {
      throw new Error(`The value "${value}" of the connection string is not a number`);
    }
    return parsed;
  }
}
