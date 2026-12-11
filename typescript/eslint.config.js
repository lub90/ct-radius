// ESLint for the server part (issue #6): the recommended rules of ESLint and typescript-eslint. `any` is an error in
// src/ and allowed in tests (mocks and fixtures).
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  { ignores: ["dist/**", "coverage/**", "node_modules/**", "tests/contract/.cache/**"] },
  js.configs.recommended,
  tseslint.configs.recommended,
  { languageOptions: { globals: { ...globals.node } } },
  {
    rules: {
      // Off on purpose: ct-radius rethrows ChurchTools, backend and key errors WITHOUT the original as `cause`, because
      // a cause can carry the login token, request headers or a passphrase (docs/security/leak-sweep.md).
      "preserve-caught-error": "off",
      // `const { omitted, ...rest } = x` drops a key; `_name` marks an argument kept for the signature.
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true, argsIgnorePattern: "^_" }],
      // A server's request handler refers to the instance that is created after the server: `let x; ... x = new X()`.
      "prefer-const": ["error", { ignoreReadBeforeAssign: true }],
    },
  },
  {
    files: ["tests/**"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
);
