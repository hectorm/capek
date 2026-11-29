import { defineUrlConnectorType } from "#layers/connectors/shared/sql";

export const MariaDBConnectorType = defineUrlConnectorType({
  type: "mariadb",
  label: "MariaDB / MySQL",
  icon: "i-simple-icons-mariadb",
  placeholder: "mariadb://<host>:3306/<database>",
});
