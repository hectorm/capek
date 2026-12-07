import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { defineConfig, devices } from "@playwright/test";

import selection from "./.nuxt/features/selection.json" with { type: "json" };

const isCI = Boolean(process.env.CI);

process.env.PLAYWRIGHT_TMP_DIR ??= mkdtempSync(join(tmpdir(), "playwright-tmp-"));

// Features can provide a "setup.ts" (seed data and environment) and a "global-setup.ts" in "tests/integration/"
interface IntegrationSetup {
  seed?: Record<string, unknown>;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

const integrationDirs = selection.enabled
  .map((name) => join(import.meta.dirname, "features", name, "tests/integration"))
  .filter((directory) => existsSync(directory));

const setups = await Promise.all(
  integrationDirs
    .filter((directory) => existsSync(join(directory, "setup.ts")))
    .map(async (directory) => {
      return ((await import(pathToFileURL(join(directory, "setup.ts")).href)) as { default: IntegrationSetup }).default;
    }),
);

// Merging the seed data of the features concatenates the lists under the same key
const mergeSeed = (target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> => {
  for (const [key, value] of Object.entries(source)) {
    const current = target[key];
    target[key] =
      Array.isArray(current) && Array.isArray(value)
        ? [...(current as unknown[]), ...(value as unknown[])]
        : isRecord(current) && isRecord(value)
          ? mergeSeed({ ...current }, value)
          : value;
  }
  return target;
};
const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};
const seed = setups.reduce<Record<string, unknown>>((merged, setup) => mergeSeed(merged, setup.seed ?? {}), {});
const headers = Object.fromEntries(setups.flatMap((setup) => Object.entries(setup.headers ?? {})));

export default defineConfig({
  testDir: "./features/",
  testMatch: selection.enabled.map((name) => `features/${name}/tests/integration/**/*.spec.ts`),
  testIgnore: selection.excludedFiles,
  metadata: { enabledFeatures: selection.enabled },
  outputDir: "./.cache/playwright/output/",
  globalSetup: integrationDirs
    .map((directory) => join(directory, "global-setup.ts"))
    .filter((file) => existsSync(file)),
  reporter: isCI ? [["dot"]] : [["list"], ["html", { outputFolder: "./.cache/playwright/report/", open: "never" }]],
  forbidOnly: isCI,
  workers: isCI ? 2 : undefined,
  timeout: 60000,
  expect: {
    timeout: 15000,
  },
  use: {
    baseURL: "http://localhost:51234",
    headless: true,
    // API requests do not reuse connections that the server closes when idle
    extraHTTPHeaders: { Connection: "close", ...headers },
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"] },
    },
  ],
  webServer: {
    command: "nuxt preview --port=51234 --dotenv=.none",
    url: "http://localhost:51234",
    timeout: 60000,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      NITRO_CLUSTER_WORKERS: "1",
      NUXT_DATABASE_URL: `file://${process.env.PLAYWRIGHT_TMP_DIR}/pglite`,
      NUXT_ENCRYPTION_KEY: "GIMAxGqsofiyEBw2fzuXw0IiTiDD5vKWDJzYS5FxCyM=",
      NUXT_ROOT_URL: "http://localhost:51234",
      NUXT_AUTH_MODE: "single-user",
      NUXT_BRANDING_NAME: "Test",
      NUXT_SINGLE_USER_USERNAME: "admin",
      NUXT_SINGLE_USER_FULLNAME: "Admin",
      NUXT_SINGLE_USER_EMAIL: "admin@localhost",
      NUXT_SEED_CONFIG: JSON.stringify(seed),
      NUXT_LOG_LEVEL: "debug",
      ...Object.fromEntries(setups.flatMap((setup) => Object.entries(setup.env ?? {}))),
    },
  },
});
