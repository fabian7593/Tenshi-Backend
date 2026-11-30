// ESLint of Tenshi: a few rules that catch real mistakes. It does not format the code (there is no
// formatter on purpose): it only checks what a reviewer would otherwise check by hand.
import tseslint from "typescript-eslint";

// What nothing inside tenshi/ (the framework) may import: the application lives in src/ and the
// framework never depends on it.
const APP_ALIASES = ["@index/*", "@modules/*", "@entity/*", "@data/*"];
const APP_IMPORT_MESSAGE = "tenshi/ is the framework: it never imports from src/ (the application).";
const RELATIVE_IMPORT_MESSAGE = "Import through the aliases (@TenshiJS/*, @index/*, @modules/*...), not with a relative path.";

export default tseslint.config(
    { ignores: ["build/**", "coverage/**", "node_modules/**", ".tmp-test/**", "client/**", "logs/**", "evals/**", "00_external_information/**", "**/*.js", "**/*.d.ts"] },
    {
        files: ["**/*.ts"],
        linterOptions: { reportUnusedDisableDirectives: "off" },
        languageOptions: { parser: tseslint.parser, parserOptions: { ecmaVersion: 2022, sourceType: "module" } },
        plugins: { "@typescript-eslint": tseslint.plugin },
        rules: {
            // No variables, functions or imports that nothing uses (a leading _ marks one on purpose)
            "@typescript-eslint/no-unused-vars": ["error", { args: "none", caughtErrors: "none", ignoreRestSiblings: true, varsIgnorePattern: "^_" }],
            "prefer-const": "error",
            "no-var": "error",
        },
    },
    {
        // The framework: aliases only, and nothing from the application
        files: ["tenshi/**/*.ts"],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    { group: APP_ALIASES, message: APP_IMPORT_MESSAGE },
                    { group: ["**/src/*", "**/src/**"], message: APP_IMPORT_MESSAGE },
                    { group: ["./*", "../*"], message: RELATIVE_IMPORT_MESSAGE },
                ],
            }],
        },
    },
    {
        // The application: aliases only
        files: ["src/**/*.ts"],
        rules: {
            "no-restricted-imports": ["error", { patterns: [{ group: ["./*", "../*"], message: RELATIVE_IMPORT_MESSAGE }] }],
        },
    },
    {
        // The entry points (the CLIs, the seeds and the server): their first import registers the
        // aliases, so that one import has to be a relative path.
        files: ["tenshi/cli/*.ts", "tenshi/seeds/*.ts", "src/server.ts"],
        rules: { "no-restricted-imports": "off" },
    },
);