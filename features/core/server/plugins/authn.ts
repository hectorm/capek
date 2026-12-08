import process from "node:process";

import { useRuntimeConfig } from "nitropack/runtime/config";
import { defineNitroPlugin } from "nitropack/runtime/plugin";

import { useLogger } from "#layers/core/server/lib/logger";
import { AuthModes } from "#layers/core/shared/authn";
import { HttpUrlSchema } from "#layers/core/shared/http";

const config = useRuntimeConfig();
const logger = useLogger();

export default defineNitroPlugin((): void => {
  if (!HttpUrlSchema.safeParse(config.rootUrl).success) {
    logger.error({ rootUrl: config.rootUrl }, "NUXT_ROOT_URL is not valid");
    process.exit(1);
  }

  if (config.authMode === AuthModes.Proxy && !config.proxy.secret.trim()) {
    logger.error("NUXT_PROXY_SECRET must be set to authenticate through a proxy");
    process.exit(1);
  }
});
