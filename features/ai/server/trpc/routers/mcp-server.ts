import crypto from "node:crypto";

import { TRPCError } from "@trpc/server";
import { z } from "zod/v4";

import type { Endpoint } from "#layers/core/server/lib/http";
import type { HttpRedactedHeader } from "#layers/core/shared/http";
import { authorizationCallbackUrl, testAuthorization } from "#layers/ai/server/lib/mcp/authorization";
import { testConnection } from "#layers/ai/server/lib/mcp/client";
import { McpServerResource } from "#layers/ai/server/lib/resources";
import {
  decryptMcpServerClientSecret,
  decryptMcpServerHeaders,
  encryptMcpServerClientSecret,
  encryptMcpServerHeaders,
} from "#layers/ai/server/lib/secrets";
import {
  hasOAuthClientIssuer,
  MCP_CLIENT_ISSUER_MESSAGE,
  MCPServerAuthTypeSchema,
  MCPServerOAuthIssuerSchema,
  MCPServerParametersSchema,
} from "#layers/ai/shared/mcp";
import { AiPermissions } from "#layers/ai/shared/rbac";
import { can } from "#layers/core/server/lib/authz/permissions";
import { grantResourceAccess } from "#layers/core/server/lib/authz/resources";
import { withResourceTransaction, withUserTransaction } from "#layers/core/server/lib/database";
import { isRLSViolation, isUniqueViolation } from "#layers/core/server/lib/database/errors";
import {
  ListPageSizeSchema,
  PageCursorSchema,
  paginate,
  SearchTermsSchema,
} from "#layers/core/server/lib/database/pagination";
import { unredactEndpoint } from "#layers/core/server/lib/http";
import {
  ResourceAccessSchema,
  sharedResourceAccessProcedures,
  syncSharedResourceAccess,
} from "#layers/core/server/trpc/access";
import { authorizedProcedure, createTRPCRouter } from "#layers/core/server/trpc/init";
import { HTTP_REDACTED_VALUE, HttpHeadersSchema, HttpUrlSchema } from "#layers/core/shared/http";

const CONNECTION_TEST_TIMEOUT_MS = 10_000;

type WithRedactedSecrets<T> = Omit<T, "headers" | "oauthClientSecret"> & {
  headers: HttpRedactedHeader[];
  oauthClientSecret: HttpRedactedHeader["value"] | "";
};

const redactSecrets = <T extends { headers: string; oauthClientSecret: string }>(
  mcpServer: T,
): WithRedactedSecrets<T> => {
  return {
    ...mcpServer,
    headers: decryptMcpServerHeaders(mcpServer.headers).map((header) => ({
      name: header.name,
      value: HTTP_REDACTED_VALUE,
    })),
    oauthClientSecret: decryptMcpServerClientSecret(mcpServer.oauthClientSecret) ? HTTP_REDACTED_VALUE : "",
  };
};

const storedEndpoint = (stored: { url: string; headers: string }): Endpoint => {
  return { url: stored.url, headers: decryptMcpServerHeaders(stored.headers) };
};

