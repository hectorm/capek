# Connectors

The Connectors tab in Studio lets users configure and test connections to external services. It includes ClickHouse,
MariaDB / MySQL, PostgreSQL and SQL Server. Other features can add connector types to the same tab.

Editors can document database schemas and example queries in Studio.

## Access

Administrators and creators can create connections. Editors manage and share them. Users, groups or everyone signed in
can use the connections shared with them, and auditors can read all of them. The application encrypts stored
configurations and masks secrets in Studio.

Use read-only database credentials for SQL connections. Agents can query the connections assigned to them when the
caller has access.

## Configuration

The `connectors` section of the [seed configuration](../core/README.md#seed) creates connections by name.

```yaml
connectors:
  connections:
    - name: "sales"
      type: "postgres"
      config:
        connectionString: "postgres://db.example.com:5432/sales"
        authType: "none"
```

## Extending

A feature registers its types in the `connectors` arrays of its client and server feature definitions. A type takes the
name of its feature or starts with `<feature>_`, such as `inventory_orders`. The client provides the label, the icon and
the configuration form. The icon is the mark of the product in Simple Icons, such as `i-simple-icons-postgresql`. A
feature whose product has no mark there provides it as an SVG icon of its own. The server validates, masks and tests the
configuration and supplies the capabilities that other features can consume.

Connectors defines the `query` capability, which runs read-only SQL. A feature that runs queries calls
`queryConnection`, which checks that the caller can use the connection. A feature that consumes another capability adds
it to the `ConnectorCapabilities` interface through declaration merging.

A feature that serves its own types reads their stored configuration with `findConnectionConfig`. It resolves a
connection by ID or name with `findConnection`, or with `findUsableConnection` when the caller has to be able to use it.
Its forms list the connections that the caller can use with the `listUsable` procedure. That feature authorizes whoever
receives what the configuration gives access to. See [Extension points](../README.md#extension-points).
