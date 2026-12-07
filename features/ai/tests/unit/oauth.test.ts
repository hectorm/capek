import { createHash } from "node:crypto";
import { lookup } from "node:dns";
import http from "node:http";
import type { AddressInfo, LookupFunction } from "node:net";

import type { Kysely } from "kysely";
import type { AuthorizationServer } from "oauth4webapi";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { MCPAuthorizationRequest, MCPOAuthServer } from "#layers/ai/server/lib/mcp/authorization";
import type { AuthUser } from "#layers/core/server/lib/authn/strategies";
import type { PermissionName } from "#layers/core/shared/rbac";
import type { Database } from "#layers/core/shared/schema";
import { MCPAuthorizationError } from "#layers/ai/server/lib/errors";
import {
  completeAuthorization,
  findOAuthServer,
  getAccessToken,
  startAuthorization,
  testAuthorization,
  withAuthorization,
} from "#layers/ai/server/lib/mcp/authorization";
import { connect } from "#layers/ai/server/lib/mcp/client";
import { findResource, parseChallenge, requirePkce } from "#layers/ai/server/lib/mcp/oauth";
import { ensureToolsDiscovered } from "#layers/ai/server/lib/mcp/tools";
import { encryptMcpServerClientSecret, encryptMcpServerRegistration } from "#layers/ai/server/lib/secrets";
import { AiRolePermissions } from "#layers/ai/shared/rbac";
import { closeDb, createAiTestDb, insertMcpServer, insertUsers } from "#layers/ai/tests/unit/helpers/db";
import { CoreRolePermissions, Roles } from "#layers/core/shared/rbac";
import { authUser } from "#layers/core/tests/unit/helpers/db";
import { runtimeConfig } from "#layers/core/tests/unit/helpers/nitro-config";

vi.mock("node:dns", () => ({ lookup: vi.fn() }));

interface Grant {
  codeChallenge: string;
  redirectUri: string;
  resource: string | null;
  scope: string;
}

let db: Kysely<Database>;

let endpoint: http.Server;
let endpointUrl: string;
const requests: string[] = [];

const codes = new Map<string, Grant>();
const accessTokens = new Map<string, Grant>();
const refreshTokens = new Map<string, Grant>();
let issued = 0;
let requiredScope: string | null = null;

const alice = crypto.randomUUID();
const bob = crypto.randomUUID();

const member: PermissionName[] = [...CoreRolePermissions[Roles.Member], ...AiRolePermissions[Roles.Member]];
const aliceUser = authUser({ id: alice, permissions: member });
const bobUser = authUser({ id: bob, permissions: member });

const json = (outgoing: http.ServerResponse, status: number, body: unknown, headers = {}): void => {
  outgoing.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
};

const issue = (incoming: http.IncomingMessage, outgoing: http.ServerResponse, grant: Grant): void => {
  const accessToken = `access-${String(++issued)}`;
  const refreshToken = `refresh-${String(issued)}`;
  accessTokens.set(accessToken, grant);
  refreshTokens.set(refreshToken, grant);
  json(outgoing, 200, {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: 3600,
    refresh_token: refreshToken,
    // The tenant answers with the permissions behind the scopes of the request
    scope: incoming.url === "/tenant/token" ? `tools:read ${grant.scope}` : grant.scope,
  });
};

