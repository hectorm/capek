// Authorization of the MCP servers that use OAuth on behalf of each user
//
// - Each user connects a server once and keeps an access token that its refresh token renews.
// - A token only goes to the URL of its protected resource and to the issuer that the server pins.
// - A refresh locks the token so that concurrent calls do not spend a rotated refresh token twice.
// - A 401 answer refreshes the token once and a 403 answer for missing scopes asks the user for them.
// - A refresh keeps the grant and a new authorization replaces it.

import type { H3Event } from "h3";
import type { Kysely } from "kysely";
import type { AuthorizationServer } from "oauth4webapi";
import { setResponseHeader } from "h3";
import { sql } from "kysely";
import { useRuntimeConfig } from "nitropack/runtime/config";

import type {
  OAuthAuthorizationRequest,
  OAuthAuthorizationServer,
  OAuthChallenge,
  OAuthClient,
  OAuthRegistration,
} from "#layers/ai/server/lib/mcp/oauth";
import type { MCPServerAuthType } from "#layers/ai/shared/mcp";
import type { McpServerToken } from "#layers/ai/shared/schema";
import type { AuthUser } from "#layers/core/server/lib/authn/strategies";
import type { HttpHeader } from "#layers/core/shared/http";
import type { Database } from "#layers/core/shared/schema";
import type { TestResult } from "#layers/core/shared/types";
import { MCPAuthorizationError } from "#layers/ai/server/lib/errors";
import { connect } from "#layers/ai/server/lib/mcp/client";
import { MCPRequestError } from "#layers/ai/server/lib/mcp/http";
import {
  clientAuthMethod,
  createAuthorizationRequest,
  createAuthorizationUrl,
  createClient,
  describeOAuthError,
  exchangeAuthorizationCode,
  findResource,
  getAuthorizationServer,
  isClientSecretExpired,
  isInvalidGrant,
  joinScopes,
  offlineScopes,
  refreshTokens,
  registerClient,
  requireOAuthEndpoint,
  requirePkce,
  splitScope,
} from "#layers/ai/server/lib/mcp/oauth";
import { McpServerResource } from "#layers/ai/server/lib/resources";
import {
  decryptMcpServerClientSecret,
  decryptMcpServerHeaders,
  decryptMcpServerRegistration,
  decryptMcpServerTokenSecrets,
  encryptMcpServerRegistration,
  encryptMcpServerTokenSecrets,
} from "#layers/ai/server/lib/secrets";
import { MCP_SERVER_CONNECTED_CHANNEL, OAuthCallbackUrlSchema } from "#layers/ai/shared/mcp";
import { useDb, withResourceTransaction, withUserTransaction } from "#layers/core/server/lib/database";
import { useLogger } from "#layers/core/server/lib/logger";
import { getSetting } from "#layers/core/server/lib/settings";

const logger = useLogger();

const AUTHORIZATION_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 10_000;
const EXPIRY_MARGIN_MS = 60_000;

export interface MCPOAuthServer {
  id: string;
  name: string;
  url: string;
  headers: HttpHeader[];
  oauthClientId: string;
  oauthClientSecret: string;
  oauthIssuer: string;
  oauthResourceIndicator: boolean;
  oauthRegistration: OAuthRegistration | null;
}

interface MCPAuthorizedServer {
  id: string;
  name: string;
  url: string;
  authType: MCPServerAuthType;
}

export interface MCPAuthorizationRequest extends OAuthAuthorizationRequest {
  mcpServerId: string;
  userId: string;
  serverUrl: string;
  issuer: string;
  clientId: string;
}

interface MCPAccessToken {
  id: string;
  accessToken: string;
}

export const authorizationCallbackUrl = (): string => {
  return new URL("/api/ai/mcp-servers/callback", useRuntimeConfig().rootUrl).href;
};

export const clientMetadataUrl = (): string => {
  return new URL("/api/ai/mcp-servers/client", useRuntimeConfig().rootUrl).href;
};

