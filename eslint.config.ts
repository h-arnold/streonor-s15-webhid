import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import { configs as sonarjsConfigs } from 'eslint-plugin-sonarjs';
import unicorn from 'eslint-plugin-unicorn';
import tseslint from 'typescript-eslint';

const codeFiles = ['**/*.{js,mjs,cjs,ts,mts,cts}'];
const typescriptFiles = ['**/*.{ts,mts,cts}'];

export default defineConfig(
  globalIgnores(['dist/**', 'coverage/**', 'node_modules/**']),
  {
    files: codeFiles,
    extends: [
      js.configs.recommended,
      unicorn.configs.recommended,
      sonarjsConfigs.recommended,
    ],
  },
  {
    files: typescriptFiles,
    extends: tseslint.configs.strictTypeChecked,
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['dev/**/*.ts'],
    languageOptions: {
      globals: {
        document: 'readonly',
      },
    },
  },
  {
    files: ['tests/**/*.test.ts'],
    rules: {
      'sonarjs/no-empty-test-file': 'error',
    },
  },
);
