import http from "node:http";

import type { MockOAuthServer } from "./oauth-server";

export interface MockMCPServerOptions {
  port: number;
  modern?: boolean;
  // The server only answers the requests with a token of this authorization server
  authorization?: MockOAuthServer;
}

interface JSONRPCRequest {
  jsonrpc: string;
  id: string | number;
  method: string;
  params?: Record<string, unknown>;
}

interface JSONRPCResponse {
  jsonrpc: string;
  id: string | number;
  result?: object;
  error?: { code: number; message: string };
}

const MODERN_VERSION = "2026-07-28";

export class MockMCPServer {
  private server: http.Server | null = null;
  private readonly port: number;
  private readonly modern: boolean;
  private readonly authorization: MockOAuthServer | undefined;
  private readonly sessions = new Set<string>();
  private sessionCounter = 0;

  public constructor(options: MockMCPServerOptions) {
    this.port = options.port;
    this.modern = options.modern ?? true;
    this.authorization = options.authorization;
  }

  public async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((incoming, outgoing) => {
        this.handleRequest(incoming, outgoing);
      });

      this.server.on("error", reject);
      this.server.listen(this.port, () => {
        console.info(`Mock MCP server listening on port ${String(this.port)}`);
        resolve();
      });
    });
  }

  public async stop(): Promise<void> {
    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => {
          console.info("Mock MCP server stopped");
          resolve();
        });
      } else {
        resolve();
      }
    });
  }

  private handleRequest(incoming: http.IncomingMessage, outgoing: http.ServerResponse): void {
    const metadataUrl = `http://localhost:${String(this.port)}/.well-known/oauth-protected-resource/mcp`;
    if (this.authorization && incoming.url === "/.well-known/oauth-protected-resource/mcp") {
      outgoing.writeHead(200, { "Content-Type": "application/json" });
      outgoing.end(
        JSON.stringify({
          resource: `http://localhost:${String(this.port)}/mcp`,
          authorization_servers: [this.authorization.issuer],
          scopes_supported: ["mcp"],
        }),
      );
    } else if (
      this.authorization &&
      incoming.url === "/mcp" &&
      !this.authorization.isValid(incoming.headers.authorization?.replace(/^Bearer /, ""))
    ) {
      outgoing.writeHead(401, { "WWW-Authenticate": `Bearer resource_metadata="${metadataUrl}", scope="mcp"` });
      outgoing.end();
    } else if (incoming.url === "/mcp") {
      this.handleMCP(incoming, outgoing);
    } else {
      outgoing.writeHead(404, { "Content-Type": "application/json" });
      outgoing.end(JSON.stringify({ error: "Not found" }));
    }
  }

  private handleMCP(incoming: http.IncomingMessage, outgoing: http.ServerResponse): void {
    if (incoming.method === "DELETE") {
      const sessionId = incoming.headers["mcp-session-id"] as string | undefined;
      if (sessionId) {
        this.sessions.delete(sessionId);
      }
      outgoing.writeHead(200);
      outgoing.end();
      return;
    }

    if (incoming.method !== "POST") {
      outgoing.writeHead(405, { "Content-Type": "application/json" });
      outgoing.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }

    let body = "";

    incoming.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });

    incoming.on("end", () => {
      this.handleJSONRPC(body, incoming, outgoing);
    });
  }

  private handleJSONRPC(body: string, incoming: http.IncomingMessage, outgoing: http.ServerResponse): void {
    let request: JSONRPCRequest;
    try {
      request = JSON.parse(body) as JSONRPCRequest;
    } catch {
      outgoing.writeHead(400, { "Content-Type": "application/json" });
      outgoing.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error" } }));
      return;
    }

    const meta = request.params?._meta as Record<string, unknown> | undefined;
    if (this.modern && meta?.["io.modelcontextprotocol/protocolVersion"] !== undefined) {
      const { result, ...reply } =
        request.method === "server/discover" ? this.handleDiscover(request) : this.processMethod(request);
      outgoing.writeHead(200, { "Content-Type": "application/json" });
      outgoing.end(JSON.stringify(result ? { ...reply, result: { resultType: "complete", ...result } } : reply));
      return;
    }

    let sessionId = incoming.headers["mcp-session-id"] as string | undefined;

    if (request.method === "initialize") {
      this.sessionCounter++;
      sessionId = `mock-session-${String(this.sessionCounter)}`;
      this.sessions.add(sessionId);
    }

    if (request.method !== "initialize" && sessionId && !this.sessions.has(sessionId)) {
      outgoing.writeHead(404, { "Content-Type": "application/json" });
      outgoing.end(
        JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32000, message: "Session not found" } }),
      );
      return;
    }

    const response = this.processMethod(request);

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };

    if (sessionId) {
      headers["Mcp-Session-Id"] = sessionId;
    }

    outgoing.writeHead(200, headers);
    outgoing.end(JSON.stringify(response));
  }

  private processMethod(request: JSONRPCRequest): JSONRPCResponse {
    switch (request.method) {
      case "initialize":
        return this.handleInitialize(request);
      case "tools/list":
        return this.handleToolsList(request);
      case "tools/call":
        return this.handleToolsCall(request);
      default:
        return {
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32601, message: "Method not found" },
        };
    }
  }

  private handleDiscover(request: JSONRPCRequest): JSONRPCResponse {
    return {
      jsonrpc: "2.0",
      id: request.id,
      result: {
        supportedVersions: [MODERN_VERSION],
        capabilities: {
          tools: { listChanged: false },
        },
      },
    };
  }

  private handleInitialize(request: JSONRPCRequest): JSONRPCResponse {
    return {
      jsonrpc: "2.0",
      id: request.id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: "mock-mcp-server",
          version: "1.0.0",
        },
      },
    };
  }

  private handleToolsList(request: JSONRPCRequest): JSONRPCResponse {
    return {
      jsonrpc: "2.0",
      id: request.id,
      result: {
        tools: [
          {
            name: "mock_search",
            description: "A mock search tool for testing",
            inputSchema: {
              type: "object",
              properties: {
                query: {
                  type: "string",
                  description: "The search query",
                },
              },
              required: ["query"],
            },
          },
        ],
      },
    };
  }

  private handleToolsCall(request: JSONRPCRequest): JSONRPCResponse {
    const params = request.params as { name?: string; arguments?: Record<string, unknown> } | undefined;
    const toolName = params?.name ?? "unknown";
    const args = params?.arguments ?? {};

    let resultText: string;
    if (toolName === "mock_search") {
      const query = (args.query as string | undefined) ?? "no query";
      resultText = `Mock search result for: "${query}". This is a test response from the mock MCP server.`;
    } else {
      resultText = `Unknown tool: ${toolName}`;
    }

    return {
      jsonrpc: "2.0",
      id: request.id,
      result: {
        content: [
          {
            type: "text",
            text: resultText,
          },
        ],
        isError: false,
      },
    };
  }
}
