import {
  createError,
  defineEventHandler,
  getQuery,
  getRouterParam,
  sendRedirect,
  setCookie,
  setResponseStatus,
} from "h3";
import { z } from "zod/v4";

import {
  authorizationCookieName,
  canUseSecureCookie,
  findOAuthServer,
  renderAuthorizationPage,
  startAuthorization,
} from "#layers/ai/server/lib/mcp/authorization";
import { describeOAuthError } from "#layers/ai/server/lib/mcp/oauth";
import { McpServerResource } from "#layers/ai/server/lib/resources";
import { encryptMcpServerAuthorization } from "#layers/ai/server/lib/secrets";
import { AiPermissions } from "#layers/ai/shared/rbac";
import { requirePermissions } from "#layers/core/server/lib/authz/permissions";
import { withResourceTransaction } from "#layers/core/server/lib/database";

const AUTHORIZATION_MAX_AGE_SEC = 10 * 60;

const QuerySchema = z.object({
  id: z.uuid(),
  scope: z.string().max(1000).default(""),
});

export default defineEventHandler(async (event) => {
  const logger = event.context.logger;

  const user = requirePermissions(event.context.user, [AiPermissions.McpServerUseAll, AiPermissions.McpServerUseOwn]);

  const query = QuerySchema.safeParse({ ...getQuery<Record<string, unknown>>(event), id: getRouterParam(event, "id") });
  if (!query.success) {
    logger.warn({ userId: user.id, error: query.error }, "Invalid MCP server authorization query");
    throw createError({
      statusCode: 400,
      message: "Invalid request query",
    });
  }
  const { id, scope } = query.data;

  const found = await withResourceTransaction(user, McpServerResource.type, "use", async (trx) => {
    const server = await findOAuthServer(trx, id);
    if (!server) {
      return null;
    }

    const grant = await trx
      .selectFrom("aiMcpServerTokens")
      .select(["serverUrl", "issuer", "clientId", "resource", "scope"])
      .where("userId", "=", user.id)
      .where("mcpServerId", "=", id)
      .executeTakeFirst();
    return { server, grant };
  });
  if (!found) {
    logger.warn({ mcpServerId: id, userId: user.id }, "MCP server not found");
    throw createError({
      statusCode: 404,
      message: "MCP server not found",
    });
  }

  let started;
  try {
    started = await startAuthorization(user, found.server, { scope, grant: found.grant });
  } catch (error) {
    const reason = describeOAuthError(error);
    logger.warn({ mcpServerId: id, userId: user.id, error: reason }, "MCP server authorization failed to start");

    setResponseStatus(event, 502);
    return renderAuthorizationPage(event, `Failed to start the authorization of the MCP server: ${reason}`);
  }

  setCookie(
    event,
    authorizationCookieName(started.authorization.state),
    encryptMcpServerAuthorization(started.authorization),
    { path: "/", httpOnly: true, sameSite: "lax", secure: canUseSecureCookie(), maxAge: AUTHORIZATION_MAX_AGE_SEC },
  );

  logger.info({ mcpServerId: id, userId: user.id }, "MCP server authorization started");
  return sendRedirect(event, started.url.href);
});
