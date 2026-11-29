import { defineUrlConnectorType } from "#layers/connectors/shared/sql";

export const ClickHouseConnectorType = defineUrlConnectorType({
  type: "clickhouse",
  label: "ClickHouse",
  icon: "i-simple-icons-clickhouse",
  placeholder: "http://<host>:8123/<database>",
});
