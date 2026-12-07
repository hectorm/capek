import {
  createError,
  defineEventHandler,
  deleteCookie,
  getCookie,
  getQuery,
  getRequestURL,
  setResponseStatus,
} from "h3";
import { z } from "zod/v4";

import type { MCPAuthorizationRequest } from "#layers/ai/server/lib/mcp/authorization";
import {
  authorizationCookieName,
  canUseSecureCookie,
  completeAuthorization,
  renderAuthorizationPage,
} from "#layers/ai/server/lib/mcp/authorization";
import { describeOAuthError } from "#layers/ai/server/lib/mcp/oauth";
import { decryptMcpServerAuthorization } from "#layers/ai/server/lib/secrets";
import { AiPermissions } from "#layers/ai/shared/rbac";
import { requirePermissions } from "#layers/core/server/lib/authz/permissions";

const QuerySchema = z.object({
  state: z.base64url().min(1).max(200),
});

export default defineEventHandler(async (event) => {
  const logger = event.context.logger;

  const user = requirePermissions(event.context.user, [AiPermissions.McpServerUseAll, AiPermissions.McpServerUseOwn]);

  const query = QuerySchema.safeParse(getQuery(event));
  if (!query.success) {
    logger.warn({ userId: user.id, error: query.error }, "Invalid MCP server authorization callback query");
    throw createError({
      statusCode: 400,
      message: "Invalid request query",
    });
  }

  const cookieName = authorizationCookieName(query.data.state);
  const stored = getCookie(event, cookieName);
  deleteCookie(event, cookieName, { path: "/", secure: canUseSecureCookie() });

  let authorization: MCPAuthorizationRequest | undefined;
  try {
    authorization = stored === undefined ? undefined : decryptMcpServerAuthorization(stored);
  } catch {
    // An authorization that cannot be read is treated as missing
  }
  if (!authorization) {
    logger.warn({ userId: user.id }, "MCP server authorization not found");

    setResponseStatus(event, 400);
    return renderAuthorizationPage(event, "The authorization expired or started in another browser");
  }

  try {
    await completeAuthorization(user, authorization, getRequestURL(event));
  } catch (error) {
    const reason = describeOAuthError(error);
    logger.warn(
      { mcpServerId: authorization.mcpServerId, userId: user.id, error: reason },
      "MCP server authorization failed",
    );

    setResponseStatus(event, 400);
    return renderAuthorizationPage(event, `Failed to authorize the MCP server: ${reason}`);
  }

  logger.info({ mcpServerId: authorization.mcpServerId, userId: user.id }, "MCP server connected");
  return renderAuthorizationPage(
    event,
    "The MCP server is connected and this window can be closed",
    authorization.mcpServerId,
  );
});
