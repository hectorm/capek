import { z } from "zod/v4";

import { HttpUrlSchema } from "#layers/core/shared/http";

export const MCPServerAuthTypeSchema = z.enum(["headers", "oauth"]);

export type MCPServerAuthType = z.infer<typeof MCPServerAuthTypeSchema>;

const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;

export const isLoopbackHost = (hostname: string): boolean => LOOPBACK_HOST.test(hostname);

export const OAuthUrlSchema = HttpUrlSchema.refine((value) => {
  const url = URL.parse(value);
  return url !== null && !url.username && !url.password && !value.includes("#");
}, "An OAuth URL cannot contain credentials or a fragment");

export const OAuthCallbackUrlSchema = OAuthUrlSchema.refine((value) => {
  const url = URL.parse(value);
  return url !== null && (url.protocol === "https:" || isLoopbackHost(url.hostname));
}, "The OAuth callback URL must use HTTPS or a loopback address");

export const OAuthIssuerUrlSchema = OAuthUrlSchema.refine(
  (url) => !url.includes("?"),
  "An OAuth issuer cannot contain a query",
);

// An empty issuer leaves the authorization server to the metadata of the MCP server
export const MCPServerOAuthIssuerSchema = OAuthIssuerUrlSchema.or(z.literal(""));

export const MCP_CLIENT_ISSUER_MESSAGE = "A client registered in advance needs the issuer of its authorization server";

export const hasOAuthClientIssuer = (server: { oauthClientId?: string; oauthIssuer?: string }): boolean => {
  return !server.oauthClientId || Boolean(server.oauthIssuer);
};

// The page that ends an authorization tells the open chats which MCP server the user connected
export const MCP_SERVER_CONNECTED_CHANNEL = "ai.mcpServer.connected";

export const MCPServerParameters = {
  toolCallTimeoutSec: { min: 1, max: 3600, step: 1, default: 60 },
} as const;

export const MCPServerParametersSchema = z.object({
  toolCallTimeoutSec: z
    .number()
    .int()
    .min(MCPServerParameters.toolCallTimeoutSec.min)
    .max(MCPServerParameters.toolCallTimeoutSec.max)
    .nullish(),
});

export const MCPToolSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  inputSchema: z.looseObject({
    type: z.literal("object"),
    properties: z.record(z.string(), z.unknown()).optional(),
    required: z.array(z.string()).optional(),
  }),
});

export type MCPTool = z.infer<typeof MCPToolSchema>;

export const MCPListToolsResultSchema = z.object({
  tools: z.array(MCPToolSchema),
  nextCursor: z.string().nullish(),
  ttlMs: z.number().nullish(),
});

const MCPContentSchema = z.object({
  type: z.string(),
  text: z.string().nullish(),
  mimeType: z.string().nullish(),
  uri: z.string().nullish(),
  resource: z.object({ uri: z.string().nullish(), text: z.string().nullish() }).nullish(),
});

export const MCPCallToolResultSchema = z.object({
  content: z.array(MCPContentSchema).default([]),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});

export type MCPCallToolResult = z.infer<typeof MCPCallToolResultSchema>;

export const McpPingRequestSchema = z.object({
  jsonrpc: z.literal("2.0").optional(),
  method: z.literal("ping"),
  id: z.union([z.string(), z.number()]),
});
