import { z } from "zod/v4";

import type { ConnectorConfig } from "#layers/connectors/shared/connector";
import { HTTP_REDACTED_VALUE } from "#layers/core/shared/http";

export interface SqlConnectorType<S extends z.ZodType<ConnectorConfig> = z.ZodType<ConnectorConfig>> {
  // Persisted type identifier
  type: string;
  label: string;
  icon: string;
  // Example connection string
  placeholder: string;
  authTypes: readonly string[];
  configSchema: S;
  redactConfig: (config: ConnectorConfig) => ConnectorConfig;
  // Redacted fields retain their stored values
  resolveConfig: (incoming: ConnectorConfig, stored: ConnectorConfig) => ConnectorConfig;
}

export class SqlConnectorSecretsError extends Error {
  public constructor() {
    super("The hidden secrets have to be entered again to change the connection string");
    this.name = "SqlConnectorSecretsError";
  }
}

export const defineSqlConnectorType = <S extends z.ZodType<{ authType: string }>>(definition: {
  type: string;
  label: string;
  icon: string;
  placeholder: string;
  authTypes: readonly z.infer<S>["authType"][];
  configSchema: S;
  redactConfig: (parsed: z.infer<S>) => ConnectorConfig;
  resolveConfig: (incoming: z.infer<S>, stored: z.infer<S> | undefined) => ConnectorConfig;
}): SqlConnectorType<S> => ({
  type: definition.type,
  label: definition.label,
  icon: definition.icon,
  placeholder: definition.placeholder,
  authTypes: definition.authTypes,
  configSchema: definition.configSchema,
  redactConfig: (config) => {
    const parsedConfig = definition.configSchema.safeParse(config);
    return parsedConfig.success ? definition.redactConfig(parsedConfig.data) : {};
  },
  resolveConfig: (incoming, stored) => {
    const parsedIncoming = definition.configSchema.parse(incoming);
    const parsedStored = definition.configSchema.safeParse(stored);
    const config = definition.resolveConfig(parsedIncoming, parsedStored.success ? parsedStored.data : undefined);

    // Reusing stored secrets requires the same connection string
    const reusesStoredSecret = Object.entries(config).some(
      ([key, value]) => Boolean(value) && value !== (parsedIncoming as ConnectorConfig)[key],
    );
    if (reusesStoredSecret && config.connectionString !== stored.connectionString) {
      throw new SqlConnectorSecretsError();
    }
    return config;
  },
});

const ConnectionUrlSchema = z.url().refine((value) => !URL.parse(value)?.password, {
  message: "The password of the connection string has to be entered in its own field",
});

const UrlConnectorConfigSchema = z.discriminatedUnion("authType", [
  z.object({
    connectionString: ConnectionUrlSchema,
    authType: z.literal("basic"),
    username: z.string().max(1000).trim().default(""),
    password: z.string().max(1000).default(""),
  }),
  z.object({
    connectionString: ConnectionUrlSchema,
    authType: z.literal("none"),
  }),
]);

export type UrlConnectorConfig = z.infer<typeof UrlConnectorConfigSchema>;

export const defineUrlConnectorType = (definition: {
  type: string;
  label: string;
  icon: string;
  placeholder: string;
}): SqlConnectorType<typeof UrlConnectorConfigSchema> => {
  return defineSqlConnectorType({
    ...definition,
    authTypes: ["basic", "none"],
    configSchema: UrlConnectorConfigSchema,
    redactConfig: (parsed) => (parsed.authType === "basic" ? { ...parsed, password: HTTP_REDACTED_VALUE } : parsed),
    resolveConfig: (incoming, stored) => {
      if (incoming.authType !== "basic" || incoming.password !== HTTP_REDACTED_VALUE) {
        return incoming;
      }
      return { ...incoming, password: stored?.authType === "basic" ? stored.password : "" };
    },
  });
};
