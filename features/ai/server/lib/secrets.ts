import type { MCPAuthorizationRequest } from "#layers/ai/server/lib/mcp/authorization";
import type { OAuthRegistration } from "#layers/ai/server/lib/mcp/oauth";
import type { HttpHeader } from "#layers/core/shared/http";
import { useSecrets } from "#layers/core/server/lib/secrets";

const LLM_PROVIDER_API_KEY_CONTEXT = "ai_llm_providers.api_key";
const LLM_PROVIDER_HEADERS_CONTEXT = "ai_llm_providers.headers";
const MCP_SERVER_HEADERS_CONTEXT = "ai_mcp_servers.headers";
const MCP_SERVER_OAUTH_CLIENT_SECRET_CONTEXT = "ai_mcp_servers.oauth_client_secret";
const MCP_SERVER_OAUTH_REGISTRATION_CONTEXT = "ai_mcp_servers.oauth_registration";
const MCP_SERVER_TOKEN_ACCESS_TOKEN_CONTEXT = "ai_mcp_server_tokens.access_token";
const MCP_SERVER_TOKEN_REFRESH_TOKEN_CONTEXT = "ai_mcp_server_tokens.refresh_token";
const MCP_SERVER_AUTHORIZATION_CONTEXT = "ai_mcp_server_tokens.authorization";

interface LlmProviderSecrets {
  apiKey: string;
  headers: HttpHeader[];
}

interface StoredLlmProviderSecrets {
  apiKey: string;
  headers: string;
}

interface McpServerTokenSecrets {
  accessToken: string;
  refreshToken: string | null;
}

export const encryptLlmProviderSecrets = (values: LlmProviderSecrets): StoredLlmProviderSecrets => {
  return {
    apiKey: useSecrets().encrypt(values.apiKey, LLM_PROVIDER_API_KEY_CONTEXT),
    headers: useSecrets().encrypt(JSON.stringify(values.headers), LLM_PROVIDER_HEADERS_CONTEXT),
  };
};

export const decryptLlmProviderSecrets = (stored: StoredLlmProviderSecrets): LlmProviderSecrets => {
  return {
    apiKey: useSecrets().decrypt(stored.apiKey, LLM_PROVIDER_API_KEY_CONTEXT),
    headers: JSON.parse(useSecrets().decrypt(stored.headers, LLM_PROVIDER_HEADERS_CONTEXT)) as HttpHeader[],
  };
};

export const encryptMcpServerHeaders = (headers: HttpHeader[]): string => {
  return useSecrets().encrypt(JSON.stringify(headers), MCP_SERVER_HEADERS_CONTEXT);
};

export const decryptMcpServerHeaders = (headers: string): HttpHeader[] => {
  return JSON.parse(useSecrets().decrypt(headers, MCP_SERVER_HEADERS_CONTEXT)) as HttpHeader[];
};

export const encryptMcpServerClientSecret = (clientSecret: string): string => {
  return useSecrets().encrypt(clientSecret, MCP_SERVER_OAUTH_CLIENT_SECRET_CONTEXT);
};

export const decryptMcpServerClientSecret = (clientSecret: string): string => {
  return useSecrets().decrypt(clientSecret, MCP_SERVER_OAUTH_CLIENT_SECRET_CONTEXT);
};

export const encryptMcpServerRegistration = (registration: OAuthRegistration): string => {
  return useSecrets().encrypt(JSON.stringify(registration), MCP_SERVER_OAUTH_REGISTRATION_CONTEXT);
};

export const decryptMcpServerRegistration = (registration: string): OAuthRegistration => {
  return JSON.parse(useSecrets().decrypt(registration, MCP_SERVER_OAUTH_REGISTRATION_CONTEXT)) as OAuthRegistration;
};

export const encryptMcpServerTokenSecrets = (values: McpServerTokenSecrets): McpServerTokenSecrets => {
  return {
    accessToken: useSecrets().encrypt(values.accessToken, MCP_SERVER_TOKEN_ACCESS_TOKEN_CONTEXT),
    refreshToken:
      values.refreshToken === null
        ? null
        : useSecrets().encrypt(values.refreshToken, MCP_SERVER_TOKEN_REFRESH_TOKEN_CONTEXT),
  };
};

export const decryptMcpServerTokenSecrets = (stored: McpServerTokenSecrets): McpServerTokenSecrets => {
  return {
    accessToken: useSecrets().decrypt(stored.accessToken, MCP_SERVER_TOKEN_ACCESS_TOKEN_CONTEXT),
    refreshToken:
      stored.refreshToken === null
        ? null
        : useSecrets().decrypt(stored.refreshToken, MCP_SERVER_TOKEN_REFRESH_TOKEN_CONTEXT),
  };
};

export const encryptMcpServerAuthorization = (authorization: MCPAuthorizationRequest): string => {
  return useSecrets().encrypt(JSON.stringify(authorization), MCP_SERVER_AUTHORIZATION_CONTEXT);
};

export const decryptMcpServerAuthorization = (authorization: string): MCPAuthorizationRequest => {
  return JSON.parse(useSecrets().decrypt(authorization, MCP_SERVER_AUTHORIZATION_CONTEXT)) as MCPAuthorizationRequest;
};
