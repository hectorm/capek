import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import type { NuxtConfig, RuntimeConfigSchema } from "nuxt/schema";
import { addTemplate, defineNuxtModule, getLayerDirectories } from "nuxt/kit";

import type { FeatureIntegration } from "./integrations.ts";
import type { FeatureNode } from "./order.ts";
import { readIntegrations, resolveIntegrations } from "./integrations.ts";
import { orderFeatures } from "./order.ts";

interface Feature extends FeatureNode {
  dirs: ReturnType<typeof getLayerDirectories>[number];
  // Name given in the `$meta` option of the layer
  metaName: unknown;
  integrations: Record<string, FeatureIntegration>;
  runtimeConfig: NonNullable<NuxtConfig["runtimeConfig"]>;
  localeFiles: string[];
}

// Options of the i18n module that locate the messages of a layer
interface I18nOptions {
  langDir?: string;
  locales?: (string | { file?: string })[];
}

interface Module {
  feature: string;
  binding: string;
  from: string;
}

// Part of a JSON Schema that describes the properties of an object
interface JsonSchema {
  properties?: Record<string, JsonSchema>;
}

// Generated #features registries list dependencies before their dependents
export default defineNuxtModule({
  meta: {
    name: "features",
  },
  async setup(_options, nuxt) {
    const featuresDir = join(nuxt.options.rootDir, "features");
    const features: Feature[] = getLayerDirectories(nuxt)
      .map((directories, index) => {
        const layer = nuxt.options._layers[index];
        const config = layer?.config;
        const meta = (layer?.meta ?? {}) as { name?: unknown; dependsOn?: unknown; integrations?: unknown };
        const i18n = (config as { i18n?: I18nOptions } | undefined)?.i18n;
        return {
          name: basename(directories.root),
          dirs: directories,
          metaName: meta.name,
          dependsOn: Array.isArray(meta.dependsOn) ? meta.dependsOn.map(String) : [],
          integrations: readIntegrations(basename(directories.root), meta.integrations),
          runtimeConfig: config?.runtimeConfig ?? {},
          localeFiles: (i18n?.locales ?? []).flatMap((locale) => {
            return typeof locale === "object" && locale.file !== undefined
              ? [join(directories.root, "i18n", i18n?.langDir ?? "locales", locale.file)]
              : [];
          }),
        };
      })
      .filter((feature) => dirname(feature.dirs.root) === featuresDir);

    checkFeatureIdentity(features);
    await checkFeatureNames(nuxt.options.rootDir, features);

    // Nuxt lists the layers of higher priority first
    const ordered = orderFeatures(features.toReversed());

    // Tools can read the feature selection without loading Nuxt
    const enabled = features.map((feature) => feature.name);
    const excluded = readdirSync(featuresDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !enabled.includes(entry.name))
      .map((entry) => entry.name);
    // Optional integrations import their companion feature only in the builds that include it
    const { aliases, excludedPaths } = resolveIntegrations(
      features.map(({ name, dirs, integrations }) => ({ name, root: dirs.root, integrations })),
      enabled,
    );
    Object.assign(nuxt.options.alias, aliases);
    const { appTsConfig, serverTsConfig, sharedTsConfig, nodeTsConfig } = nuxt.options.typescript;
    for (const config of [appTsConfig, serverTsConfig, sharedTsConfig, nodeTsConfig]) {
      config.exclude = [...(config.exclude ?? []), ...excludedPaths];
    }
    const excludedFiles = excludedPaths.map((path) => relative(nuxt.options.rootDir, path).replaceAll("\\", "/"));
    addTemplate({
      filename: "features/selection.json",
      write: true,
      getContents: () => JSON.stringify({ enabled, excluded, excludedFiles }, null, 2),
    });

    // Plain JavaScript and separate types work from any build directory
    const register = (name: string, js: string[], dts: string[]): void => {
      addTemplate({ filename: `features/${name}.js`, write: true, getContents: () => js.join("\n") });
      addTemplate({ filename: `features/${name}.d.ts`, write: true, getContents: () => dts.join("\n") });
      nuxt.options.alias[`#features/${name}`] = join(nuxt.options.buildDir, `features/${name}`);
    };
    const importPath = (path: string): string => JSON.stringify(path.replaceAll("\\", "/").replace(/\.ts$/, ""));
    const modules = (directory: "app" | "server", file: string): Module[] => {
      return ordered
        .map((feature) => ({ feature: feature.name, path: join(feature.dirs[directory], file) }))
        .filter(({ path }) => existsSync(path))
        .map(({ feature, path }, i) => ({ feature, binding: `module${String(i)}`, from: importPath(path) }));
    };

    // Registry imports also load each feature's merged type declarations
    const registerFeatures = (name: string, list: Module[]): void => {
      register(
        name,
        [
          ...list.map(({ binding, from }) => `import ${binding} from ${from};`),
          `export default [${list.map(({ binding }) => binding).join(", ")}];`,
        ],
        [
          ...list.map(({ binding, from }) => `import type ${binding} from ${from};`),
          `declare const features: readonly [${list.map(({ binding }) => `typeof ${binding}`).join(", ")}];`,
          "export default features;",
        ],
      );
    };
    registerFeatures("server", modules("server", "feature.ts"));
    registerFeatures("app", modules("app", "feature.ts"));

    // Routers outside Core sit under the name of their feature
    const routers = modules("server", "trpc/routers/index.ts");
    const record = ({ feature }: Module, value: string): string => {
      return feature === "core" ? value : `{ ${feature}: ${value} }`;
    };
    const init = importPath(join(import.meta.dirname, "../../server/trpc/init.ts"));
    register(
      "router",
      [
        `import { createTRPCRouter, ensureUniqueRouters } from ${init};`,
        ...routers.map(({ binding, from }) => `import { routers as ${binding} } from ${from};`),
        `const records = [${routers.map((router) => record(router, router.binding)).join(", ")}];`,
        "ensureUniqueRouters(records);",
        "export const appRouter = createTRPCRouter(Object.assign({}, ...records));",
      ],
      [
        `import type { createTRPCRouter } from ${init};`,
        ...routers.map(({ binding, from }) => `import type { routers as ${binding} } from ${from};`),
        `type Routers = ${routers.map((router) => record(router, `typeof ${router.binding}`)).join(" & ") || "{}"};`,
        "export declare const appRouter: ReturnType<typeof createTRPCRouter<Routers>>;",
        "export type AppRouter = typeof appRouter;",
      ],
    );
  },
});

