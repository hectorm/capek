import type { ConnectionAccessTable, ConnectionsTable } from "#layers/connectors/shared/schema";

declare module "#layers/core/shared/schema" {
  interface Database {
    connectorsConnections: ConnectionsTable;
    connectorsConnectionAccess: ConnectionAccessTable;
  }
}
