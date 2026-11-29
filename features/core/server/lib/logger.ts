import { useRuntimeConfig } from "nitropack/runtime/config";
import pino from "pino";

const config = useRuntimeConfig();

let logger: pino.Logger | null = null;

const serializeError = pino.stdSerializers.wrapErrorSerializer((error) => {
  return { message: error.message, cause: error.cause };
});

export const useLogger = (): pino.Logger => {
  logger ??= pino({
    level: config.logLevel,
    transport: import.meta.dev ? { target: "pino-pretty", options: { colorize: true } } : undefined,
    serializers: {
      ...pino.stdSerializers,
      error: (error: unknown) => (error instanceof Error ? serializeError(error) : error),
    },
  });

  return logger;
};
