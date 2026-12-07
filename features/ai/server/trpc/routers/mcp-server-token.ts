import { TRPCError } from "@trpc/server";
import { z } from "zod/v4";

import { McpServerResource } from "#layers/ai/server/lib/resources";
import { AiPermissions } from "#layers/ai/shared/rbac";
import { withResourceTransaction, withUserTransaction } from "#layers/core/server/lib/database";
import {
  ListPageSizeSchema,
  PageCursorSchema,
  paginate,
  SearchTermsSchema,
} from "#layers/core/server/lib/database/pagination";
import { authorizedProcedure, createTRPCRouter } from "#layers/core/server/trpc/init";

export const mcpServerTokenRouter = createTRPCRouter({
  search: authorizedProcedure([AiPermissions.McpServerUseAll, AiPermissions.McpServerUseOwn])
    .input(
      z.object({
        search: SearchTermsSchema,
        searchBy: z.enum(["name", "description"]).default("name"),
        order: z.enum(["asc", "desc"]).default("asc"),
        orderBy: z.enum(["name", "description"]).default("name"),
        limit: ListPageSizeSchema,
        cursor: PageCursorSchema.nullish(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { cursor, limit, searchBy, search, orderBy, order } = input;

      return withResourceTransaction(ctx.user, McpServerResource.type, "use", async (trx) => {
        let query = trx
          .selectFrom("aiMcpServerTokens")
          .innerJoin("aiMcpServers", "aiMcpServers.id", "aiMcpServerTokens.mcpServerId")
          .select(["aiMcpServers.id", "aiMcpServers.name", "aiMcpServers.description"])
          .where("aiMcpServerTokens.userId", "=", ctx.user.id);

        if (search.length > 0) {
          query = query.where((eb) => eb.or(search.map((v) => eb(`aiMcpServers.${searchBy}`, "ilike", `%${v}%`))));
        }

        const { rows: mcpServerTokens, nextCursor } = await paginate(query, {
          table: "aiMcpServers",
          orderBy,
          order,
          limit,
          cursor,
        });

        ctx.logger.debug("MCP server token list retrieved");
        return { mcpServerTokens, nextCursor };
      });
    }),

  delete: authorizedProcedure([AiPermissions.McpServerUseAll, AiPermissions.McpServerUseOwn])
    .input(z.object({ mcpServerId: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      return withUserTransaction(ctx.user, async (trx) => {
        const deleted = await trx
          .deleteFrom("aiMcpServerTokens")
          .where("userId", "=", ctx.user.id)
          .where("mcpServerId", "=", input.mcpServerId)
          .returning("id")
          .executeTakeFirst();

        if (!deleted) {
          ctx.logger.warn({ mcpServerId: input.mcpServerId }, "MCP server token not found");
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "MCP server token not found",
          });
        }

        ctx.logger.info({ mcpServerId: input.mcpServerId }, "MCP server token deleted");
      });
    }),
});
