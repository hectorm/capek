import { createHash, randomUUID } from "node:crypto";
import http from "node:http";

export interface MockOAuthServerOptions {
  port: number;
}

interface Grant {
  codeChallenge: string;
  redirectUri: string;
  resource: string;
  scope: string;
}

export class MockOAuthServer {
  private server: http.Server | null = null;
  private readonly port: number;
  private readonly codes = new Map<string, Grant>();
  private readonly accessTokens = new Set<string>();

  public constructor(options: MockOAuthServerOptions) {
    this.port = options.port;
  }

  public get issuer(): string {
    return `http://localhost:${String(this.port)}`;
  }

  public isValid(accessToken: string | undefined): boolean {
    return accessToken !== undefined && this.accessTokens.has(accessToken);
  }

  public async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((incoming, outgoing) => {
        let body = "";
        incoming.on("data", (chunk: Buffer) => {
          body += chunk.toString();
        });
        incoming.on("end", () => {
          this.handleRequest(incoming, outgoing, body);
        });
      });

      this.server.on("error", reject);
      this.server.listen(this.port, () => {
        console.info(`Mock OAuth server listening on port ${String(this.port)}`);
        resolve();
      });
    });
  }

  public async stop(): Promise<void> {
    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => {
          console.info("Mock OAuth server stopped");
          resolve();
        });
      } else {
        resolve();
      }
    });
  }

  private handleRequest(incoming: http.IncomingMessage, outgoing: http.ServerResponse, body: string): void {
    const url = new URL(incoming.url ?? "/", this.issuer);
    switch (url.pathname) {
      case "/.well-known/oauth-authorization-server":
        this.json(outgoing, 200, {
          issuer: this.issuer,
          authorization_endpoint: `${this.issuer}/authorize`,
          token_endpoint: `${this.issuer}/token`,
          registration_endpoint: `${this.issuer}/register`,
          code_challenge_methods_supported: ["S256"],
          scopes_supported: ["mcp"],
          authorization_response_iss_parameter_supported: true,
        });
        return;
      case "/register":
        this.json(outgoing, 201, { client_id: "mock-client", client_secret: "mock-secret" });
        return;
      case "/authorize":
        this.handleAuthorize(url, outgoing);
        return;
      case "/token":
        this.handleToken(new URLSearchParams(body), outgoing);
        return;
      default:
        this.json(outgoing, 404, { error: "Not found" });
    }
  }

  // The user approves every authorization at once
  private handleAuthorize(url: URL, outgoing: http.ServerResponse): void {
    const code = randomUUID();
    this.codes.set(code, {
      codeChallenge: url.searchParams.get("code_challenge") ?? "",
      redirectUri: url.searchParams.get("redirect_uri") ?? "",
      resource: url.searchParams.get("resource") ?? "",
      scope: url.searchParams.get("scope") ?? "",
    });

    const location = new URL(url.searchParams.get("redirect_uri") ?? "");
    location.searchParams.set("code", code);
    location.searchParams.set("state", url.searchParams.get("state") ?? "");
    location.searchParams.set("iss", this.issuer);
    outgoing.writeHead(302, { Location: location.href });
    outgoing.end();
  }

  private handleToken(params: URLSearchParams, outgoing: http.ServerResponse): void {
    const grant = this.codes.get(params.get("code") ?? "");
    this.codes.delete(params.get("code") ?? "");
    const challenge = createHash("sha256")
      .update(params.get("code_verifier") ?? "")
      .digest("base64url");
    if (
      grant?.codeChallenge !== challenge ||
      grant.redirectUri !== params.get("redirect_uri") ||
      grant.resource !== params.get("resource")
    ) {
      this.json(outgoing, 400, { error: "invalid_grant" });
      return;
    }

    const accessToken = randomUUID();
    this.accessTokens.add(accessToken);
    this.json(outgoing, 200, { access_token: accessToken, token_type: "Bearer", expires_in: 3600, scope: grant.scope });
  }

  private json(outgoing: http.ServerResponse, status: number, body: unknown): void {
    outgoing.writeHead(status, { "Content-Type": "application/json" });
    outgoing.end(JSON.stringify(body));
  }
}
