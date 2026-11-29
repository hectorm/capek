import { defineUrlConnectorType } from "#layers/connectors/shared/sql";

export const ClickHouseConnectorType = defineUrlConnectorType({
  type: "clickhouse",
  label: "ClickHouse",
  placeholder: "http://<host>:8123/<database>",
});
