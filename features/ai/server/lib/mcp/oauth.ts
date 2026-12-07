// OAuth 2.1 client of the MCP authorization specification
//
// Discovery
// - The challenge of a 401 or 403 answer names the protected resource metadata and the scopes of the request.
// - Without that metadata URL, the well-known URLs of the path of the MCP server and of its root are tried.
// - A pre-registered client can use the origin named by metadata on the same origin as the MCP server.
// - Authorization server metadata comes from the RFC 8414 and OpenID Connect URLs in the order of the specification.
// - Discovery preserves HTTPS when following metadata to other endpoints.
//
// Clients
// - A client registered in advance comes first, then a client ID metadata document and then dynamic registration.
// - A pre-registered client sends S256 even when its issuer omits the PKCE methods.
//
// Tokens
// - The authorization response is checked for its state and its RFC 9207 issuer before the code is exchanged.

import type { AuthorizationServer, Client, ClientAuth } from "oauth4webapi";
import * as oauth from "oauth4webapi";
import { z } from "zod/v4";

import { describeError } from "#layers/ai/server/lib/errors";
import { isLoopbackHost, OAuthIssuerUrlSchema, OAuthUrlSchema } from "#layers/ai/shared/mcp";
import { fetchEndpoint, limitResponse, readErrorMessage } from "#layers/core/server/lib/http";
import { useLogger } from "#layers/core/server/lib/logger";

const logger = useLogger();

const RESPONSE_MAX_BYTES = 1024 * 1024;
const AUTHORIZATION_SERVER_CACHE_MS = 60 * 60 * 1000;
const AUTHORIZATION_SERVER_CACHE_MAX_ENTRIES = 100;

const PKCE_METHOD = "S256";
const OFFLINE_ACCESS_SCOPE = "offline_access";

