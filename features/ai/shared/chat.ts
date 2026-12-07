import { z } from "zod/v4";

import { ChartPartSchema, TablePartSchema } from "#layers/ai/shared/tools";

export const ChatStreamEvents = {
  Token: "token",
  Part: "part",
  Status: "status",
  Error: "error",
} as const;

export const ChatStreamErrors = {
  Failed: "failed",
  Timeout: "timeout",
  MaxIterations: "maxIterations",
  Refusal: "refusal",
  MaxOutputTokens: "maxOutputTokens",
} as const;

export type ChatStreamError = (typeof ChatStreamErrors)[keyof typeof ChatStreamErrors];

const ChatChartPartSchema = ChartPartSchema;

export type ChatChartPart = z.infer<typeof ChatChartPartSchema>;

const ChatTablePartSchema = TablePartSchema.extend({
  id: z.uuid(),
  rowCount: z.number().int(),
});

export type ChatTablePart = z.infer<typeof ChatTablePartSchema>;

export const ChatToolPartSchema = z.discriminatedUnion("type", [ChatChartPartSchema, ChatTablePartSchema]);

export type ChatToolPart = z.infer<typeof ChatToolPartSchema>;

// The chat shows the prompt to connect the MCP server in the answer that asked for it and does not save it
export interface ChatAuthorizationPart {
  type: "authorization";
  mcpServerId: string;
  name: string;
  scope: string | null;
}

export type ChatMessagePart =
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string; description: string }
  | ChatToolPart
  | ChatAuthorizationPart;
