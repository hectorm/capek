import type { SecurityDefinition } from "#layers/core/server/lib/database/security";
import { ConnectionResource } from "#layers/connectors/server/lib/resources";
import { sharedResourcePolicies } from "#layers/core/server/lib/database/security";

export const connectorsSecurity: SecurityDefinition = {
  sharedResources: [ConnectionResource],
  statements: () => [...sharedResourcePolicies(ConnectionResource)],
};