// Client ID metadata documents have to be published over HTTPS
const canUseClientMetadata = (as: AuthorizationServer): boolean => {
  return as.client_id_metadata_document_supported === true && new URL(clientMetadataUrl()).protocol === "https:";
};

const isStale = (
  token: { accessToken: string; refreshToken: string | null; expiresAt: Date | null },
  rejected?: string,
): boolean => {
  const margin = token.refreshToken ? EXPIRY_MARGIN_MS : 0;
  return (
    token.accessToken === rejected || (token.expiresAt !== null && token.expiresAt.getTime() <= Date.now() + margin)
  );
};

export const findOAuthServer = async (
  trx: Kysely<Database>,
  mcpServerId: string,
  lock = false,
): Promise<MCPOAuthServer | undefined> => {
  let query = trx
    .selectFrom("aiMcpServers")
    .select([
      "id",
      "name",
      "url",
      "headers",
      "oauthClientId",
      "oauthClientSecret",
      "oauthIssuer",
      "oauthResourceIndicator",
      "oauthRegistration",
    ])
    .where("id", "=", mcpServerId)
    .where("authType", "=", "oauth");
  if (lock) {
    query = query.forUpdate();
  }
  const server = await query.executeTakeFirst();

  return (
    server && {
      ...server,
      headers: decryptMcpServerHeaders(server.headers),
      oauthClientSecret: decryptMcpServerClientSecret(server.oauthClientSecret),
      oauthRegistration:
        server.oauthRegistration === null ? null : decryptMcpServerRegistration(server.oauthRegistration),
    }
  );
};

const findClient = (server: MCPOAuthServer, as: AuthorizationServer, clientId?: string): OAuthClient | null => {
  if (server.oauthIssuer && server.oauthIssuer !== as.issuer) {
    throw new Error("The issuer of the MCP server changed");
  }
  if (server.oauthClientId) {
    const method = server.oauthClientSecret ? clientAuthMethod(as) : "none";
    return createClient(server.oauthClientId, server.oauthClientSecret, method);
  }
  if (clientId === undefined ? canUseClientMetadata(as) : clientId === clientMetadataUrl()) {
    return createClient(clientMetadataUrl(), "");
  }

  const registration = server.oauthRegistration;
  if (registration?.issuer === as.issuer && !isClientSecretExpired(registration.clientSecretExpiresAt)) {
    return createClient(registration.clientId, registration.clientSecret, registration.tokenEndpointAuthMethod);
  }
  return null;
};

const getClient = async (
  server: MCPOAuthServer,
  as: AuthorizationServer,
  signal?: AbortSignal,
): Promise<OAuthClient> => {
  const found = findClient(server, as);
  if (found) {
    return found;
  }

  const clientName = await getSetting("branding.name");
  const db = await useDb();
  return db.transaction().execute(async (trx) => {
    // All workers share the registration under the lock on the server
    const current = await findOAuthServer(trx, server.id, true);
    if (current?.url !== server.url || current.oauthIssuer !== server.oauthIssuer) {
      throw new Error("The MCP server changed during client registration");
    }
    const client = findClient(current, as);
    if (client) {
      return client;
    }

    const registration = await registerClient(as, { clientName, redirectUri: authorizationCallbackUrl() }, signal);
    await trx
      .updateTable("aiMcpServers")
      .set({ oauthRegistration: encryptMcpServerRegistration(registration) })
      .where("id", "=", server.id)
      .execute();
    return createClient(registration.clientId, registration.clientSecret, registration.tokenEndpointAuthMethod);
  });
};

const probeChallenge = async (
  server: Pick<MCPOAuthServer, "name" | "url" | "headers">,
  signal?: AbortSignal,
): Promise<OAuthChallenge | null> => {
  try {
    const connection = await connect({
      name: server.name,
      url: server.url,
      headers: server.headers,
      stateful: false,
      timeoutMs: PROBE_TIMEOUT_MS,
      signal,
    });
    try {
      await connection.listTools({ signal });
      return null;
    } finally {
      await connection.close();
    }
  } catch (error) {
    if (error instanceof MCPRequestError && (error.status === 401 || error.status === 403)) {
      return error.challenge;
    }
    throw error;
  }
};

