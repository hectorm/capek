import type { Kysely } from "kysely";
import { z } from "zod/v4";

import type { MCPToolList } from "#layers/ai/server/lib/mcp/connection";
import type { MCPServerAuthType, MCPTool } from "#layers/ai/shared/mcp";
import type { AuthUser } from "#layers/core/server/lib/authn/strategies";
import type { HttpHeader } from "#layers/core/shared/http";
import type { Database } from "#layers/core/shared/schema";
import { withAuthorization } from "#layers/ai/server/lib/mcp/authorization";
import { connect } from "#layers/ai/server/lib/mcp/client";
import { McpServerResource } from "#layers/ai/server/lib/resources";
import { decryptMcpServerHeaders } from "#layers/ai/server/lib/secrets";
import { MCPToolSchema } from "#layers/ai/shared/mcp";
import { withResourceTransaction } from "#layers/core/server/lib/database";
import { useLogger } from "#layers/core/server/lib/logger";

const logger = useLogger();

const DISCOVERY_TIMEOUT_MS = 10_000;
const DISCOVERY_RETRY_MS = 60_000;

const TOOLS_TTL_MIN_MS = 60_000;
const TOOLS_TTL_MAX_MS = 24 * 60 * 60_000;

const unavailable = new Map<string, { config: string; since: number }>();

export interface MCPServerInfo {
  id: string;
  name: string;
  url: string;
  headers: HttpHeader[];
  authType: MCPServerAuthType;
  stateful: boolean;
  toolCallTimeoutSec: number | null;
  cachedTools: MCPTool[];
  cachedToolsExpiresAt: Date | null;
}

export const hasFreshTools = (server: Pick<MCPServerInfo, "cachedTools" | "cachedToolsExpiresAt">): boolean => {
  return server.cachedTools.length > 0 && (server.cachedToolsExpiresAt?.getTime() ?? 0) > Date.now();
};

export const ensureToolsDiscovered = async (
  db: Kysely<Database>,
  mcpServerId: string,
  user: AuthUser,
  signal?: AbortSignal,
): Promise<MCPTool[]> => {
  const server = await withResourceTransaction(user, McpServerResource.type, "use", (trx) => {
    return trx
      .selectFrom("aiMcpServers")
      .select(["id", "name", "url", "headers", "authType", "cachedTools", "cachedToolsExpiresAt"])
      .where("id", "=", mcpServerId)
      .executeTakeFirst();
  });

  if (!server) {
    throw new Error(`MCP server not found: ${mcpServerId}`);
  }

  const headers = decryptMcpServerHeaders(server.headers);
  const listTools = async (accessToken: string | null): Promise<MCPToolList> => {
    const connection = await connect({
      name: server.name,
      url: server.url,
      headers,
      accessToken,
      stateful: false,
      timeoutMs: DISCOVERY_TIMEOUT_MS,
      signal,
    });
    try {
      return await connection.listTools({ signal });
    } finally {
      await connection.close();
    }
  };

  // OAuth tool descriptions belong to the grant used for discovery
  if (server.authType === "oauth") {
    const listed = await withAuthorization(user, server, listTools);
    return listed.tools;
  }

  const parsed = z.array(MCPToolSchema).safeParse(server.cachedTools);
  const cached = parsed.success ? parsed.data : [];
  if (hasFreshTools({ cachedTools: cached, cachedToolsExpiresAt: server.cachedToolsExpiresAt })) {
    logger.debug({ mcpServerId, serverName: server.name, toolCount: cached.length }, "Using cached MCP tools");
    return cached;
  }

  const config = JSON.stringify([server.url, headers]);
  const last = unavailable.get(mcpServerId);
  if (last?.config === config && Date.now() - last.since < DISCOVERY_RETRY_MS) {
    return cached;
  }

  logger.info({ mcpServerId, serverName: server.name, url: server.url }, "Discovering tools from MCP server");

  let tools: MCPTool[] = [];
  try {
    const listed = await listTools(null);
    tools = listed.tools;

    const ttlMs = Math.min(Math.max(listed.ttlMs, TOOLS_TTL_MIN_MS), TOOLS_TTL_MAX_MS);
    await db
      .updateTable("aiMcpServers")
      .set({ cachedTools: JSON.stringify(tools), cachedToolsExpiresAt: new Date(Date.now() + ttlMs) })
      .where("id", "=", mcpServerId)
      .where("authType", "=", "headers")
      .where("url", "=", server.url)
      .where("headers", "=", server.headers)
      .execute();

    logger.info({ mcpServerId, serverName: server.name, toolCount: tools.length }, "MCP tools discovered and cached");
    return tools;
  } catch (error) {
    signal?.throwIfAborted();
    if (cached.length > 0) {
      logger.warn({ mcpServerId, serverName: server.name, error }, "Using cached MCP tools after discovery failed");
      return cached;
    }
    throw new Error(
      `Failed to discover tools from MCP server: ${error instanceof Error ? error.message : "Unknown error"}`,
    );
  } finally {
    if (tools.length === 0 && !signal?.aborted) {
      unavailable.set(mcpServerId, { config, since: Date.now() });
    }
  }
};