const CHALLENGE_PART =
  /\s*,?\s*([!#$%&'*+.^_`|~\w-]+)(?:\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]*))|[ \t]+[A-Za-z0-9._~+/-]+=*(?=\s*(?:,|$)))?/gy;

const ResourceMetadataSchema = z.object({
  resource: z.string(),
  authorization_servers: z.array(OAuthIssuerUrlSchema),
  scopes_supported: z.array(z.string()).optional(),
});

const RegistrationSchema = z.object({
  client_id: z.string().min(1),
  client_secret: z.string().optional(),
  client_secret_expires_at: z.number().int().nonnegative().optional(),
  token_endpoint_auth_method: z.enum(["client_secret_basic", "client_secret_post", "none"]).optional(),
});

export interface OAuthAuthorizationServer extends AuthorizationServer {
  authorization_endpoint: string;
  token_endpoint: string;
}

export interface OAuthChallenge {
  error: string | null;
  scope: string | null;
  resourceMetadata: string | null;
}

export interface OAuthResource {
  metadataUrl: string;
  resource: string;
  issuers: string[];
  scopes: string[];
}

export interface OAuthRegistration {
  issuer: string;
  clientId: string;
  clientSecret: string;
  clientSecretExpiresAt?: number;
  tokenEndpointAuthMethod: string;
}

export interface OAuthClient {
  client: Client;
  clientAuth: ClientAuth;
}

export interface OAuthAuthorizationRequest {
  redirectUri: string;
  resource: string;
  scope: string;
  state: string;
  codeVerifier: string;
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
}

const authorizationServers = new Map<string, { as: OAuthAuthorizationServer; expiresAt: number }>();

export const isClientSecretExpired = (expiresAt: number | undefined): boolean => {
  return expiresAt !== undefined && expiresAt !== 0 && expiresAt * 1000 <= Date.now();
};

export const splitScope = (scope: string | null | undefined): string[] => {
  return scope?.split(/\s+/).filter(Boolean) ?? [];
};

export const joinScopes = (...scopes: string[][]): string => {
  return [...new Set(scopes.flat())].join(" ");
};

// Refresh tokens come with offline access on the servers that offer it
export const offlineScopes = (as: AuthorizationServer): string[] => {
  return as.scopes_supported?.includes(OFFLINE_ACCESS_SCOPE) ? [OFFLINE_ACCESS_SCOPE] : [];
};

export const parseChallenge = (header: string | null): OAuthChallenge | null => {
  if (!header) {
    return null;
  }

  // A part without a value starts a challenge and the parts with one are its parameters
  const challenges = new Map<string, Map<string, string>>();
  let params: Map<string, string> | undefined;
  for (const [, name = "", quoted, token] of header.matchAll(CHALLENGE_PART)) {
    if (quoted === undefined && token === undefined) {
      params = new Map();
      challenges.set(name.toLowerCase(), params);
    } else {
      params?.set(name.toLowerCase(), quoted?.replace(/\\(.)/g, "$1") ?? token ?? "");
    }
  }

  const bearer = challenges.get("bearer");
  if (!bearer) {
    return null;
  }
  return {
    error: bearer.get("error") ?? null,
    scope: bearer.get("scope") ?? null,
    resourceMetadata: bearer.get("resource_metadata") ?? null,
  };
};

// Some authorization servers repeat the error of a response in a challenge
const findOAuthError = (error: unknown): { code: string; description: string | undefined } | undefined => {
  if (error instanceof oauth.ResponseBodyError || error instanceof oauth.AuthorizationResponseError) {
    return { code: error.error, description: error.error_description };
  }
  if (error instanceof oauth.WWWAuthenticateChallengeError) {
    const parameters = error.cause.find((challenge) => challenge.parameters.error !== undefined)?.parameters;
    return parameters?.error === undefined
      ? undefined
      : { code: parameters.error, description: parameters.error_description };
  }
  return undefined;
};

export const describeOAuthError = (error: unknown): string => {
  const failure = findOAuthError(error);
  if (failure) {
    return failure.description ? `${failure.code}: ${failure.description}` : failure.code;
  }
  if (error instanceof oauth.WWWAuthenticateChallengeError) {
    return "The authorization server rejected the authentication of the client";
  }
  if (error instanceof oauth.OperationProcessingError) {
    return error.message;
  }
  if (error instanceof z.ZodError) {
    return error.issues.map((issue) => issue.message).join(", ");
  }
  return describeError(error);
};

export const isInvalidGrant = (error: unknown): boolean => {
  return findOAuthError(error)?.code === "invalid_grant";
};

export const requireOAuthEndpoint = (url: string, source: string): void => {
  OAuthUrlSchema.parse(url);
  if (new URL(source).protocol === "https:" && new URL(url).protocol !== "https:") {
    throw new Error("An HTTPS endpoint cannot advertise an HTTP OAuth endpoint");
  }
};

const resourceMetadataUrls = (url: string, challenge: OAuthChallenge | null): { url: string; resource: string }[] => {
  if (challenge?.resourceMetadata) {
    return [{ url: challenge.resourceMetadata, resource: url }];
  }

  const { origin, pathname, search } = new URL(url);
  const root = `${origin}/.well-known/oauth-protected-resource`;
  const path = pathname.replace(/\/$/, "");
  return [
    ...(path || search ? [{ url: `${root}${path}${search}`, resource: url }] : []),
    { url: root, resource: pathname === "/" && !search ? url : origin },
  ];
};

const authorizationServerMetadataUrls = (issuer: string): string[] => {
  const { origin, pathname } = new URL(issuer);
  const path = pathname.replace(/\/$/, "");
  if (!path) {
    return [`${origin}/.well-known/oauth-authorization-server`, `${origin}/.well-known/openid-configuration`];
  }
  return [
    `${origin}/.well-known/oauth-authorization-server${path}`,
    `${origin}/.well-known/openid-configuration${path}`,
    `${origin}${path}/.well-known/openid-configuration`,
  ];
};

// A client error lets the discovery try the next URL
const fetchMetadata = async (url: string, signal?: AbortSignal): Promise<Response | null> => {
  const response = await fetchEndpoint(url, { headers: { Accept: "application/json" }, signal });
  if (response.status >= 400 && response.status < 500) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) {
    throw new Error(`The metadata request to "${url}" failed: ${await readErrorMessage(response)}`);
  }
  return limitResponse(response, RESPONSE_MAX_BYTES, `The metadata of "${url}" is too large`);
};

// The HTTP client of the application only reaches the allowed hosts
const requestToken = async (
  as: OAuthAuthorizationServer,
  { client, clientAuth }: OAuthClient,
  params: URLSearchParams,
  signal?: AbortSignal,
): Promise<Response> => {
  const headers = new Headers({
    Accept: "application/json",
    "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
  });
  await clientAuth(as, client, params, headers);

  const response = await fetchEndpoint(as.token_endpoint, { method: "POST", headers, body: params.toString(), signal });
  return limitResponse(response, RESPONSE_MAX_BYTES, "The token response is too large");
};

const toTokens = (result: oauth.TokenEndpointResponse, refreshToken: string | null): OAuthTokens => {
  if (result.token_type !== "bearer") {
    throw new Error(
      `The authorization server issued a token of the type "${result.token_type}", which is not supported`,
    );
  }
  return {
    accessToken: result.access_token,
    refreshToken: result.refresh_token ?? refreshToken,
    expiresAt: result.expires_in === undefined ? null : new Date(Date.now() + result.expires_in * 1000),
  };
};

export const findResource = async (
  url: string,
  challenge: OAuthChallenge | null,
  signal?: AbortSignal,
  preRegistered = false,
): Promise<OAuthResource | null> => {
  OAuthUrlSchema.parse(url);
  for (const candidate of resourceMetadataUrls(url, challenge)) {
    requireOAuthEndpoint(candidate.url, url);
    const response = await fetchMetadata(candidate.url, signal);
    if (!response) {
      continue;
    }

    const metadata = ResourceMetadataSchema.safeParse(await response.json().catch(() => null));
    if (!metadata.success) {
      throw new Error("The MCP server sent protected resource metadata that is not valid");
    }
    const origin = new URL(url).origin;
    const acceptsOrigin =
      preRegistered && metadata.data.resource === origin && new URL(candidate.url).origin === origin;
    if (metadata.data.resource !== candidate.resource && !acceptsOrigin) {
      throw new Error(
        `The protected resource "${metadata.data.resource}" does not match the resource identifier "${candidate.resource}"`,
      );
    }

    const challenged = splitScope(challenge?.scope);
    return {
      metadataUrl: candidate.url,
      resource: metadata.data.resource,
      issuers: metadata.data.authorization_servers,
      scopes: challenged.length > 0 ? challenged : (metadata.data.scopes_supported ?? []),
    };
  }
  return null;
};

export const getAuthorizationServer = async (
  issuer: string,
  signal?: AbortSignal,
): Promise<OAuthAuthorizationServer> => {
  const cached = authorizationServers.get(issuer);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.as;
  }

  OAuthIssuerUrlSchema.parse(issuer);
  for (const url of authorizationServerMetadataUrls(issuer)) {
    const response = await fetchMetadata(url, signal);
    if (!response) {
      continue;
    }

    const metadata = await oauth.processDiscoveryResponse(new URL(issuer), response);
    if (metadata.issuer !== issuer) {
      throw new Error("The issuer in the authorization server metadata does not match the requested issuer");
    }
    if (!metadata.authorization_endpoint) {
      throw new Error(`The authorization server "${issuer}" has no authorization endpoint`);
    }
    if (!metadata.token_endpoint) {
      throw new Error(`The authorization server "${issuer}" has no token endpoint`);
    }
    requireOAuthEndpoint(metadata.authorization_endpoint, issuer);
    requireOAuthEndpoint(metadata.token_endpoint, issuer);
    if (metadata.registration_endpoint) {
      requireOAuthEndpoint(metadata.registration_endpoint, issuer);
    }
    const { authorization_endpoint, token_endpoint } = metadata;
    const as = { ...metadata, authorization_endpoint, token_endpoint };
    authorizationServers.set(issuer, { as, expiresAt: Date.now() + AUTHORIZATION_SERVER_CACHE_MS });
    if (authorizationServers.size > AUTHORIZATION_SERVER_CACHE_MAX_ENTRIES) {
      const oldest = authorizationServers.keys().next().value;
      if (oldest !== undefined) {
        authorizationServers.delete(oldest);
      }
    }

    logger.debug({ issuer }, "Authorization server discovered");
    return as;
  }
  throw new Error(`The authorization server "${issuer}" does not publish its metadata`);
};