const discoverAuthorizationServer = async (
  server: Pick<MCPOAuthServer, "name" | "url" | "headers" | "oauthClientId" | "oauthIssuer">,
  signal?: AbortSignal,
): Promise<{ as: OAuthAuthorizationServer; resource: string; scopes: string[] }> => {
  OAuthCallbackUrlSchema.parse(authorizationCallbackUrl());

  const preRegistered = Boolean(server.oauthClientId);
  const challenge = await probeChallenge(server, signal);
  const metadata = await findResource(server.url, challenge, signal, preRegistered);

  if (!metadata) {
    throw new Error(`The MCP server "${server.name}" does not publish protected resource metadata`);
  }
  const issuer = server.oauthIssuer || metadata.issuers[0];
  if (!issuer) {
    throw new Error(`The MCP server "${server.name}" does not name its authorization server`);
  }
  if (server.oauthIssuer && !metadata.issuers.includes(issuer)) {
    // A tenant-specific registration can share the origin of the advertised authorization server
    const origin = new URL(issuer).origin;
    if (!preRegistered || !metadata.issuers.some((value) => new URL(value).origin === origin)) {
      throw new Error("The protected resource does not advertise the configured issuer");
    }
  }
  if (!server.oauthIssuer) {
    requireOAuthEndpoint(issuer, metadata.metadataUrl);
  }

  const as = await getAuthorizationServer(issuer, signal);
  requirePkce(as, preRegistered);

  return { as, resource: metadata.resource, scopes: metadata.scopes };
};

// The test finds the authorization server and a client for it without registering one
export const testAuthorization = async (
  server: Pick<MCPOAuthServer, "name" | "url" | "headers" | "oauthClientId" | "oauthIssuer">,
  signal?: AbortSignal,
): Promise<TestResult> => {
  try {
    const { as } = await discoverAuthorizationServer(server, signal);

    if (!server.oauthClientId && !canUseClientMetadata(as)) {
      if (!as.registration_endpoint) {
        throw new Error(`The authorization server "${as.issuer}" needs a client registered in advance`);
      }
      clientAuthMethod(as, true);
    }

    logger.debug({ serverName: server.name }, "MCP server authorization test succeeded");
    return { success: true };
  } catch (error) {
    const message = describeOAuthError(error);

    logger.warn({ serverName: server.name, error: message }, "MCP server authorization test failed");
    return { success: false, error: message };
  }
};

export const startAuthorization = async (
  user: AuthUser,
  server: MCPOAuthServer,
  options: {
    scope: string;
    grant?: Pick<McpServerToken, "serverUrl" | "issuer" | "clientId" | "resource" | "scope">;
  },
): Promise<{ url: URL; authorization: MCPAuthorizationRequest }> => {
  const signal = AbortSignal.timeout(AUTHORIZATION_TIMEOUT_MS);
  const { as, resource, scopes } = await discoverAuthorizationServer(server, signal);
  const client = await getClient(server, as, signal);

  const indicator = server.oauthResourceIndicator ? resource : "";
  const { grant } = options;
  const grantedScope =
    grant?.serverUrl === server.url &&
    grant.issuer === as.issuer &&
    grant.clientId === client.client.client_id &&
    grant.resource === indicator
      ? grant.scope
      : "";
  const scope = joinScopes(splitScope(grantedScope), scopes, splitScope(options.scope), offlineScopes(as));
  const request = createAuthorizationRequest({
    redirectUri: authorizationCallbackUrl(),
    resource: indicator,
    scope,
  });
  const url = await createAuthorizationUrl(as, client, request);

  return {
    url,
    authorization: {
      ...request,
      mcpServerId: server.id,
      serverUrl: server.url,
      userId: user.id,
      issuer: as.issuer,
      clientId: client.client.client_id,
    },
  };
};

