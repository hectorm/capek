import { defineNuxtConfig } from "nuxt/config";
import { z } from "zod/v4";

import { AuthModes } from "./shared/authn.ts";

export default defineNuxtConfig({
  $meta: {
    name: "core",
  },
  modules: [
    "@nuxt/ui",
    "@nuxt/icon",
    "@nuxt/fonts",
    "@nuxtjs/i18n",
    "@nuxtjs/color-mode",
    "@pinia/nuxt",
    "@vueuse/nuxt",
  ],
  app: {
    head: {
      link: [
        {
          rel: "preload",
          as: "font",
          type: "font/woff2",
          href: "/fonts/inter/inter-latin-opsz-normal.woff2",
          crossorigin: "anonymous",
        },
      ],
    },
  },
  colorMode: {
    storage: "localStorage",
    storageKey: "color_mode",
    preference: "system",
    fallback: "dark",
  },
  fonts: {
    provider: "local",
    families: [{ name: "Inter Variable", provider: "none" }],
  },
  i18n: {
    langDir: "locales",
    defaultLocale: "en",
    locales: [
      {
        name: "English",
        code: "en",
        language: "en-US",
        file: "en-US.ts",
        dir: "ltr",
      },
      {
        name: "Español",
        code: "es",
        language: "es-ES",
        file: "es-ES.ts",
        dir: "ltr",
      },
    ],
    strategy: "no_prefix",
    detectBrowserLanguage: {
      useCookie: true,
      cookieKey: "i18n_locale",
      alwaysRedirect: true,
      fallbackLocale: "en",
    },
  },
  icon: {
    serverBundle: {
      collections: ["lucide", "simple-icons"],
      externalizeIconsJson: true,
    },
  },
  vueuse: {
    autoImports: false,
  },
  imports: {
    autoImport: false,
    scan: false,
    dirs: [],
  },
  components: {
    dirs: [],
    transform: {
      exclude: [new RegExp(`^${RegExp.escape(import.meta.dirname)}/app/`)],
    },
  },
  css: [`${import.meta.dirname}/app/assets/css/main.css`],
  build: {
    transpile: ["trpc-nuxt"],
  },
  $production: {
    sourcemap: {
      server: false,
    },
  },
  routeRules: {
    "/**": {
      headers: {
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Referrer-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
      },
    },
  },
  vite: {
    optimizeDeps: {
      include: ["dompurify", "marked", "superjson", "zod/v4"],
    },
    plugins: [
      {
        // Disable JIT on client side to avoid problems with eval
        name: "zod-jitless-plugin",
        enforce: "pre",
        resolveId(source, importer, options) {
          return source === "zod/v4" && !options.ssr && importer !== "\0virtual:zod-jitless"
            ? "\0virtual:zod-jitless"
            : null;
        },
        load(id) {
          return id === "\0virtual:zod-jitless"
            ? {
                moduleType: "js",
                code: `import { z } from "zod/v4"; z.config({ jitless: true }); export { z };`,
              }
            : null;
        },
      },
    ],
  },
  nitro: {
    imports: {
      // trpc-nuxt imports its server helpers from "#imports"
      imports: [
        { name: "eventHandler", from: "h3" },
        { name: "getRequestURL", from: "h3" },
        { name: "getRequestWebStream", from: "h3" },
      ],
    },
    experimental: {
      tasks: true,
    },
    tasks: {
      "database:migrate": { description: "Run database migrations" },
      "database:seed": { description: "Run database seeding" },
      "auth:session-cleanup": { description: "Clean up expired sessions" },
    },
    scheduledTasks: {
      "0 0 * * *": ["auth:session-cleanup"],
    },
  },
  experimental: {
    viteEnvironmentApi: true,
    extractAsyncDataHandlers: true,
    enforceModuleCompatibility: true,
  },
  runtimeConfig: {
    databaseUrl: z.string().default("file://./.data/pglite"),
    databaseMaxConnections: z.int().default(10),
    rootUrl: z.string().default("http://localhost:3000"),
    authMode: z.enum(AuthModes).default(AuthModes.SingleUser),
    singleUser: z.object({
      username: z.string().default("admin"),
      fullname: z.string().default("Admin"),
      email: z.string().default("admin@localhost"),
    }),
    oidc: z.object({
      issuer: z.string().default(""),
      discoveryCacheDurationSec: z.number().default(60 * 60), // 1 hour
      authorizationEndpoint: z.string().default(""),
      tokenEndpoint: z.string().default(""),
      userinfoEndpoint: z.string().default(""),
      endSessionEndpoint: z.string().default(""),
      jwksUri: z.string().default(""),
      clientId: z.string().default(""),
      clientSecret: z.string().default(""),
      scopes: z.string().default("openid profile email"),
      prompt: z.string().default("select_account"),
      usernameAttributePath: z.string().default("preferred_username || email"),
      fullnameAttributePath: z.string().default("name || preferred_username"),
      emailAttributePath: z.string().default("email"),
      emailVerifiedAttributePath: z.string().default("email_verified || xms_edov"),
      pictureAttributePath: z.string().default("picture"),
      rolesAttributePath: z.string().default("(type(roles) == 'array' && roles) || `[\"member\"]`"),
      groupsAttributePath: z.string().default("(type(groups) == 'array' && groups) || `[]`"),
      allowedPath: z.string().default("email_verified == `true` || xms_edov == `true`"),
      syncRoles: z.boolean().default(true),
      syncGroups: z.boolean().default(true),
      codeVerifierCookieName: z.string().default("oidc_code_verifier"),
      stateCookieName: z.string().default("oidc_state"),
      nonceCookieName: z.string().default("oidc_nonce"),
    }),
    proxy: z.object({
      secret: z.string().default(""),
      secretHeader: z.string().default("X-Proxy-Secret"),
      headerUsername: z.string().default("X-Forwarded-User"),
      headerFullname: z.string().default("X-Forwarded-Preferred-Username"),
      headerEmail: z.string().default("X-Forwarded-Email"),
      headerPicture: z.string().default("X-Forwarded-Picture"),
      headerRoles: z.string().default("X-Forwarded-Roles"),
      headerGroups: z.string().default("X-Forwarded-Groups"),
      syncRoles: z.boolean().default(false),
      syncGroups: z.boolean().default(false),
      cacheTtlSec: z.number().default(30),
    }),
    session: z.object({
      cookieName: z.string().default("session"),
      durationSec: z.number().default(7 * 24 * 60 * 60), // 7 days
      maxDurationSec: z.number().default(30 * 24 * 60 * 60), // 30 days
    }),
    encryption: z.object({
      key: z.string().default(""),
      previousKey: z.string().default(""),
    }),
    branding: z.object({
      name: z.string().default("Capek"),
      logo: z.string().default(""),
      icon: z.string().default(""),
      primaryColor: z.string().default("sky"),
      neutralColor: z.string().default("zinc"),
      radius: z.string().default("0.125"),
    }),
    seed: z.object({
      config: z.string().default(""),
    }),
    allowedPrivateHosts: z.string().default(""),
    logLevel: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  },
});
