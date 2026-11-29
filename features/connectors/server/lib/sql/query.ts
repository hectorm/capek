import type { ConnectorQuerySettings } from "#layers/connectors/server/lib/drivers";
import type { SqlConnector } from "#layers/connectors/server/lib/sql";
import type { ConnectorConfig } from "#layers/connectors/shared/connector";

const VALIDATION_PHASE_TIMEOUT_MS = 5_000;

// The deadline covers both connection setup and statement execution
export const executeQuery = async (
  connector: SqlConnector,
  config: ConnectorConfig,
  sql: string,
  settings: ConnectorQuerySettings,
): Promise<Record<string, unknown>[]> => {
  const deadline = settings.requestTimeoutMs
    ? AbortSignal.timeout(settings.requestTimeoutMs + (settings.statementTimeoutMs ?? 0))
    : undefined;
  const signal = AbortSignal.any([settings.signal, deadline].filter((s) => s !== undefined));
  try {
    return await connector.driver.execute(config, sql, { ...settings, signal });
  } catch (error) {
    if (deadline?.aborted && !settings.signal?.aborted) {
      throw new Error("The query took longer than the time it is allowed to run", { cause: error });
    }
    throw error;
  }
};

export const testConnection = async (
  connector: SqlConnector,
  config: ConnectorConfig,
  signal?: AbortSignal,
): Promise<void> => {
  await executeQuery(connector, config, connector.driver.validationQuery, {
    signal,
    statementTimeoutMs: VALIDATION_PHASE_TIMEOUT_MS,
    requestTimeoutMs: VALIDATION_PHASE_TIMEOUT_MS,
  });
};
