import { defineUrlConnectorType } from "#layers/connectors/shared/sql";

export const PostgresConnectorType = defineUrlConnectorType({
  type: "postgres",
  label: "PostgreSQL",
  placeholder: "postgres://<host>:5432/<database>",
});