const handleToken = (incoming: http.IncomingMessage, outgoing: http.ServerResponse, body: string): void => {
  const params = new URLSearchParams(body);
  const basic = Buffer.from(incoming.headers.authorization?.replace(/^Basic /, "") ?? "", "base64").toString();
  // The tenant fails to decode the credentials of a basic authentication header
  const credentials =
    incoming.url === "/tenant/token"
      ? [params.get("client_id"), params.get("client_secret")]
      : basic.split(":").map((part) => decodeURIComponent(part.replaceAll("+", " ")));
  const expected =
    incoming.url === "/tenant/token" ? "preregistered:preregistered-secret" : "registered:registered-secret";
  if (credentials.join(":") !== expected) {
    json(outgoing, 401, { error: "invalid_client" });
    return;
  }

  if (params.get("grant_type") === "authorization_code") {
    const coded = codes.get(params.get("code") ?? "");
    codes.delete(params.get("code") ?? "");
    const challenge = createHash("sha256")
      .update(params.get("code_verifier") ?? "")
      .digest("base64url");
    if (
      coded?.codeChallenge !== challenge ||
      coded.redirectUri !== params.get("redirect_uri") ||
      coded.resource !== params.get("resource")
    ) {
      json(outgoing, 400, { error: "invalid_grant" });
      return;
    }
    issue(incoming, outgoing, coded);
    return;
  }

  // Refresh tokens rotate on every use
  const grant = refreshTokens.get(params.get("refresh_token") ?? "");
  refreshTokens.delete(params.get("refresh_token") ?? "");
  if (grant?.resource !== params.get("resource")) {
    // The tenant repeats the error in a challenge
    const headers = incoming.url === "/tenant/token" ? { "WWW-Authenticate": 'Bearer error="invalid_grant"' } : {};
    json(outgoing, 400, { error: "invalid_grant" }, headers);
    return;
  }
  issue(incoming, outgoing, grant);
};

const handleMcp = (incoming: http.IncomingMessage, outgoing: http.ServerResponse, body: string): void => {
  const metadata = `${endpointUrl}/.well-known/oauth-protected-resource/mcp`;
  const grant = accessTokens.get(incoming.headers.authorization?.replace(/^Bearer /, "") ?? "");
  if (!grant) {
    const challenge =
      incoming.url === "/tenant/mcp"
        ? `Bearer resource_metadata="${endpointUrl}/.well-known/oauth-protected-resource/tenant/mcp"`
        : `Bearer resource_metadata="${metadata}", scope="tools"`;
    outgoing.writeHead(401, { "WWW-Authenticate": challenge }).end();
    return;
  }

  const { id, method } = JSON.parse(body) as { id: number; method: string };
  if (method === "tools/call" && requiredScope && !grant.scope.split(" ").includes(requiredScope)) {
    const challenge = `Bearer error="insufficient_scope", scope="${requiredScope}", resource_metadata="${metadata}"`;
    outgoing.writeHead(403, { "WWW-Authenticate": challenge }).end();
    return;
  }

  const results: Record<string, unknown> = {
    "server/discover": { supportedVersions: ["2026-07-28"] },
    "tools/list": { tools: [{ name: "search", inputSchema: { type: "object" } }] },
    "tools/call": { content: [{ type: "text", text: "found" }] },
  };
  json(outgoing, 200, { jsonrpc: "2.0", id, result: results[method] });
};

