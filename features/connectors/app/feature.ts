import type { AsyncComponentLoader, Component } from "vue";

import type { ConnectorEditor } from "#layers/connectors/app/utils/editors";
import type { SqlConnectorType } from "#layers/connectors/shared/sql";
import { ConnectorsPermissions } from "#layers/connectors/shared/rbac";
import { ClickHouseConnectorType } from "#layers/connectors/shared/sql/definitions/clickhouse";
import { MariaDBConnectorType } from "#layers/connectors/shared/sql/definitions/mariadb";
import { PostgresConnectorType } from "#layers/connectors/shared/sql/definitions/postgres";
import { SqlServerConnectorType } from "#layers/connectors/shared/sql/definitions/sqlserver";
import { defineAppFeature } from "#layers/core/app/utils/features";
import { HTTP_REDACTED_VALUE } from "#layers/core/shared/http";

const urlFields: AsyncComponentLoader<Component> = () => {
  return import("#layers/connectors/app/components/connections/UrlFields.vue");
};

const sqlServerFields: AsyncComponentLoader<Component> = () => {
  return import("#layers/connectors/app/components/connections/SqlServerFields.vue");
};

const sqlEditor = (definition: SqlConnectorType, component: AsyncComponentLoader<Component>): ConnectorEditor => ({
  type: definition.type,
  label: definition.label,
  icon: definition.icon,
  supportsDocumentation: true,
  defaults: { authType: definition.authTypes[0] },
  getConfigSchema: (stored, translate) => {
    return definition.configSchema.superRefine((config, ctx) => {
      if (stored && config.connectionString !== stored.connectionString) {
        for (const [key, value] of Object.entries(config)) {
          if (value === HTTP_REDACTED_VALUE) {
            ctx.addIssue({ code: "custom", path: [key], message: translate("errors.secretRequired") });
          }
        }
      }
    });
  },
  getTestConfig: (config) => (config.connectionString ? config : undefined),
  component,
  componentProps: { placeholder: definition.placeholder, authTypes: definition.authTypes },
});

export default defineAppFeature({
  name: "connectors",
  connectors: [
    sqlEditor(ClickHouseConnectorType, urlFields),
    sqlEditor(MariaDBConnectorType, urlFields),
    sqlEditor(PostgresConnectorType, urlFields),
    sqlEditor(SqlServerConnectorType, sqlServerFields),
  ],
  studioTabs: [
    {
      label: "connectors.pages.studio.connectors.tab",
      icon: "i-lucide-plug",
      to: "/studio/connectors",
      permissions: [
        ConnectorsPermissions.ConnectionCreate,
        ConnectorsPermissions.ConnectionUpdateAll,
        ConnectorsPermissions.ConnectionUpdateOwn,
      ],
      order: 40,
    },
  ],
});