export const completeAuthorization = async (
  user: AuthUser,
  authorization: MCPAuthorizationRequest,
  callbackUrl: URL,
): Promise<void> => {
  if (authorization.userId !== user.id) {
    throw new Error("The authorization belongs to another user");
  }

  const server = await withResourceTransaction(user, McpServerResource.type, "use", (trx) => {
    return findOAuthServer(trx, authorization.mcpServerId);
  });
  if (!server) {
    throw new Error("MCP server not found");
  }

  if (server.url !== authorization.serverUrl) {
    throw new Error("The URL of the MCP server changed during authorization");
  }

  const signal = AbortSignal.timeout(AUTHORIZATION_TIMEOUT_MS);
  const as = await getAuthorizationServer(authorization.issuer, signal);
  const client = findClient(server, as, authorization.clientId);
  if (client?.client.client_id !== authorization.clientId) {
    throw new Error("The client of the MCP server changed during the authorization");
  }

  const tokens = await exchangeAuthorizationCode(as, client, callbackUrl, authorization, signal);

  await withResourceTransaction(user, McpServerResource.type, "use", async (trx) => {
    // Serialize callbacks even when this user has no grant yet
    await sql`SELECT pg_advisory_xact_lock(hashtext(${user.id}), hashtext(${server.id}))`.execute(trx);
    await trx
      .deleteFrom("aiMcpServerTokens")
      .where("mcpServerId", "=", server.id)
      .where("userId", "=", user.id)
      .execute();
    await trx
      .insertInto("aiMcpServerTokens")
      .values({
        mcpServerId: server.id,
        userId: user.id,
        serverUrl: server.url,
        issuer: as.issuer,
        clientId: authorization.clientId,
        resource: authorization.resource,
        // The scopes of a token response are not always valid in a request
        scope: authorization.scope,
        ...encryptMcpServerTokenSecrets(tokens),
        expiresAt: tokens.expiresAt,
      })
      .execute();
  });
};

const refreshGrant = async (
  trx: Kysely<Database>,
  server: MCPOAuthServer,
  token: McpServerToken,
  rejected?: string,
): Promise<string | null> => {
  if (token.serverUrl !== server.url || (server.oauthIssuer && server.oauthIssuer !== token.issuer)) {
    return null;
  }

  const registration = server.oauthRegistration;
  const clientId =
    server.oauthClientId ||
    (registration?.issuer === token.issuer && registration.clientId === token.clientId
      ? registration.clientId
      : clientMetadataUrl());
  if (clientId !== token.clientId) {
    return null;
  }

  const secrets = decryptMcpServerTokenSecrets(token);
  if (!isStale({ ...secrets, expiresAt: token.expiresAt }, rejected)) {
    return secrets.accessToken;
  }
  if (!secrets.refreshToken) {
    return null;
  }

  // A stopped answer still saves the refresh token that the issuer rotated
  const signal = AbortSignal.timeout(AUTHORIZATION_TIMEOUT_MS);
  const as = await getAuthorizationServer(token.issuer, signal);
  const client = findClient(server, as, clientId);
  if (!client) {
    return null;
  }

  try {
    const refreshed = await refreshTokens(as, client, secrets.refreshToken, token.resource, signal);
    await trx
      .updateTable("aiMcpServerTokens")
      .set({
        ...encryptMcpServerTokenSecrets(refreshed),
        expiresAt: refreshed.expiresAt,
        updatedAt: new Date(),
      })
      .where("id", "=", token.id)
      .execute();
    return refreshed.accessToken;
  } catch (error) {
    if (isInvalidGrant(error)) {
      logger.warn(
        { mcpServerId: server.id, userId: token.userId, error: describeOAuthError(error) },
        "MCP server token refresh failed",
      );
      return null;
    }
    throw error;
  }
};