beforeAll(async () => {
  vi.mocked(lookup as LookupFunction).mockImplementation((_hostname, _options, callback) => {
    callback(null, [{ address: "127.0.0.1", family: 4 }]);
  });
  endpoint = http.createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      const { pathname } = new URL(incoming.url ?? "/", endpointUrl);
      requests.push(`${String(incoming.method)} ${pathname}`);

      switch (pathname) {
        case "/mcp":
        case "/tenant/mcp":
          handleMcp(incoming, outgoing, body);
          return;
        case "/.well-known/oauth-protected-resource/mcp":
          json(outgoing, 200, {
            resource: `${endpointUrl}/mcp`,
            authorization_servers: [`${endpointUrl}/auth`],
            scopes_supported: ["tools"],
          });
          return;
        case "/.well-known/oauth-protected-resource":
          json(outgoing, 200, { resource: endpointUrl, authorization_servers: [`${endpointUrl}/auth`] });
          return;
        case "/.well-known/oauth-protected-resource/tenant/mcp":
          json(outgoing, 200, {
            resource: endpointUrl,
            authorization_servers: [`${endpointUrl}/organizations`],
            scopes_supported: ["tools"],
          });
          return;
        case "/.well-known/oauth-authorization-server/tenant":
          json(outgoing, 200, {
            issuer: `${endpointUrl}/tenant`,
            authorization_endpoint: `${endpointUrl}/tenant/authorize`,
            token_endpoint: `${endpointUrl}/tenant/token`,
            token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
          });
          return;
        case "/.well-known/oauth-protected-resource/elsewhere":
          json(outgoing, 200, {
            resource: "https://mcp.example.com/mcp",
            authorization_servers: [`${endpointUrl}/auth`],
          });
          return;
        case "/.well-known/oauth-authorization-server/auth":
          json(outgoing, 200, {
            issuer: `${endpointUrl}/auth`,
            authorization_endpoint: `${endpointUrl}/auth/authorize`,
            token_endpoint: `${endpointUrl}/auth/token`,
            registration_endpoint: `${endpointUrl}/auth/register`,
            client_id_metadata_document_supported: true,
            code_challenge_methods_supported: ["S256"],
            scopes_supported: ["tools", "tools:write", "offline_access"],
            authorization_response_iss_parameter_supported: true,
          });
          return;
        case "/.well-known/oauth-authorization-server/incomplete":
          json(outgoing, 200, {
            issuer: `${endpointUrl}/incomplete`,
            authorization_endpoint: `${endpointUrl}/incomplete/authorize`,
            code_challenge_methods_supported: ["S256"],
          });
          return;
        case "/auth/register":
          if ((JSON.parse(body) as { application_type: string }).application_type !== "native") {
            json(outgoing, 400, { error: "invalid_client_metadata" });
            return;
          }
          json(outgoing, 201, {
            client_id: "registered",
            client_secret: "registered-secret",
            client_secret_expires_at: Math.floor(Date.now() / 1000) + 3600,
          });
          return;
        case "/auth/token":
        case "/tenant/token":
          handleToken(incoming, outgoing, body);
          return;
        default:
          outgoing.writeHead(404).end();
      }
    });
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  endpointUrl = `http://mcp.internal:${String((endpoint.address() as AddressInfo).port)}`;
  Object.assign(runtimeConfig, {
    allowedPrivateHosts: new URL(endpointUrl).host,
    databaseMaxConnections: 4,
    rootUrl: "http://localhost:3000",
    branding: { name: "Test" },
  });

  db = await createAiTestDb();
  await insertUsers(db, { alice, bob });
});

beforeEach(() => {
  requests.length = 0;
  requiredScope = null;
});

afterAll(async () => {
  await new Promise((resolve) => endpoint.close(resolve));
  await closeDb();
});

const insertOAuthServer = async (
  values: { url?: string; oauthClientId?: string; oauthIssuer?: string; oauthResourceIndicator?: boolean } = {},
): Promise<string> => {
  const mcpServerId = await insertMcpServer(db, `oauth-${crypto.randomUUID()}`, {
    url: `${endpointUrl}/mcp`,
    authType: "oauth",
    oauthClientSecret: encryptMcpServerClientSecret(values.oauthClientId ? "preregistered-secret" : ""),
    ...values,
  });
  await db
    .insertInto("aiMcpServerAccess")
    .values([
      { mcpServerId, userId: alice, role: "user" },
      { mcpServerId, userId: bob, role: "user" },
    ])
    .execute();
  return mcpServerId;
};

const insertTenantServer = (): Promise<string> => {
  return insertOAuthServer({
    url: `${endpointUrl}/tenant/mcp`,
    oauthClientId: "preregistered",
    oauthIssuer: `${endpointUrl}/tenant`,
    oauthResourceIndicator: false,
  });
};

const getServer = async (mcpServerId: string): Promise<MCPOAuthServer> => {
  const server = await findOAuthServer(db, mcpServerId);
  if (!server) {
    throw new Error("MCP server not found");
  }
  return server;
};

// The authorization server lets the user in and sends the browser back with a code
const callbackOf = (url: URL, authorization: MCPAuthorizationRequest): URL => {
  const code = `code-${crypto.randomUUID()}`;
  codes.set(code, {
    codeChallenge: url.searchParams.get("code_challenge") ?? "",
    redirectUri: url.searchParams.get("redirect_uri") ?? "",
    resource: url.searchParams.get("resource"),
    scope: url.searchParams.get("scope") ?? "",
  });

  const callback = new URL(authorization.redirectUri);
  callback.searchParams.set("code", code);
  callback.searchParams.set("state", url.searchParams.get("state") ?? "");
  callback.searchParams.set("iss", authorization.issuer);
  return callback;
};

const connectServer = async (user: AuthUser, mcpServerId: string, scope = ""): Promise<void> => {
  const server = await getServer(mcpServerId);
  const { url, authorization } = await startAuthorization(user, server, { scope });
  await completeAuthorization(user, authorization, callbackOf(url, authorization));
};