export const requirePkce = (as: AuthorizationServer, preRegistered = false): void => {
  const methods = as.code_challenge_methods_supported;
  if (methods === undefined && preRegistered) {
    return;
  }
  if (!Array.isArray(methods) || !methods.includes(PKCE_METHOD)) {
    throw new Error(`The authorization server "${as.issuer}" does not support PKCE with ${PKCE_METHOD}`);
  }
};

export const createClient = (clientId: string, clientSecret: string, authMethod?: string): OAuthClient => {
  if (!clientSecret || authMethod === "none") {
    return { client: { client_id: clientId, token_endpoint_auth_method: "none" }, clientAuth: oauth.None() };
  }
  if (authMethod === "client_secret_post") {
    return {
      client: { client_id: clientId, token_endpoint_auth_method: authMethod },
      clientAuth: oauth.ClientSecretPost(clientSecret),
    };
  }
  return {
    client: { client_id: clientId, token_endpoint_auth_method: "client_secret_basic" },
    clientAuth: oauth.ClientSecretBasic(clientSecret),
  };
};

// Some authorization servers do not decode the credentials of a basic authentication header
export const clientAuthMethod = (as: AuthorizationServer, allowPublic = false): string => {
  const methods = as.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
  for (const method of ["client_secret_post", "client_secret_basic", ...(allowPublic ? ["none"] : [])]) {
    if (methods.includes(method)) {
      return method;
    }
  }
  throw new Error(`The authorization server "${as.issuer}" has no supported token endpoint authentication method`);
};

