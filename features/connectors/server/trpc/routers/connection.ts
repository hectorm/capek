import crypto from "node:crypto";

import type { RawBuilder } from "kysely";
import { TRPCError } from "@trpc/server";
import { sql } from "kysely";
import { z } from "zod/v4";

import type { ConnectorDriver } from "#layers/connectors/server/lib/drivers";
import type { ConnectorConfig } from "#layers/connectors/shared/connector";
import type { ResourceAction } from "#layers/core/server/lib/database/security";
import type { TestResult } from "#layers/core/shared/types";
import { selectConnections } from "#layers/connectors/server/lib/connections";
import { findConnectorDriver } from "#layers/connectors/server/lib/drivers";
import { ConnectionResource } from "#layers/connectors/server/lib/resources";
import { decryptConnectionConfig, encryptConnectionConfig } from "#layers/connectors/server/lib/secrets";
import { ConnectorConfigSchema } from "#layers/connectors/shared/connector";
import { ConnectorsPermissions } from "#layers/connectors/shared/rbac";
import { can } from "#layers/core/server/lib/authz/permissions";
import { grantResourceAccess, resourceAccessFilter } from "#layers/core/server/lib/authz/resources";
import { withResourceTransaction, withUserTransaction } from "#layers/core/server/lib/database";
import { isRLSViolation, isUniqueViolation } from "#layers/core/server/lib/database/errors";
import {
  ListPageSizeSchema,
  PageCursorSchema,
  paginate,
  SearchTermsSchema,
} from "#layers/core/server/lib/database/pagination";
import { resourceAccess } from "#layers/core/server/lib/database/security";
import {
  ResourceAccessSchema,
  sharedResourceAccessProcedures,
  syncSharedResourceAccess,
} from "#layers/core/server/trpc/access";
import { authorizedProcedure, createTRPCRouter } from "#layers/core/server/trpc/init";

const connectionAccess = (action: ResourceAction): RawBuilder<boolean> => {
  return sql.raw<boolean>(resourceAccess(ConnectionResource, action, `${ConnectionResource.table}.id`));
};

const connectionConfigShape = {
  type: z.string().min(1).max(100),
  config: ConnectorConfigSchema,
};