const callSearch = async (user: AuthUser, mcpServerId: string): Promise<string> => {
  const server = { ...(await getServer(mcpServerId)), authType: "oauth" as const };
  return withAuthorization(user, server, async (accessToken) => {
    const connection = await connect({
      name: server.name,
      url: server.url,
      headers: server.headers,
      accessToken,
      stateful: false,
    });
    const result = await connection.callTool({ name: "search", inputSchema: { type: "object" } }, {});
    return result.content.map((content) => content.text).join("");
  });
};

const expireToken = async (mcpServerId: string): Promise<void> => {
  await db
    .updateTable("aiMcpServerTokens")
    .set({ expiresAt: new Date() })
    .where("mcpServerId", "=", mcpServerId)
    .execute();
};

const countTokens = async (mcpServerId: string): Promise<number> => {
  const tokens = await db.selectFrom("aiMcpServerTokens").select("id").where("mcpServerId", "=", mcpServerId).execute();
  return tokens.length;
};

describe("OAuth challenge", () => {
  it("reads the Bearer challenge among the challenges of a header", () => {
    const header = [
      'Basic realm="api"',
      'Bearer error="insufficient_scope", error_description="Say \\"please\\"", scope="files:read files:write"',
      'resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"',
    ].join(", ");
    expect(parseChallenge(header)).toEqual({
      error: "insufficient_scope",
      scope: "files:read files:write",
      resourceMetadata: "https://mcp.example.com/.well-known/oauth-protected-resource",
    });

    expect(parseChallenge("Bearer")).toEqual({ error: null, scope: null, resourceMetadata: null });
    expect(parseChallenge('Negotiate dGVz/dA==, Bearer scope="tools"')).toEqual({
      error: null,
      scope: "tools",
      resourceMetadata: null,
    });
    expect(parseChallenge('Basic realm="api"')).toBeNull();
    expect(parseChallenge(null)).toBeNull();
  });
});

describe("OAuth discovery", () => {
  it("falls back to the metadata of the path and then of the root without a challenge", async () => {
    await expect(findResource(`${endpointUrl}/other/mcp`, null)).resolves.toEqual({
      metadataUrl: `${endpointUrl}/.well-known/oauth-protected-resource`,
      resource: endpointUrl,
      issuers: [`${endpointUrl}/auth`],
      scopes: [],
    });
    expect(requests).toEqual([
      "GET /.well-known/oauth-protected-resource/other/mcp",
      "GET /.well-known/oauth-protected-resource",
    ]);
  });

  it("rejects the metadata of another protected resource", async () => {
    await expect(findResource(`${endpointUrl}/elsewhere`, null)).rejects.toThrow(
      /does not match the resource identifier/,
    );
  });

  it("preserves HTTPS during resource metadata discovery", async () => {
    const challenge = {
      resourceMetadata: `${endpointUrl}/.well-known/oauth-protected-resource/mcp`,
      scope: null,
      error: null,
    };
    await expect(findResource("https://mcp.example.com/mcp", challenge)).rejects.toThrow(/HTTPS endpoint/);
    expect(requests).toEqual([]);
  });

  it("requires the authorization server to advertise S256", () => {
    const as: AuthorizationServer = { issuer: "https://login.example.com" };
    expect(() => {
      requirePkce(as);
    }).toThrow(/PKCE/);
    expect(() => {
      requirePkce({ ...as, code_challenge_methods_supported: ["plain"] });
    }).toThrow(/PKCE/);
  });

  it("reports an incomplete authorization server during the connection test", async () => {
    const id = await insertOAuthServer({ oauthClientId: "preregistered", oauthIssuer: `${endpointUrl}/incomplete` });
    expect(await testAuthorization(await getServer(id))).toEqual({
      success: false,
      error: `The authorization server "${endpointUrl}/incomplete" has no token endpoint`,
    });
  });
});