export const registerClient = async (
  as: AuthorizationServer,
  metadata: { clientName: string; redirectUri: string },
  signal?: AbortSignal,
): Promise<OAuthRegistration> => {
  if (!as.registration_endpoint) {
    throw new Error(`The authorization server "${as.issuer}" needs a client registered in advance`);
  }

  const response = await fetchEndpoint(as.registration_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_name: metadata.clientName,
      redirect_uris: [metadata.redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: clientAuthMethod(as, true),
      application_type: isLoopbackHost(new URL(metadata.redirectUri).hostname) ? "native" : "web",
    }),
    signal,
  });
  if (!response.ok) {
    throw new Error(
      `The authorization server rejected the registration of the client: ${await readErrorMessage(response)}`,
    );
  }

  const limited = limitResponse(response, RESPONSE_MAX_BYTES, "The client registration is too large");
  const registration = RegistrationSchema.safeParse(await limited.json().catch(() => null));
  if (!registration.success) {
    throw new Error("The authorization server sent a client registration that is not valid");
  }

  const { client_id, client_secret, client_secret_expires_at, token_endpoint_auth_method } = registration.data;
  if (isClientSecretExpired(client_secret_expires_at)) {
    throw new Error("The authorization server returned an expired client secret");
  }
  if (token_endpoint_auth_method && token_endpoint_auth_method !== "none" && !client_secret) {
    throw new Error("The authorization server registered a confidential client without a client secret");
  }

  logger.info({ issuer: as.issuer, clientId: client_id }, "OAuth client registered");
  return {
    issuer: as.issuer,
    clientId: client_id,
    clientSecret: client_secret ?? "",
    clientSecretExpiresAt: client_secret_expires_at,
    tokenEndpointAuthMethod: client_secret ? (token_endpoint_auth_method ?? "client_secret_basic") : "none",
  };
};

export const createAuthorizationRequest = (
  request: Omit<OAuthAuthorizationRequest, "state" | "codeVerifier">,
): OAuthAuthorizationRequest => {
  return { ...request, state: oauth.generateRandomState(), codeVerifier: oauth.generateRandomCodeVerifier() };
};

export const createAuthorizationUrl = async (
  as: OAuthAuthorizationServer,
  { client }: OAuthClient,
  request: OAuthAuthorizationRequest,
): Promise<URL> => {
  const url = new URL(as.authorization_endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", client.client_id);
  url.searchParams.set("redirect_uri", request.redirectUri);
  if (request.scope) {
    url.searchParams.set("scope", request.scope);
  }
  url.searchParams.set("state", request.state);
  url.searchParams.set("code_challenge", await oauth.calculatePKCECodeChallenge(request.codeVerifier));
  url.searchParams.set("code_challenge_method", PKCE_METHOD);
  if (request.resource) {
    url.searchParams.set("resource", request.resource);
  }

  return url;
};

export const exchangeAuthorizationCode = async (
  as: OAuthAuthorizationServer,
  oauthClient: OAuthClient,
  callbackUrl: URL,
  request: OAuthAuthorizationRequest,
  signal?: AbortSignal,
): Promise<OAuthTokens> => {
  if (callbackUrl.searchParams.get("iss") === "") {
    throw new Error("The issuer in the authorization response is empty");
  }
  const callback = oauth.validateAuthResponse(as, oauthClient.client, callbackUrl, request.state);
  const code = callback.get("code");
  if (!code) {
    throw new Error("The authorization server sent no authorization code");
  }

  const params = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: request.redirectUri,
    code_verifier: request.codeVerifier,
  });
  if (request.resource) {
    params.set("resource", request.resource);
  }

  const response = await requestToken(as, oauthClient, params, signal);
  const result = await oauth.processAuthorizationCodeResponse(as, oauthClient.client, response);

  return toTokens(result, null);
};

export const refreshTokens = async (
  as: OAuthAuthorizationServer,
  oauthClient: OAuthClient,
  refreshToken: string,
  resource: string,
  signal?: AbortSignal,
): Promise<OAuthTokens> => {
  const params = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  if (resource) {
    params.set("resource", resource);
  }

  const response = await requestToken(as, oauthClient, params, signal);
  const result = await oauth.processRefreshTokenResponse(as, oauthClient.client, response);

  return toTokens(result, refreshToken);
};