// Feature directory names must be valid identifiers
const checkFeatureIdentity = (features: readonly Feature[]): void => {
  for (const { name, metaName } of features) {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) {
      throw new Error(`Invalid feature name "${name}", it must be a lowercase identifier`);
    }
    if (metaName !== name) {
      throw new Error(`Feature "${name}" must set the "$meta.name" option of its layer to its name`);
    }
  }
};

// Feature prefixes prevent collisions when Nuxt merges layers
const checkFeatureNames = async (rootDir: string, features: readonly Feature[]): Promise<void> => {
  const errors: string[] = [];
  for (const { name, dirs, runtimeConfig, localeFiles } of features) {
    if (name === "core") {
      continue;
    }

    const check = (directory: string, valid: (path: string) => boolean): void => {
      for (const entry of existsSync(directory)
        ? readdirSync(directory, { recursive: true, withFileTypes: true })
        : []) {
        const path = relative(directory, join(entry.parentPath, entry.name));
        if (entry.isFile() && !valid(path)) {
          errors.push(relative(rootDir, join(directory, path)));
        }
      }
    };
    const inFeatureDir = (path: string): boolean => path.startsWith(`${name}/`);
    const hasFeaturePrefix = (path: string): boolean => {
      return basename(path)
        .replace(/^\d+\./, "")
        .startsWith(`${name}-`);
    };

    check(join(dirs.server, "api"), inFeatureDir);
    check(join(dirs.server, "routes"), inFeatureDir);
    check(join(dirs.server, "tasks"), inFeatureDir);
    check(join(dirs.server, "plugins"), hasFeaturePrefix);
    check(dirs.appLayouts, hasFeaturePrefix);
    check(dirs.appMiddleware, hasFeaturePrefix);
    check(dirs.appPlugins, hasFeaturePrefix);
    check(dirs.appPages, (path) => {
      return [name, `studio/${name}`, `settings/${name}`].some((directory) => path.startsWith(`${directory}/`));
    });

    const { properties = {} } = runtimeConfigJsonSchema(runtimeConfig);
    for (const key of [...Object.keys(properties), ...Object.keys(properties.public?.properties ?? {})]) {
      if (key !== name && key !== "public") {
        errors.push(`runtimeConfig.${key} (${name})`);
      }
    }

    for (const file of localeFiles) {
      const { default: messages } = (await import(pathToFileURL(file).href)) as {
        default: Record<string, unknown> | (() => Record<string, unknown>);
      };
      for (const key of Object.keys(typeof messages === "function" ? messages() : messages)) {
        if (key !== name) {
          errors.push(`${relative(rootDir, file)} (${key})`);
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Names outside core must start with the name of their feature: ${errors.join(", ")}`);
  }
};

// JSON Schema describes both the plain values and the schemas that runtime config mixes at any level
const runtimeConfigJsonSchema = (value: unknown): JsonSchema => {
  if (typeof value !== "object" || value === null) {
    return {};
  }
  if ("~standard" in value) {
    return (value as RuntimeConfigSchema)["~standard"].jsonSchema.input({ target: "draft-2020-12" });
  }

  return {
    properties: Object.fromEntries(Object.entries(value).map(([key, child]) => [key, runtimeConfigJsonSchema(child)])),
  };
};
