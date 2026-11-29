import { sqlConnectorDrivers } from "#layers/connectors/server/lib/sql";
import * as m0001_initial from "#layers/connectors/server/migrations/0001_initial";
import { connectorsSecurity } from "#layers/connectors/server/security";
import { connectorsSeed } from "#layers/connectors/server/seed";
import { ConnectorsPermissions, ConnectorsRolePermissions } from "#layers/connectors/shared/rbac";
import { defineServerFeature } from "#layers/core/server/lib/features/define";

export default defineServerFeature({
  name: "connectors",
  connectors: sqlConnectorDrivers,
  migrations: {
    "0001_initial": m0001_initial,
  },
  security: connectorsSecurity,
  permissions: Object.values(ConnectorsPermissions),
  rolePermissions: ConnectorsRolePermissions,
  seed: connectorsSeed,
});
