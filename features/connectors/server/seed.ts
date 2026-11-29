import { z } from "zod/v4";

import type { ConnectorConfig } from "#layers/connectors/shared/connector";
import { collectConnectorDrivers } from "#layers/connectors/server/lib/drivers";
import { ConnectionResource } from "#layers/connectors/server/lib/resources";
import { encryptConnectionConfig } from "#layers/connectors/server/lib/secrets";
import { ConnectorConfigSchema } from "#layers/connectors/shared/connector";
import { defineSeed, SeedAccessSchema } from "#layers/core/server/lib/seed";

const SeedConnectionSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(1000).trim().default(""),
  documentation: z.string().max(100000).trim().optional(),
  type: z.string().min(1).max(100),
  config: ConnectorConfigSchema,
  access: SeedAccessSchema,
});

export const connectorsSeed = defineSeed({
  schema: {
    connections: z.array(SeedConnectionSchema).max(1000).default([]),
  },
  async run(config, { db, logger, features, grantAccess }) {
    const drivers = collectConnectorDrivers(features);

    // Connection seeds match on name
    for (const connectionConfig of config.connections) {
      const existing = await db
        .selectFrom("connectorsConnections")
        .where("name", "=", connectionConfig.name)
        .select("id")
        .executeTakeFirst();

      if (existing) {
        logger.info({ name: connectionConfig.name }, "Connection already exists, skipping");
        continue;
      }

      const driver = drivers.find((candidate) => candidate.type === connectionConfig.type);
      if (!driver) {
        throw new Error(`Connector type "${connectionConfig.type}" of "${connectionConfig.name}" is not supported`);
      }

      let resolved: ConnectorConfig;
      try {
        resolved = driver.resolveConfig(connectionConfig.config);
      } catch (error) {
        throw new Error(`Configuration of connection "${connectionConfig.name}" is not valid`, { cause: error });
      }

      const connection = await db
        .insertInto("connectorsConnections")
        .values({
          name: connectionConfig.name,
          description: connectionConfig.description,
          documentation: connectionConfig.documentation ?? null,
          type: connectionConfig.type,
          config: encryptConnectionConfig(resolved),
        })
        .returning(["id", "name"])
        .executeTakeFirstOrThrow();

      await grantAccess(ConnectionResource, connection.id, connectionConfig.access);

      logger.info({ connectionId: connection.id, name: connection.name }, "Connection created");
    }
  },
});
