// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/coverage/**', '**/node_modules/**', '.dev/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    // The dev fake identity must never reach the production entry (CLAUDE.md, PLAN step 1.2d),
    // and only src/git/ (safeGit), quick-open and the tailscale status reader may spawn processes.
    files: ['packages/server/src/**/*.ts'],
    ignores: [
      'packages/server/src/dev/**',
      'packages/server/src/git/**',
      'packages/server/src/fs/quick-open.ts',
      'packages/server/src/system/tailscale.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [{ group: ['**/dev', '**/dev/**'], message: 'src/dev/ is dev-only.' }],
          paths: [
            { name: 'child_process', message: 'Spawn git only through src/git/safe-git.ts.' },
            { name: 'node:child_process', message: 'Spawn git only through src/git/safe-git.ts.' },
          ],
        },
      ],
    },
  },
  {
    files: [
      'packages/server/src/git/**/*.ts',
      'packages/server/src/fs/quick-open.ts',
      'packages/server/src/system/tailscale.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['**/dev', '**/dev/**'], message: 'src/dev/ is dev-only.' }] },
      ],
    },
  },
  {
    files: ['packages/web/src/**/*.{ts,tsx}', 'packages/web/test/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: { globals: { ...globals.browser } },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
  },
  prettier,
);
