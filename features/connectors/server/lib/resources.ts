import { defineSharedResource } from "#layers/core/server/lib/authz/resources";

export const ConnectionResource = defineSharedResource({
  type: "connectors_connection",
  table: "connectors_connections",
  foreignKey: "connection_id",
});
