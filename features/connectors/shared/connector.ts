import { z } from "zod/v4";

export const ConnectorConfigSchema = z.record(z.string(), z.unknown());

export type ConnectorConfig = z.infer<typeof ConnectorConfigSchema>;
