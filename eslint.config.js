import eslint from "@eslint/js";
import prettierConfig from "eslint-config-prettier";
import pluginBetterTailwindcss from "eslint-plugin-better-tailwindcss";
import { getDefaultSelectors } from "eslint-plugin-better-tailwindcss/defaults";
import pluginVue from "eslint-plugin-vue";
import { globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

import withNuxt from "./.nuxt/eslint.config.mjs";
import selection from "./.nuxt/features/selection.json" with { type: "json" };
import commentWidthRule from "./tools/eslint-rules/comment-width.js";
import constantCaseRule from "./tools/eslint-rules/constant-case.js";
import filenameCaseRule from "./tools/eslint-rules/filename-case.js";
import wrappedArrowBodyRule from "./tools/eslint-rules/wrapped-arrow-body.js";

const virtualModulePatterns = [
  {
    regex: "^#(?!components$|layers/|features/)",
    message: "Import from the source package instead of a Nuxt virtual module.",
  },
];

const layerImportPatterns = [
  {
    regex: "^(~~?|@@?)(/|$)",
    message: "Import files of a layer through its #layers/<name>/ alias.",
  },
  {
    regex: "^\\.\\./",
    message: "Import files of a layer through its #layers/<name>/ alias.",
  },
];

export default withNuxt(
  {
    plugins: {
      "better-tailwindcss": pluginBetterTailwindcss,
      local: {
        rules: {
          "comment-width": commentWidthRule,
          "constant-case": constantCaseRule,
          "filename-case": filenameCaseRule,
          "wrapped-arrow-body": wrappedArrowBodyRule,
        },
      },
    },
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      parserOptions: {
        parser: "@typescript-eslint/parser",
        extraFileExtensions: [".vue"],
        projectService: true,
      },
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    settings: {
      features: selection.enabled,
      "better-tailwindcss": {
        entryPoint: "./features/core/app/assets/css/main.css",
        selectors: [
          ...getDefaultSelectors(),
          { kind: "attribute", name: "^v-bind:ui$", match: [{ type: "objectValues" }] },
        ],
      },
    },
    rules: {
      curly: ["error", "all"],
      eqeqeq: ["error", "smart"],
      "func-style": ["error", "expression"],
      "logical-assignment-operators": ["error", "always"],
      "no-console": [
        "error",
        {
          allow: ["trace", "debug", "info", "warn", "error"],
        },
      ],
      "no-else-return": ["error", { allowElseIf: false }],
      "no-implicit-coercion": "error",
      "no-lonely-if": "error",
      "no-restricted-imports": [
        "error",
        {
          patterns: virtualModulePatterns,
        },
      ],
      "no-shadow": [
        "error",
        {
          builtinGlobals: false,
          hoist: "all",
        },
      ],
      "no-useless-concat": "error",
      "no-useless-rename": "error",
      "object-shorthand": "error",
      "operator-assignment": "error",
      "prefer-arrow-callback": "error",
      "prefer-object-spread": "error",
      "prefer-template": "error",
      "preserve-caught-error": "off",
      "@typescript-eslint/consistent-type-exports": "error",
      "@typescript-eslint/method-signature-style": "error",
      "@typescript-eslint/no-empty-function": [
        "error",
        {
          allow: ["private-constructors"],
        },
      ],
      "@typescript-eslint/no-import-type-side-effects": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/prefer-readonly": "error",
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        {
          considerDefaultExhaustiveForUnions: true,
        },
      ],
      "better-tailwindcss/enforce-canonical-classes": "error",
      "better-tailwindcss/enforce-consistent-important-position": "error",
      "better-tailwindcss/no-concatenated-classes": "error",
      "better-tailwindcss/no-conflicting-classes": "error",
      "better-tailwindcss/no-deprecated-classes": "error",
      "better-tailwindcss/no-unknown-classes": ["error", { ignore: ["markdown-body"] }],
      "local/comment-width": ["error", { maxLength: 120 }],
      "local/constant-case": "error",
      "local/filename-case": "error",
      "local/wrapped-arrow-body": "error",
      "vue/attributes-order": [
        "error",
        {
          alphabetical: true,
          sortLineLength: true,
        },
      ],
      "vue/block-lang": ["error", { script: { lang: "ts" } }],
      "vue/block-order": [
        "error",
        {
          order: [["script", "template"], "style"],
        },
      ],
      "vue/component-api-style": ["error", ["script-setup"]],
      "vue/define-emits-declaration": ["error", "type-based"],
      "vue/define-macros-order": [
        "error",
        {
          order: ["defineProps", "defineEmits"],
        },
      ],
      "vue/define-props-declaration": ["error", "type-based"],
      "vue/html-button-has-type": "error",
      "vue/no-undef-components": "error",
      "vue/no-unused-properties": "error",
      "vue/no-unused-refs": "error",
      "vue/no-useless-v-bind": "error",
      "vue/require-typed-ref": "error",
    },
  },
  {
    files: ["features/**/*.ts", "features/**/*.vue"],
    rules: {
      "@typescript-eslint/explicit-function-return-type": ["error", { allowExpressions: true }],
      "no-restricted-imports": ["error", { patterns: [...virtualModulePatterns, ...layerImportPatterns] }],
    },
  },
  {
    files: ["features/core/**/*.ts", "features/core/**/*.vue"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^#(?!components$|layers/core/|features/)",
              message: "The core layer can only import from itself and the generated feature registries.",
            },
            ...layerImportPatterns,
          ],
        },
      ],
    },
  },
  {
    files: ["features/*/server/trpc/**/*.ts", "features/*/server/api/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.name='useDb']",
          message: "Scope request database access with withUserTransaction.",
        },
        {
          selector: "ImportSpecifier[imported.name=/^(actionAccess|hasAccess|isGrantee)$/]",
          message:
            "Ask the policies with resourceAccess() or resourceAccessFilter() instead of repeating part of a rule.",
        },
      ],
    },
  },
  {
    // The messages of a locale give their type to the other locales
    files: ["features/*/i18n/locales/*.ts"],
    rules: {
      "@typescript-eslint/explicit-function-return-type": "off",
    },
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    ...tseslint.configs.disableTypeChecked,
  },
  globalIgnores([
    "node_modules/**",
    ".cache/**",
    ".data/**",
    ".nitro/**",
    ".nuxt/**",
    ".output/**",
    "dist/**",
    // Excluded features are not part of the TypeScript projects
    ...selection.excluded.map((name) => `features/${name}/**`),
    ...selection.excludedFiles,
  ]),
).prepend(
  eslint.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  pluginVue.configs["flat/recommended"],
  prettierConfig,
);