const requireConnectorDriver = async (type: string): Promise<ConnectorDriver> => {
  const driver = await findConnectorDriver(type);

  if (!driver) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Connector type "${type}" is not supported`,
    });
  }

  return driver;
};

// The whole configuration of an unknown type stays hidden
const redactConfig = async (connection: { type: string; config: string }): Promise<ConnectorConfig> => {
  const driver = await findConnectorDriver(connection.type);

  return driver?.redactConfig(decryptConnectionConfig(connection.config)) ?? {};
};

export const connectionRouter = createTRPCRouter({
  read: authorizedProcedure([ConnectorsPermissions.ConnectionReadAll, ConnectorsPermissions.ConnectionReadOwn])
    .input(z.object({ id: z.uuid() }))
    .query(async ({ ctx, input }) => {
      return withResourceTransaction(ctx.user, ConnectionResource.type, "read", async (trx) => {
        const connection = await trx
          .selectFrom("connectorsConnections")
          .select(["id", "name", "description", "documentation", "type", "config"])
          .where("id", "=", input.id)
          .executeTakeFirst();

        if (!connection) {
          ctx.logger.warn({ connectionId: input.id }, "Connection not found");
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Connection not found",
          });
        }

        ctx.logger.debug({ connectionId: input.id }, "Connection retrieved");
        return { ...connection, config: await redactConfig(connection) };
      });
    }),

  readMetadata: authorizedProcedure([ConnectorsPermissions.ConnectionReadAll, ConnectorsPermissions.ConnectionReadOwn])
    .input(z.object({ id: z.uuid() }))
    .query(async ({ ctx, input }) => {
      return withResourceTransaction(ctx.user, ConnectionResource.type, "read", async (trx) => {
        const connection = await trx
          .selectFrom("connectorsConnections")
          .select(["id", "name", "description", "documentation", "type"])
          .select([connectionAccess("update").as("canEdit"), connectionAccess("delete").as("canDelete")])
          .where("id", "=", input.id)
          .executeTakeFirst();

        if (!connection) {
          ctx.logger.warn({ connectionId: input.id }, "Connection not found");
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Connection not found",
          });
        }

        ctx.logger.debug({ connectionId: input.id }, "Connection metadata retrieved");
        return connection;
      });
    }),

  search: authorizedProcedure([ConnectorsPermissions.ConnectionListAll, ConnectorsPermissions.ConnectionListOwn])
    .input(
      z.object({
        search: SearchTermsSchema,
        searchBy: z.enum(["name", "description", "type"]).default("name"),
        order: z.enum(["asc", "desc"]).default("asc"),
        orderBy: z.enum(["name", "description", "type"]).default("name"),
        limit: ListPageSizeSchema,
        cursor: PageCursorSchema.nullish(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { cursor, limit, searchBy, search, orderBy, order } = input;

      return withResourceTransaction(ctx.user, ConnectionResource.type, "list", async (trx) => {
        let query = trx
          .selectFrom("connectorsConnections")
          .select(["id", "name", "description", "type"])
          .select(connectionAccess("read").as("canRead"));

        if (search.length > 0) {
          query = query.where((eb) => {
            return eb.or(search.map((v) => eb(`connectorsConnections.${searchBy}`, "ilike", `%${v}%`)));
          });
        }

        const { rows: connections, nextCursor } = await paginate(query, {
          table: "connectorsConnections",
          orderBy,
          order,
          limit,
          cursor,
        });

        ctx.logger.debug("Connection list retrieved");
        return { connections, nextCursor };
      });
    }),

  create: authorizedProcedure([ConnectorsPermissions.ConnectionCreate])
    .input(
      z.object({
        name: z.string().trim().min(1).max(100),
        description: z.string().max(1000).trim().default(""),
        documentation: z
          .string()
          .max(100000)
          .trim()
          .transform((v) => v || null)
          .nullish(),
        ...connectionConfigShape,
        access: ResourceAccessSchema.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const driver = await requireConnectorDriver(input.type);
      const config = driver.resolveConfig(input.config);

      return withUserTransaction(ctx.user, async (trx) => {
        try {
          const connectionId = crypto.randomUUID();

          await trx
            .insertInto("connectorsConnections")
            .values({
              id: connectionId,
              name: input.name,
              description: input.description,
              documentation: input.documentation ?? null,
              type: input.type,
              config: encryptConnectionConfig(config),
            })
            .execute();

          await grantResourceAccess(trx, ConnectionResource, connectionId, [
            { id: ctx.user.id, type: "user", role: "editor" },
            { id: ctx.user.id, type: "user", role: "user" },
          ]);

          const connection = await trx
            .selectFrom("connectorsConnections")
            .select(["id", "name", "description", "documentation", "type", "config"])
            .where("id", "=", connectionId)
            .executeTakeFirstOrThrow();

          await syncSharedResourceAccess(trx, ConnectionResource, connectionId, input.access, "connection");

          ctx.logger.info({ connectionId }, "Connection created");
          return { ...connection, config: await redactConfig(connection) };
        } catch (error) {
          if (isUniqueViolation(error)) {
            ctx.logger.warn({ name: input.name }, "Connection name already exists");
            throw new TRPCError({
              code: "CONFLICT",
              message: "A connection with this name already exists",
            });
          }
          throw error;
        }
      });
    }),

  update: authorizedProcedure([ConnectorsPermissions.ConnectionUpdateAll, ConnectorsPermissions.ConnectionUpdateOwn])
    .input(
      z.object({
        id: z.uuid(),
        name: z.string().trim().min(1).max(100).optional(),
        description: z.string().max(1000).trim().optional(),
        documentation: z
          .string()
          .max(100000)
          .trim()
          .transform((v) => v || null)
          .nullish(),
        ...connectionConfigShape,
        access: ResourceAccessSchema.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, access, ...updateData } = input;

      const driver = await requireConnectorDriver(updateData.type);

      return withUserTransaction(ctx.user, async (trx) => {
        try {
          const existing = await trx
            .selectFrom("connectorsConnections")
            .select(["type", "config"])
            .where("id", "=", id)
            .forUpdate()
            .executeTakeFirst();

          if (!existing) {
            ctx.logger.warn({ connectionId: id }, "Connection not found");
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "Connection not found or you don't have permission to update it",
            });
          }

          const stored = existing.type === updateData.type ? decryptConnectionConfig(existing.config) : undefined;
          const config = encryptConnectionConfig(driver.resolveConfig(updateData.config, stored));

          const connection = await trx
            .updateTable("connectorsConnections")
            .set({ ...updateData, config, updatedAt: new Date() })
            .where("id", "=", id)
            .returning(["id", "name", "description", "documentation", "type", "config"])
            .executeTakeFirstOrThrow();

          await syncSharedResourceAccess(trx, ConnectionResource, id, access, "connection");

          ctx.logger.info({ connectionId: id }, "Connection updated");
          return { ...connection, config: await redactConfig(connection) };
        } catch (error) {
          if (isRLSViolation(error)) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: "You don't have permission to update this connection",
            });
          }
          if (isUniqueViolation(error)) {
            ctx.logger.warn({ connectionId: id, name: input.name }, "Connection name already exists");
            throw new TRPCError({
              code: "CONFLICT",
              message: "A connection with this name already exists",
            });
          }
          throw error;
        }
      });
    }),

  delete: authorizedProcedure([ConnectorsPermissions.ConnectionDeleteAll, ConnectorsPermissions.ConnectionDeleteOwn])
    .input(z.object({ id: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      return withUserTransaction(ctx.user, async (trx) => {
        try {
          const deleted = await trx
            .deleteFrom("connectorsConnections")
            .where("id", "=", input.id)
            .returning("id")
            .executeTakeFirst();

          if (!deleted) {
            ctx.logger.warn({ connectionId: input.id }, "Connection not found");
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "Connection not found or you don't have permission to delete it",
            });
          }

          ctx.logger.info({ connectionId: input.id }, "Connection deleted");
        } catch (error) {
          if (isRLSViolation(error)) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: "You don't have permission to delete this connection",
            });
          }
          throw error;
        }
      });
    }),

  ...sharedResourceAccessProcedures({
    resource: ConnectionResource,
    idKey: "connectionId",
    label: "connection",
    readPermissions: [ConnectorsPermissions.ConnectionReadAll, ConnectorsPermissions.ConnectionReadOwn],
  }),

  listUsable: authorizedProcedure([ConnectorsPermissions.ConnectionUseAll, ConnectorsPermissions.ConnectionUseOwn])
    .input(z.object({ type: connectionConfigShape.type }))
    .query(async ({ ctx, input }) => {
      await requireConnectorDriver(input.type);

      return withResourceTransaction(ctx.user, ConnectionResource.type, "use", async (trx) => {
        const connections = await selectConnections(trx, input.type)
          .where(resourceAccessFilter(ctx.user, ConnectionResource, "use", `${ConnectionResource.table}.id`))
          .orderBy("name")
          .execute();

        ctx.logger.debug({ type: input.type }, "Usable connection list retrieved");
        return connections;
      });
    }),

  testConnection: authorizedProcedure([
    ConnectorsPermissions.ConnectionCreate,
    ConnectorsPermissions.ConnectionUpdateAll,
    ConnectorsPermissions.ConnectionUpdateOwn,
  ])
    .input(z.object({ id: z.uuid().optional(), ...connectionConfigShape }))
    .mutation(async ({ ctx, input, signal }): Promise<TestResult> => {
      const { id, type } = input;

      const driver = await requireConnectorDriver(type);

      let stored: ConnectorConfig | undefined;
      if (id) {
        // FOR UPDATE applies the update policy before reading stored secrets
        const existing = await withUserTransaction(ctx.user, (trx) => {
          return trx
            .selectFrom("connectorsConnections")
            .select(["type", "config"])
            .where("id", "=", id)
            .forUpdate()
            .executeTakeFirst();
        });
        if (!existing) {
          ctx.logger.warn({ connectionId: id }, "Connection not found");
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Connection not found or you don't have permission to update it",
          });
        }
        stored = existing.type === type ? decryptConnectionConfig(existing.config) : undefined;
      } else if (!can(ctx.user, ConnectorsPermissions.ConnectionCreate)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Insufficient permissions",
        });
      }

      const config = driver.resolveConfig(input.config, stored);
      try {
        await driver.testConnection(config, signal);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        ctx.logger.warn({ connectionId: id, type, error: message }, "Connection test failed");
        return { success: false, error: message };
      }

      ctx.logger.debug({ connectionId: id, type }, "Connection test succeeded");
      return { success: true };
    }),
});
