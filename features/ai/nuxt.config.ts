import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { defineNuxtConfig } from "nuxt/config";
import { z } from "zod/v4";

export default defineNuxtConfig({
  $meta: {
    name: "ai",
    integrations: {
      connectors: {
        adapter: "server/integrations/connectors.ts",
        fallback: "server/integrations/fallback.ts",
        files: ["tests/unit/connectors.test.ts"],
      },
    },
  },
  i18n: {
    langDir: "locales",
    locales: [
      { code: "en", language: "en-US", file: "en-US.ts" },
      { code: "es", language: "es-ES", file: "es-ES.ts" },
    ],
  },
  components: {
    dirs: [],
    transform: {
      exclude: [new RegExp(`^${RegExp.escape(import.meta.dirname)}/app/`)],
    },
  },
  nitro: {
    experimental: {
      wasm: true,
    },
    externals: {
      inline: ["echarts", "echarts-gl"],
    },
    serverAssets: [
      {
        baseName: "echarts",
        dir: dirname(fileURLToPath(import.meta.resolve("echarts/dist/echarts.min.js"))),
        pattern: "echarts.min.js",
      },
      {
        baseName: "echarts-gl",
        dir: dirname(fileURLToPath(import.meta.resolve("echarts-gl/dist/echarts-gl.min.js"))),
        pattern: "echarts-gl.min.js",
      },
    ],
    tasks: {
      "ai:mcp-session-cleanup": { description: "Clean up stale MCP sessions" },
      "ai:agent-execution-cleanup": { description: "Mark abandoned agent executions as failed" },
    },
    scheduledTasks: {
      "*/10 * * * *": ["ai:mcp-session-cleanup", "ai:agent-execution-cleanup"],
    },
  },
  runtimeConfig: {
    ai: z.object({
      quickChats: z.string().default(""),
    }),
  },
});