export const getAccessToken = async (
  user: AuthUser,
  server: Pick<MCPOAuthServer, "id" | "name" | "url">,
  rejected?: string,
): Promise<MCPAccessToken> => {
  const grant = await withResourceTransaction(user, McpServerResource.type, "use", async (trx) => {
    const current = await findOAuthServer(trx, server.id);
    if (current?.url !== server.url) {
      throw new Error("The MCP server changed during the request");
    }

    // Only one call can spend a rotating refresh token
    const token = await trx
      .selectFrom("aiMcpServerTokens")
      .selectAll()
      .where("userId", "=", user.id)
      .where("mcpServerId", "=", server.id)
      .forUpdate()
      .executeTakeFirst();
    if (!token) {
      throw new MCPAuthorizationError(server);
    }

    const accessToken = await refreshGrant(trx, current, token, rejected);
    if (accessToken === null) {
      await trx.deleteFrom("aiMcpServerTokens").where("id", "=", token.id).execute();
    }
    return { id: token.id, accessToken };
  });

  if (grant.accessToken === null) {
    throw new MCPAuthorizationError(server);
  }
  return { id: grant.id, accessToken: grant.accessToken };
};

const scopeError = (server: MCPAuthorizedServer, error: unknown): unknown => {
  if (error instanceof MCPRequestError && error.status === 403 && error.challenge?.error === "insufficient_scope") {
    return new MCPAuthorizationError(server, error.challenge.scope);
  }
  return error;
};

export const withAuthorization = async <T>(
  user: AuthUser,
  server: MCPAuthorizedServer,
  call: (accessToken: string | null, grantId: string | null) => Promise<T>,
): Promise<T> => {
  if (server.authType !== "oauth") {
    return call(null, null);
  }

  const grant = await getAccessToken(user, server);
  try {
    return await call(grant.accessToken, grant.id);
  } catch (error) {
    if (!(error instanceof MCPRequestError) || error.status !== 401) {
      throw scopeError(server, error);
    }
  }

  const refreshed = await getAccessToken(user, server, grant.accessToken);
  try {
    return await call(refreshed.accessToken, refreshed.id);
  } catch (error) {
    if (!(error instanceof MCPRequestError) || error.status !== 401) {
      throw scopeError(server, error);
    }
    await withUserTransaction(user, async (trx) => {
      const current = await trx
        .selectFrom("aiMcpServerTokens")
        .select(["accessToken", "refreshToken"])
        .where("id", "=", refreshed.id)
        .where("userId", "=", user.id)
        .forUpdate()
        .executeTakeFirst();
      if (current && decryptMcpServerTokenSecrets(current).accessToken === refreshed.accessToken) {
        await trx.deleteFrom("aiMcpServerTokens").where("id", "=", refreshed.id).execute();
      }
    });

    logger.warn({ mcpServerId: server.id, userId: user.id }, "MCP server token rejected");
    throw new MCPAuthorizationError(server);
  }
};

// WebKit refuses a secure cookie from a loopback address without HTTPS
export const canUseSecureCookie = (): boolean => {
  return new URL(authorizationCallbackUrl()).protocol === "https:";
};

// Each authorization keeps its request in a cookie of its own until the callback
export const authorizationCookieName = (state: string): string => {
  return `${canUseSecureCookie() ? "__Host-" : ""}ai_mcp_authorization_${state}`;
};

const escapeHtml = (text: string): string => {
  const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return text.replace(/[&<>"']/g, (char) => entities[char] ?? char);
};

export const renderAuthorizationPage = (event: H3Event, message: string, connectedServerId?: string): string => {
  setResponseHeader(event, "Content-Type", "text/html; charset=utf-8");
  const script = connectedServerId
    ? `<script nonce="${event.context.nonce}">
          new BroadcastChannel("${MCP_SERVER_CONNECTED_CHANNEL}").postMessage("${connectedServerId}");
          window.close();
        </script>`
    : "";
  return `
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
      </head>
      <body>
        <p>${escapeHtml(message)}</p>
        ${script}
      </body>
    </html>
  `.trim();
};
