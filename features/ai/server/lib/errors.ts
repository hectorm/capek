export class AbortError extends Error {
  public constructor(message = "The operation was aborted") {
    super(message);
    this.name = "AbortError";
  }
}

export class TimeoutError extends Error {
  public constructor(message = "The operation timed out") {
    super(message);
    this.name = "TimeoutError";
  }
}

export class MaxIterationsError extends Error {
  public constructor(message = "The operation reached maximum iterations") {
    super(message);
    this.name = "MaxIterationsError";
  }
}

export class RefusalError extends Error {
  public constructor(message = "The model declined to answer") {
    super(message);
    this.name = "RefusalError";
  }
}

export class MaxOutputTokensError extends Error {
  public constructor(message = "The answer reached the maximum number of tokens") {
    super(message);
    this.name = "MaxOutputTokensError";
  }
}

export class ChatMessageNotFoundError extends Error {
  public constructor(message = "Chat message to replace was not found") {
    super(message);
    this.name = "ChatMessageNotFoundError";
  }
}

export class ConcurrentExecutionError extends Error {
  public constructor(message = "An execution is already in progress for this session") {
    super(message);
    this.name = "ConcurrentExecutionError";
  }
}

export class MCPAuthorizationError extends Error {
  public readonly mcpServerId: string;
  public readonly serverName: string;
  public readonly scope: string | null;

  public constructor(server: { id: string; name: string }, scope: string | null = null) {
    super(`Connect the MCP server "${server.name}" to continue`);
    this.name = "MCPAuthorizationError";
    this.mcpServerId = server.id;
    this.serverName = server.name;
    this.scope = scope;
  }
}

export const failure = (message?: string | null): Error => {
  return new Error(`AI service completion request failed: ${message ?? "unknown error"}`);
};

export const describeError = (error: unknown): string => {
  if (error instanceof AggregateError) {
    return error.errors.map(describeError).join(", ");
  }
  if (!(error instanceof Error)) {
    return String(error);
  }
  return error.cause === undefined ? error.message : `${error.message}: ${describeError(error.cause)}`;
};
