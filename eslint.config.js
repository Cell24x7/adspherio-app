import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/.turbo/**',
      '**/node_modules/**',
      'e2e/report/**',
      'e2e/results/**',
    ],
  },

  js.configs.recommended,

  // TypeScript (type-aware)
  {
    files: ['**/*.{ts,tsx}'],
    extends: [...tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },

  // Rules for all code
  {
    rules: {
      'no-console': 'warn',
      eqeqeq: ['error', 'always'],
    },
  },

  // Browser code
  {
    files: ['apps/web/**/*.{ts,tsx}', 'packages/ad-tag/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
  },

  // React (web only)
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
  // Shared UI modules export hooks and helpers next to their components on purpose (shadcn style).
  // Hot reload falls back to a full page reload for these files, which is fine.
  {
    files: [
      'apps/web/src/components/ui/**/*.tsx',
      'apps/web/src/app/**/*.tsx',
      'apps/web/src/layouts/**/*.tsx',
      'apps/web/src/features/**/*.tsx',
    ],
    rules: { 'react-refresh/only-export-components': 'off' },
  },

  // Node code
  {
    files: ['apps/api/**/*.{ts,tsx}', 'scripts/**/*.{js,mjs}', '*.{js,mjs}', '**/*.config.ts'],
    languageOptions: { globals: { ...globals.node } },
  },

  // Only apps/api/src/config/env.ts may read process.env
  {
    files: ['apps/api/src/**/*.{ts,tsx}'],
    ignores: ['apps/api/src/config/env.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'process',
          property: 'env',
          message: 'Import { env } from "@/config/env" instead.',
        },
      ],
    },
  },

  // Tests: HTTP response bodies (supertest) are untyped
  {
    files: ['**/test/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
    },
  },

  // Scripts may print to the console
  {
    files: ['scripts/**/*.{js,mjs}'],
    rules: { 'no-console': 'off' },
  },

  prettier,
);