export const mcpServerRouter = createTRPCRouter({
  read: authorizedProcedure([AiPermissions.McpServerReadAll, AiPermissions.McpServerReadOwn])
    .input(z.object({ id: z.uuid() }))
    .query(async ({ ctx, input }) => {
      return withResourceTransaction(ctx.user, McpServerResource.type, "read", async (trx) => {
        const mcpServer = await trx
          .selectFrom("aiMcpServers")
          .select([
            "id",
            "name",
            "description",
            "url",
            "headers",
            "authType",
            "oauthClientId",
            "oauthClientSecret",
            "oauthIssuer",
            "oauthResourceIndicator",
            "stateful",
            "toolCallTimeoutSec",
          ])
          .where("id", "=", input.id)
          .executeTakeFirst();

        if (!mcpServer) {
          ctx.logger.warn({ mcpServerId: input.id }, "MCP server not found");
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "MCP server not found",
          });
        }

        ctx.logger.debug({ mcpServerId: input.id }, "MCP server retrieved");
        return redactSecrets(mcpServer);
      });
    }),

  search: authorizedProcedure([AiPermissions.McpServerListAll, AiPermissions.McpServerListOwn])
    .input(
      z.object({
        search: SearchTermsSchema,
        searchBy: z.enum(["name", "description", "url"]).default("name"),
        order: z.enum(["asc", "desc"]).default("asc"),
        orderBy: z.enum(["name", "description", "url"]).default("name"),
        limit: ListPageSizeSchema,
        cursor: PageCursorSchema.nullish(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { cursor, limit, searchBy, search, orderBy, order } = input;

      return withResourceTransaction(ctx.user, McpServerResource.type, "list", async (trx) => {
        let query = trx.selectFrom("aiMcpServers").select(["id", "name", "description", "url"]);

        if (search.length > 0) {
          query = query.where((eb) => eb.or(search.map((v) => eb(`aiMcpServers.${searchBy}`, "ilike", `%${v}%`))));
        }

        const { rows: mcpServers, nextCursor } = await paginate(query, {
          table: "aiMcpServers",
          orderBy,
          order,
          limit,
          cursor,
        });

        ctx.logger.debug("MCP server list retrieved");
        return { mcpServers, nextCursor };
      });
    }),

  create: authorizedProcedure([AiPermissions.McpServerCreate])
    .input(
      z
        .object({
          name: z.string().trim().min(1).max(100),
          description: z.string().max(1000).trim().default(""),
          url: HttpUrlSchema,
          headers: HttpHeadersSchema.optional(),
          authType: MCPServerAuthTypeSchema.default("headers"),
          oauthClientId: z.string().max(1000).trim().default(""),
          oauthClientSecret: z.string().max(1000).trim().default(""),
          oauthIssuer: MCPServerOAuthIssuerSchema.default(""),
          oauthResourceIndicator: z.boolean().default(true),
          stateful: z.boolean().default(false),
          access: ResourceAccessSchema.optional(),
        })
        .extend(MCPServerParametersSchema.shape)
        .refine(hasOAuthClientIssuer, { message: MCP_CLIENT_ISSUER_MESSAGE, path: ["oauthIssuer"] }),
    )
    .mutation(async ({ ctx, input }) => {
      return withUserTransaction(ctx.user, async (trx) => {
        try {
          const mcpServerId = crypto.randomUUID();

          await trx
            .insertInto("aiMcpServers")
            .values({
              id: mcpServerId,
              name: input.name,
              description: input.description,
              url: input.url,
              headers: encryptMcpServerHeaders(input.headers ?? []),
              authType: input.authType,
              oauthClientId: input.oauthClientId,
              oauthClientSecret: encryptMcpServerClientSecret(input.oauthClientSecret),
              oauthIssuer: input.oauthIssuer,
              oauthResourceIndicator: input.oauthResourceIndicator,
              oauthRegistration: null,
              stateful: input.stateful,
              toolCallTimeoutSec: input.toolCallTimeoutSec ?? null,
              cachedTools: "[]",
            })
            .execute();

          await grantResourceAccess(trx, McpServerResource, mcpServerId, [
            { id: ctx.user.id, type: "user", role: "editor" },
            { id: ctx.user.id, type: "user", role: "user" },
          ]);

          const mcpServer = await trx
            .selectFrom("aiMcpServers")
            .select([
              "id",
              "name",
              "description",
              "url",
              "headers",
              "authType",
              "oauthClientId",
              "oauthClientSecret",
              "oauthIssuer",
              "oauthResourceIndicator",
              "stateful",
              "toolCallTimeoutSec",
            ])
            .where("id", "=", mcpServerId)
            .executeTakeFirstOrThrow();

          await syncSharedResourceAccess(trx, McpServerResource, mcpServerId, input.access, "MCP server");

          ctx.logger.info({ mcpServerId }, "MCP server created");
          return redactSecrets(mcpServer);
        } catch (error) {
          if (isUniqueViolation(error)) {
            ctx.logger.warn({ name: input.name }, "MCP server name already exists");
            throw new TRPCError({
              code: "CONFLICT",
              message: "An MCP server with this name already exists",
            });
          }
          throw error;
        }
      });
    }),

  update: authorizedProcedure([AiPermissions.McpServerUpdateAll, AiPermissions.McpServerUpdateOwn])
    .input(
      z
        .object({
          id: z.uuid(),
          name: z.string().trim().min(1).max(100).optional(),
          description: z.string().max(1000).trim().optional(),
          url: HttpUrlSchema.optional(),
          headers: HttpHeadersSchema.optional(),
          authType: MCPServerAuthTypeSchema.optional(),
          oauthClientId: z.string().max(1000).trim().optional(),
          oauthClientSecret: z.string().max(1000).trim().optional(),
          oauthIssuer: MCPServerOAuthIssuerSchema.optional(),
          oauthResourceIndicator: z.boolean().optional(),
          stateful: z.boolean().optional(),
          access: ResourceAccessSchema.optional(),
        })
        .extend(MCPServerParametersSchema.shape),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, access, url, headers, oauthClientSecret, ...updateData } = input;

      return withUserTransaction(ctx.user, async (trx) => {
        try {
          const existing = await trx
            .selectFrom("aiMcpServers")
            .select(["url", "headers", "oauthClientSecret", "oauthClientId", "oauthIssuer", "authType"])
            .where("id", "=", id)
            .forUpdate()
            .executeTakeFirst();
          if (!existing) {
            ctx.logger.warn({ mcpServerId: id }, "MCP server not found");
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "MCP server not found or you don't have permission to update it",
            });
          }

          const usesOAuth = (input.authType ?? existing.authType) === "oauth";
          const oauthClientId = usesOAuth ? (input.oauthClientId ?? existing.oauthClientId) : "";
          const oauthIssuer = usesOAuth ? (input.oauthIssuer ?? existing.oauthIssuer) : "";
          if (!hasOAuthClientIssuer({ oauthClientId, oauthIssuer })) {
            ctx.logger.warn({ mcpServerId: id }, "MCP server client issuer missing");
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: MCP_CLIENT_ISSUER_MESSAGE,
            });
          }

          const bindingChanged = existing.oauthIssuer !== oauthIssuer || existing.oauthClientId !== oauthClientId;
          // The client secret takes the place of the API key and stays with the URL like the headers
          const endpoint = unredactEndpoint(
            { url, apiKey: usesOAuth ? oauthClientSecret : "", headers },
            { ...storedEndpoint(existing), apiKey: decryptMcpServerClientSecret(existing.oauthClientSecret) },
          );

          if (
            bindingChanged &&
            endpoint.apiKey &&
            (oauthClientSecret === undefined || oauthClientSecret === HTTP_REDACTED_VALUE)
          ) {
            ctx.logger.warn({ mcpServerId: id }, "MCP server client secret required");
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "The client secret has to be entered again to change the issuer or client ID",
            });
          }

          // A different URL, headers or authorization can expose a different set of tools
          const changed = url !== undefined || headers !== undefined || updateData.authType !== undefined;
          const cachedTools = changed ? "[]" : undefined;

          const mcpServer = await trx
            .updateTable("aiMcpServers")
            .set({
              ...updateData,
              oauthIssuer,
              oauthClientId,
              oauthRegistration: bindingChanged || endpoint.url !== existing.url || !usesOAuth ? null : undefined,
              url: endpoint.url,
              headers: encryptMcpServerHeaders(endpoint.headers),
              oauthClientSecret: encryptMcpServerClientSecret(endpoint.apiKey),
              cachedTools,
              updatedAt: new Date(),
            })
            .where("id", "=", id)
            .returning([
              "id",
              "name",
              "description",
              "url",
              "headers",
              "authType",
              "oauthClientId",
              "oauthClientSecret",
              "oauthIssuer",
              "oauthResourceIndicator",
              "stateful",
              "toolCallTimeoutSec",
            ])
            .executeTakeFirstOrThrow();

          await syncSharedResourceAccess(trx, McpServerResource, id, access, "MCP server");

          ctx.logger.info({ mcpServerId: id }, "MCP server updated");
          return redactSecrets(mcpServer);
        } catch (error) {
          if (isRLSViolation(error)) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: "You don't have permission to update this MCP server",
            });
          }
          if (isUniqueViolation(error)) {
            ctx.logger.warn({ mcpServerId: id, name: input.name }, "MCP server name already exists");
            throw new TRPCError({
              code: "CONFLICT",
              message: "An MCP server with this name already exists",
            });
          }
          throw error;
        }
      });
    }),

  delete: authorizedProcedure([AiPermissions.McpServerDeleteAll, AiPermissions.McpServerDeleteOwn])
    .input(z.object({ id: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      return withUserTransaction(ctx.user, async (trx) => {
        try {
          const deleted = await trx
            .deleteFrom("aiMcpServers")
            .where("id", "=", input.id)
            .returning("id")
            .executeTakeFirst();

          if (!deleted) {
            ctx.logger.warn({ mcpServerId: input.id }, "MCP server not found");
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "MCP server not found or you don't have permission to delete it",
            });
          }

          ctx.logger.info({ mcpServerId: input.id }, "MCP server deleted");
        } catch (error) {
          if (isRLSViolation(error)) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: "You don't have permission to delete this MCP server",
            });
          }
          throw error;
        }
      });
    }),

  ...sharedResourceAccessProcedures({
    resource: McpServerResource,
    idKey: "mcpServerId",
    label: "MCP server",
    readPermissions: [AiPermissions.McpServerReadAll, AiPermissions.McpServerReadOwn],
  }),

  readRedirectUri: authorizedProcedure([
    AiPermissions.McpServerReadAll,
    AiPermissions.McpServerReadOwn,
    AiPermissions.McpServerCreate,
  ]).query(() => {
    return authorizationCallbackUrl();
  }),

  testConnection: authorizedProcedure([
    AiPermissions.McpServerCreate,
    AiPermissions.McpServerUpdateAll,
    AiPermissions.McpServerUpdateOwn,
  ])
    .input(
      z
        .object({
          id: z.uuid().optional(),
          url: HttpUrlSchema,
          headers: HttpHeadersSchema.optional(),
          authType: MCPServerAuthTypeSchema.default("headers"),
          oauthClientId: z.string().max(1000).trim().default(""),
          oauthIssuer: MCPServerOAuthIssuerSchema.default(""),
        })
        .refine(hasOAuthClientIssuer, { message: MCP_CLIENT_ISSUER_MESSAGE, path: ["oauthIssuer"] }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id } = input;

      let endpoint: Endpoint = { url: input.url, headers: input.headers ?? [] };
      if (id) {
        // FOR UPDATE applies the update policy before reading stored secrets
        const stored = await withUserTransaction(ctx.user, (trx) => {
          return trx
            .selectFrom("aiMcpServers")
            .select(["url", "headers"])
            .where("id", "=", id)
            .forUpdate()
            .executeTakeFirst();
        });
        if (!stored) {
          ctx.logger.warn({ mcpServerId: id }, "MCP server not found");
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "MCP server not found or you don't have permission to update it",
          });
        }
        endpoint = unredactEndpoint(endpoint, storedEndpoint(stored));
      } else if (!can(ctx.user, AiPermissions.McpServerCreate)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Insufficient permissions",
        });
      }

      if (input.authType === "oauth") {
        return testAuthorization(
          {
            name: endpoint.url,
            url: endpoint.url,
            headers: endpoint.headers,
            oauthClientId: input.oauthClientId,
            oauthIssuer: input.oauthIssuer,
          },
          AbortSignal.timeout(CONNECTION_TEST_TIMEOUT_MS),
        );
      }

      return testConnection({
        name: endpoint.url,
        url: endpoint.url,
        headers: endpoint.headers,
        stateful: false,
        timeoutMs: CONNECTION_TEST_TIMEOUT_MS,
      });
    }),
});
