import cluster from "node:cluster";
import { randomUUID } from "node:crypto";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";

import type { MCPToolServer } from "#layers/ai/server/lib/mcp/manager";
import type { OAuthChallenge } from "#layers/ai/server/lib/mcp/oauth";
import type { MCPTool } from "#layers/ai/shared/mcp";
import { AbortError } from "#layers/ai/server/lib/errors";
import { MCPRequestError } from "#layers/ai/server/lib/mcp/http";
import { MCPManager } from "#layers/ai/server/lib/mcp/manager";
import { useLogger } from "#layers/core/server/lib/logger";

const logger = useLogger();

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

interface MCPIPCRequest {
  type: "callTool" | "cancelToolCall" | "cleanupSession" | "cleanupIdleSessions";
  requestId: string;
  server?: MCPToolServer;
  tool?: MCPTool;
  args?: Record<string, unknown>;
  chatSessionId?: string;
}

interface MCPIPCResponse {
  requestId: string;
  success: boolean;
  data?: unknown;
  error?: string;
  // The status and the challenge of a failed MCP request let the worker authorize it again
  status?: number;
  challenge?: OAuthChallenge | null;
}

export class MCPIPCClient {
  private readonly pendingRequests = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();

  public constructor() {
    if (cluster.isWorker) {
      process.on("message", (response: MCPIPCResponse) => {
        const pending = this.pendingRequests.get(response.requestId);
        if (!pending) {
          return;
        }

        this.pendingRequests.delete(response.requestId);
        if (response.success) {
          pending.resolve(response.data);
        } else if (response.status !== undefined) {
          pending.reject(new MCPRequestError(response.error ?? "", response.status, undefined, response.challenge));
        } else {
          pending.reject(new Error(response.error));
        }
      });
    }
  }

  public async send(
    request: Omit<MCPIPCRequest, "requestId">,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!process.send) {
      throw new Error("IPC not available: process.send is undefined");
    }
    if (signal?.aborted) {
      throw new AbortError();
    }

    const requestId = randomUUID();
    const fullRequest: MCPIPCRequest = { ...request, requestId };
    const sendFn = process.send.bind(process);

    return new Promise((resolve, reject) => {
      let abortListener: (() => void) | null = null;

      const cleanup = (): void => {
        clearTimeout(timeoutId);
        this.pendingRequests.delete(requestId);
        if (signal && abortListener) {
          signal.removeEventListener("abort", abortListener);
        }
      };

      if (signal) {
        abortListener = () => {
          cleanup();
          sendFn({ type: "cancelToolCall", requestId } satisfies MCPIPCRequest);
          reject(new AbortError());
        };

        signal.addEventListener("abort", abortListener);
      }

      this.pendingRequests.set(requestId, {
        resolve: (value: unknown) => {
          cleanup();
          resolve(value);
        },
        reject: (error: Error) => {
          cleanup();
          reject(error);
        },
      });

      sendFn(fullRequest);

      const timeoutId = setTimeout(() => {
        if (this.pendingRequests.has(requestId)) {
          cleanup();
          reject(new Error(`MCP IPC request timeout after ${String(timeoutMs)}ms`));
        }
      }, timeoutMs);
    });
  }
}

export const setupMCPIPCHandler = (): void => {
  if (!cluster.isPrimary) {
    return;
  }

  const manager = MCPManager.getInstance();
  const activeToolCalls = new Map<string, AbortController>();

  cluster.on("message", (worker, message: unknown) => {
    if (message == null || typeof message !== "object" || !("type" in message) || !("requestId" in message)) {
      return;
    }

    const request = message as MCPIPCRequest;

    void (async () => {
      try {
        let data: unknown;
        switch (request.type) {
          case "callTool": {
            if (
              request.server === undefined ||
              request.tool === undefined ||
              request.args === undefined ||
              request.chatSessionId === undefined
            ) {
              throw new Error("Missing required arguments for callTool request");
            }
            const abortController = new AbortController();
            activeToolCalls.set(request.requestId, abortController);
            try {
              data = await manager.callTool(
                request.server,
                request.tool,
                request.args,
                request.chatSessionId,
                abortController.signal,
              );
            } finally {
              activeToolCalls.delete(request.requestId);
            }
            break;
          }
          case "cleanupSession": {
            if (request.chatSessionId === undefined) {
              throw new Error("Missing required arguments for cleanupSession request");
            }
            await manager.cleanupSession(request.chatSessionId);
            data = null;
            break;
          }
          case "cleanupIdleSessions": {
            data = await manager.cleanupIdleSessions();
            break;
          }
          case "cancelToolCall": {
            const controller = activeToolCalls.get(request.requestId);
            if (controller) {
              controller.abort();
              logger.debug({ requestId: request.requestId }, "Tool call cancelled via IPC");
            }
            data = null;
            break;
          }
          default: {
            throw new Error(`Unknown MCP IPC request type: ${String(request.type)}`);
          }
        }
        worker.send({
          requestId: request.requestId,
          success: true,
          data,
        } satisfies MCPIPCResponse);
      } catch (error) {
        worker.send({
          requestId: request.requestId,
          success: false,
          error: error instanceof Error ? error.message : String(error),
          ...(error instanceof MCPRequestError ? { status: error.status, challenge: error.challenge } : {}),
        } satisfies MCPIPCResponse);
      }
    })();
  });
};
