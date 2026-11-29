import { z } from "zod/v4";

import { defineSqlConnectorType } from "#layers/connectors/shared/sql";
import { HTTP_REDACTED_VALUE } from "#layers/core/shared/http";

export const SqlServerConnectorType = defineSqlConnectorType({
  type: "sqlserver",
  label: "SQL Server",
  icon: "i-simple-icons-microsoftsqlserver",
  placeholder: "Server=<host>,1433;Database=<database>;Encrypt=true",
  authTypes: ["basic", "azure-service-principal", "azure-managed-identity", "none"],
  configSchema: z.discriminatedUnion("authType", [
    z.object({
      connectionString: z.string().trim().min(1).max(4000),
      authType: z.literal("basic"),
      username: z.string().max(1000).trim().default(""),
      password: z.string().max(1000).default(""),
    }),
    z.object({
      connectionString: z.string().trim().min(1).max(4000),
      authType: z.literal("azure-service-principal"),
      azureTenantId: z.string().max(1000).trim().default(""),
      azureClientId: z.string().max(1000).trim().default(""),
      azureClientSecret: z.string().max(1000).default(""),
    }),
    z.object({
      connectionString: z.string().trim().min(1).max(4000),
      authType: z.literal("azure-managed-identity"),
      azureClientId: z.string().max(1000).trim().default(""),
    }),
    z.object({
      connectionString: z.string().trim().min(1).max(4000),
      authType: z.literal("none"),
    }),
  ]),
  redactConfig: (parsed) => {
    switch (parsed.authType) {
      case "basic":
        return { ...parsed, password: HTTP_REDACTED_VALUE };
      case "azure-service-principal":
        return { ...parsed, azureClientSecret: HTTP_REDACTED_VALUE };
      case "azure-managed-identity":
      case "none":
        return parsed;
    }
  },
  resolveConfig: (incoming, stored) => {
    switch (incoming.authType) {
      case "basic":
        if (incoming.password !== HTTP_REDACTED_VALUE) {
          return incoming;
        }
        return { ...incoming, password: stored?.authType === "basic" ? stored.password : "" };
      case "azure-service-principal":
        if (incoming.azureClientSecret !== HTTP_REDACTED_VALUE) {
          return incoming;
        }
        return {
          ...incoming,
          azureClientSecret: stored?.authType === "azure-service-principal" ? stored.azureClientSecret : "",
        };
      case "azure-managed-identity":
      case "none":
        return incoming;
    }
  },
});