describe("OAuth authorization", () => {
  it("asks for the resource and the scopes of the challenge with PKCE", async () => {
    const mcpServerId = await insertOAuthServer();
    const { url, authorization } = await startAuthorization(aliceUser, await getServer(mcpServerId), { scope: "" });

    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "registered",
      redirect_uri: "http://localhost:3000/api/ai/mcp-servers/callback",
      scope: "tools offline_access",
      resource: `${endpointUrl}/mcp`,
      code_challenge_method: "S256",
      state: authorization.state,
    });
  });

  it("registers a client once and keeps the tokens of each user encrypted", async () => {
    const mcpServerId = await insertOAuthServer();
    await Promise.all([connectServer(aliceUser, mcpServerId), connectServer(bobUser, mcpServerId)]);

    expect(requests.filter((request) => request === "POST /auth/register")).toHaveLength(1);

    const tokens = await db
      .selectFrom("aiMcpServerTokens")
      .select("accessToken")
      .where("mcpServerId", "=", mcpServerId)
      .execute();
    expect(tokens).toHaveLength(2);
    expect(tokens.every((token) => !token.accessToken.startsWith("access-"))).toBe(true);

    await expect(callSearch(aliceUser, mcpServerId)).resolves.toBe("found");
  });

  it("registers again when the client secret expires", async () => {
    const id = await insertOAuthServer();
    await connectServer(aliceUser, id);
    const { oauthRegistration } = await getServer(id);
    if (!oauthRegistration) {
      throw new Error("Missing OAuth client registration");
    }
    await db
      .updateTable("aiMcpServers")
      .set({ oauthRegistration: encryptMcpServerRegistration({ ...oauthRegistration, clientSecretExpiresAt: 1 }) })
      .where("id", "=", id)
      .execute();
    await connectServer(bobUser, id);
    expect(requests.filter((request) => request === "POST /auth/register")).toHaveLength(2);
  });

  it("prefers client metadata for a new grant and refreshes an existing grant with its registered client", async () => {
    const id = await insertOAuthServer();
    await connectServer(aliceUser, id);
    const rootUrl = runtimeConfig.rootUrl;
    try {
      runtimeConfig.rootUrl = "https://app.example.com";
      const { url } = await startAuthorization(bobUser, await getServer(id), { scope: "" });
      expect(url.searchParams.get("client_id")).toBe("https://app.example.com/api/ai/mcp-servers/client");
      await expireToken(id);
      await expect(callSearch(aliceUser, id)).resolves.toBe("found");
      expect(requests.filter((request) => request === "POST /auth/register")).toHaveLength(1);
    } finally {
      runtimeConfig.rootUrl = rootUrl;
    }
  });

  it("discovers tools with each user grant", async () => {
    const id = await insertOAuthServer();
    await connectServer(aliceUser, id);
    expect(await ensureToolsDiscovered(db, id, aliceUser)).toMatchObject([{ name: "search" }]);
    await expect(ensureToolsDiscovered(db, id, bobUser)).rejects.toBeInstanceOf(MCPAuthorizationError);
    const server = await db
      .selectFrom("aiMcpServers")
      .select("cachedTools")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(server.cachedTools).toEqual([]);
  });

  it("uses the configured issuer and scopes for a pre-registered client of a shared resource", async () => {
    const id = await insertTenantServer();
    const server = await getServer(id);
    expect(await testAuthorization(server)).toEqual({ success: true });

    const { url, authorization } = await startAuthorization(aliceUser, server, { scope: "" });
    expect(url.pathname).toBe("/tenant/authorize");
    expect(url.searchParams.has("resource")).toBe(false);
    await completeAuthorization(aliceUser, authorization, callbackOf(url, authorization));
    await expireToken(id);
    await expect(callSearch(aliceUser, id)).resolves.toBe("found");

    // A new authorization asks for the scopes of the last request and not for the permissions behind them
    const grant = await db
      .selectFrom("aiMcpServerTokens")
      .select(["serverUrl", "issuer", "clientId", "resource", "scope"])
      .where("mcpServerId", "=", id)
      .executeTakeFirstOrThrow();
    const again = await startAuthorization(aliceUser, server, { scope: "tools:write", grant });
    expect(again.url.searchParams.get("scope")).toBe("tools tools:write");
  });

  it("rejects a pinned issuer that the resource does not advertise", async () => {
    const preRegistered = await insertOAuthServer({
      oauthClientId: "preregistered",
      oauthIssuer: "https://login.example.com",
    });
    const unregistered = await insertOAuthServer({ oauthIssuer: `${endpointUrl}/other` });

    await expect(connectServer(aliceUser, preRegistered)).rejects.toThrow(/does not advertise/);
    await expect(connectServer(aliceUser, unregistered)).rejects.toThrow(/does not advertise/);
  });

  it("rejects the authorization that another user started", async () => {
    const mcpServerId = await insertOAuthServer();
    const { url, authorization } = await startAuthorization(aliceUser, await getServer(mcpServerId), { scope: "" });

    await expect(completeAuthorization(bobUser, authorization, callbackOf(url, authorization))).rejects.toThrow(
      /another user/,
    );
    await expect(countTokens(mcpServerId)).resolves.toBe(0);
  });
});

