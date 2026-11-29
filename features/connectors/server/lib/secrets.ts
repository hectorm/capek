import type { ConnectorConfig } from "#layers/connectors/shared/connector";
import { useSecrets } from "#layers/core/server/lib/secrets";

const CONNECTION_CONFIG_CONTEXT = "connectors_connections.config";

export const encryptConnectionConfig = (config: ConnectorConfig): string => {
  return useSecrets().encrypt(JSON.stringify(config), CONNECTION_CONFIG_CONTEXT);
};

export const decryptConnectionConfig = (config: string): ConnectorConfig => {
  return JSON.parse(useSecrets().decrypt(config, CONNECTION_CONFIG_CONTEXT)) as ConnectorConfig;
};
