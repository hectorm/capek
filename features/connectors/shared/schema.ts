import type { ColumnType, Insertable, Selectable, Updateable } from "kysely";

import type { ResourceAccessTable } from "#layers/core/shared/schema";

export interface ConnectionsTable {
  id: ColumnType<string, string | undefined, never>;
  name: string;
  description: string;
  documentation: string | null;
  type: string;
  config: string;
  createdAt: ColumnType<Date, never, never>;
  updatedAt: ColumnType<Date, never, Date>;
}

export type Connection = Selectable<ConnectionsTable>;
export type NewConnection = Insertable<ConnectionsTable>;
export type ConnectionUpdate = Updateable<ConnectionsTable>;

export type ConnectionAccessTable = ResourceAccessTable<"connectionId">;
