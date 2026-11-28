import jsLint from "@eslint/js";
import tsESLintPlugin from "@typescript-eslint/eslint-plugin";
import tsESLintParser from "@typescript-eslint/parser";
import globals from "globals";
import { defineConfig } from 'eslint/config';
import reactPlugin from "eslint-plugin-react";
import tsESLint from 'typescript-eslint';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const customeLintConfig = [
    {
        files: ["src/**/*", "webpack.config/*.js"],
        ignores: ["dist/", "node_modules/"],
        ...reactPlugin.configs.flat.recommended,
        languageOptions: {
            parser: tsESLintParser,
            ...reactPlugin.configs.flat.recommended.languageOptions,
            parserOptions: {
                tsconfigRootDir: __dirname,
                project: ["./tsconfig.json"],
            },
            globals: {
                ...globals.serviceworker,
                ...globals.browser,
            },
        },
        plugins: {
            "@typescript-eslint": tsESLintPlugin,
            react: reactPlugin,
        },
        rules: {
            ...reactPlugin.configs.recommended.rules,
            "@typescript-eslint/no-misused-promises": 0,
            "@typescript-eslint/require-await": 0,
            "@typescript-eslint/no-empty-function": 0,
            "@typescript-eslint/no-unsafe-return": 0,
            "@typescript-eslint/no-unused-vars": 0,
            "@typescript-eslint/no-unsafe-argument": 0,
            "@typescript-eslint/no-unsafe-call": 0,
            "@typescript-eslint/no-unsafe-assignment": 0,
            "@typescript-eslint/restrict-plus-operands": 0,
            "@typescript-eslint/no-unsafe-member-access": 0,
            "@typescript-eslint/restrict-template-expressions": 0,
            "@typescript-eslint/no-floating-promises": 0,
            "@typescript-eslint/no-explicit-any": 0,
            "@typescript-eslint/no-unused-expressions": 0,
        },
        "settings": {
            "react": {
                "version": "detect"
            }
        },
    },
    {
        files: ["webpack.config/*.js"],
        languageOptions: {
            globals: {
                ...globals.node,
            },
        },
    },
];

export default defineConfig(
    jsLint.configs.recommended,
    ...tsESLint.configs.recommended,
    ...customeLintConfig,
);