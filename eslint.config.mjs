import js from "@eslint/js";
import tseslint from "typescript-eslint";
import unicorn from "eslint-plugin-unicorn";

/** @type {import('eslint').Linter.Config[]} */
export default [
  js.configs.recommended,
  ...tseslint.configs.recommended,
  unicorn.configs.recommended,
  {
    rules: {
      "max-lines": [
        "error",
        { max: 300, skipBlankLines: true, skipComments: true },
      ],
      complexity: ["error", { max: 20 }],
      "@typescript-eslint/no-unused-vars": "error",
      "@typescript-eslint/consistent-type-assertions": [
        "error",
        { assertionStyle: "never" },
      ],
      "unicorn/filename-case": [
        "error",
        {
          cases: {
            kebabCase: true,
            pascalCase: true,
            camelCase: true,
          },
          ignore: [/DB/i],
        },
      ],
      "unicorn/text-encoding-identifier-case": "off",
      "unicorn/prevent-abbreviations": "off",
      "unicorn/no-null": "off",
      "unicorn/catch-error-name": "off",
      "unicorn/prefer-global-this": "off",
      "unicorn/no-nested-ternary": "off",
    },
  },
  {
    files: ["**/*.test.ts", "**/*.test.tsx", "src/test-kit.ts"],
    rules: {
      // Tests often need structural stubs / narrowing casts; assertions are
      // acceptable here.
      "@typescript-eslint/consistent-type-assertions": "off",
    },
  },
  {
    // A browser check run from the CLI: Chrome DevTools Protocol replies are untyped JSON.
    files: ["scripts/panel-check/**"],
    rules: {
      "@typescript-eslint/consistent-type-assertions": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "unicorn/no-process-exit": "off",
    },
  },
  {
    // Copied from template: the @n6k.io/ui component set is cast to MDXComponents.
    files: ["src/render/mdx-components.tsx"],
    rules: { "@typescript-eslint/consistent-type-assertions": "off" },
  },
  {
    // Rollup/Vite hooks receive their plugin context as `this`.
    files: ["src/render/vite-plugin.ts"],
    rules: { "unicorn/no-this-outside-of-class": "off" },
  },
  {
    ignores: ["node_modules/", "dist/", "lib/"],
  },
];