describe("OAuth tokens", () => {
  it("refreshes a token that expires soon once for concurrent calls", async () => {
    const mcpServerId = await insertOAuthServer();
    await connectServer(aliceUser, mcpServerId);
    await expireToken(mcpServerId);
    requests.length = 0;

    const server = await getServer(mcpServerId);
    const refreshed = await Promise.all([1, 2, 3].map(() => getAccessToken(aliceUser, server)));

    expect(new Set(refreshed.map((grant) => grant.accessToken)).size).toBe(1);
    expect(requests).toEqual(["POST /auth/token"]);
  });

  it("asks the user again when the authorization server rejects the refresh token", async () => {
    // The tenant rejects it in a challenge and not in the body
    for (const id of [await insertOAuthServer(), await insertTenantServer()]) {
      await connectServer(aliceUser, id);
      await expireToken(id);
      refreshTokens.clear();

      await expect(getAccessToken(aliceUser, await getServer(id))).rejects.toBeInstanceOf(MCPAuthorizationError);
      await expect(countTokens(id)).resolves.toBe(0);
    }
  });

  it("does not send a token to a server that moved to another URL", async () => {
    const mcpServerId = await insertOAuthServer();
    await connectServer(aliceUser, mcpServerId);
    await db
      .updateTable("aiMcpServers")
      .set({ url: `${endpointUrl}/moved` })
      .where("id", "=", mcpServerId)
      .execute();

    await expect(getAccessToken(aliceUser, await getServer(mcpServerId))).rejects.toBeInstanceOf(MCPAuthorizationError);
    await expect(countTokens(mcpServerId)).resolves.toBe(0);
  });

  it("keeps a valid grant when an old chat still targets another URL", async () => {
    const id = await insertOAuthServer();
    await connectServer(aliceUser, id);
    const server = await getServer(id);

    await expect(getAccessToken(aliceUser, { ...server, url: `${endpointUrl}/old` })).rejects.toThrow(/changed/);
    expect(await countTokens(id)).toBe(1);
  });

  it("refreshes a token that the server rejects and calls it again once", async () => {
    const mcpServerId = await insertOAuthServer();
    await connectServer(aliceUser, mcpServerId);
    accessTokens.clear();
    requests.length = 0;

    await expect(callSearch(aliceUser, mcpServerId)).resolves.toBe("found");
    expect(requests).toEqual(["POST /mcp", "POST /auth/token", "POST /mcp", "POST /mcp"]);
  });

  it("asks the user for the scopes that the server needs together with the ones of the grant", async () => {
    const id = await insertOAuthServer();
    await connectServer(aliceUser, id, "tools:read");
    requiredScope = "tools:write";

    await expect(callSearch(aliceUser, id)).rejects.toMatchObject({
      name: "MCPAuthorizationError",
      mcpServerId: id,
      scope: "tools:write",
    });

    const grant = await db
      .selectFrom("aiMcpServerTokens")
      .select(["serverUrl", "issuer", "clientId", "resource", "scope"])
      .where("mcpServerId", "=", id)
      .executeTakeFirstOrThrow();
    const { url, authorization } = await startAuthorization(aliceUser, await getServer(id), {
      scope: "tools:write",
      grant,
    });
    expect(url.searchParams.get("scope")).toBe("tools tools:read offline_access tools:write");
    await completeAuthorization(aliceUser, authorization, callbackOf(url, authorization));
    await expect(callSearch(aliceUser, id)).resolves.toBe("found");
  });
});
