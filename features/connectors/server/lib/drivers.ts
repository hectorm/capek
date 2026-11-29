import type { ConnectorConfig } from "#layers/connectors/shared/connector";
import type { ServerFeature } from "#layers/core/server/lib/features/define";

export interface ConnectorQuerySettings {
  statementTimeoutMs?: number;
  requestTimeoutMs?: number;
  maxRows?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

export type ConnectorQuery = (
  config: ConnectorConfig,
  sql: string,
  settings: ConnectorQuerySettings,
) => Promise<Record<string, unknown>[]>;

// Features declare the capabilities that they consume through declaration merging
interface ConnectorCapabilities {
  query?: ConnectorQuery;
}

export interface ConnectorDriver {
  // Persisted type identifier
  type: string;
  capabilities: ConnectorCapabilities;
  redactConfig: (config: ConnectorConfig) => ConnectorConfig;
  // Redacted fields retain their stored values
  resolveConfig: (incoming: ConnectorConfig, stored?: ConnectorConfig) => ConnectorConfig;
  // A failed test throws the reason
  testConnection: (config: ConnectorConfig, signal?: AbortSignal) => Promise<void>;
}

declare module "#layers/core/server/lib/features/define" {
  interface ServerFeature {
    connectors?: readonly ConnectorDriver[];
  }
}

export const collectConnectorDrivers = (features: readonly ServerFeature[]): ConnectorDriver[] => {
  const drivers: ConnectorDriver[] = [];
  for (const feature of features) {
    for (const driver of feature.connectors ?? []) {
      if (drivers.some((other) => other.type === driver.type)) {
        throw new Error(`Duplicate connector type "${driver.type}" in feature "${feature.name}"`);
      }
      // The types of this feature keep the names of their databases
      if (
        feature.name !== "connectors" &&
        driver.type !== feature.name &&
        !driver.type.startsWith(`${feature.name}_`)
      ) {
        throw new Error(
          `Connector type "${driver.type}" of feature "${feature.name}" must be named "${feature.name}" or start with "${feature.name}_"`,
        );
      }
      drivers.push(driver);
    }
  }
  return drivers;
};

let registered: readonly ConnectorDriver[] | undefined;

export const getConnectorDrivers = async (): Promise<readonly ConnectorDriver[]> => {
  if (registered) {
    return registered;
  }

  // A static import closes a cycle through the feature definitions
  const { getServerFeatures } = await import("#layers/core/server/lib/features");
  registered = collectConnectorDrivers(getServerFeatures());
  return registered;
};

// Undefined for the connections stored with a type that is no longer registered
export const findConnectorDriver = async (type: string): Promise<ConnectorDriver | undefined> => {
  const drivers = await getConnectorDrivers();

  return drivers.find((driver) => driver.type === type);
};
