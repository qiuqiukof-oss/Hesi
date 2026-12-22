/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// ESLint Flat Config — Backend Node.js (CommonJS)
// ============================================================
const globals = require('globals');

// Local, offline ESLint rules (no external plugin dependency).
const hesiPlugin = {
  rules: {
    'no-unsafe-html': require('./eslint-rules/no-unsafe-html'),
  },
};

// Baseline rules shared across the backend / kb-bridge-webui / frontend / test
// blocks. Centralized so a rule change is applied once, not copy-pasted 4×.
const SHARED_RULES = {
  'no-undef': 'error',
  'no-var': 'warn',
  'no-console': 'off',
};

module.exports = [
  {
    // Files to ignore
    ignores: [
      'node_modules/**',
      'public/bundle.js',
      'public/bundle.js.map',
      'public/bundle.p1.js',
      'public/**/*.min.js',
      'coverage/**',
      // Vendored / generated third-party assets — NOT project source.
      // The CDP browser profile ships bundled Chrome extensions (minified,
      // non-standard syntax) and vendor connectors ship prebuilt bundles that
      // reference plugin rules we do not install. Linting them is meaningless
      // and produces thousands of false positives / parse errors.
      'data/**',
      'vendor/**',
    ],
  },

  // ── Backend server code ──
  {
    files: [
      'server.js',
      'mcp-server.js',
      'bin/**/*.js',
      'cli-discovery.js',
      'preset-loader.js',
      'rate-limiter.js',
      'ring-buffer.js',
      'ws-handler.js',
      'routes/**/*.js',
      'ws/**/*.js',
      'plugins/**/*.js',
      'mcp/**/*.js',
      'lib/**/*.js',
      'plans/**/*.js',
      'scripts/**/*.js',
      // KB-Bridge 子系统（知识库桥引擎 + kb-pack CLI）：CommonJS + Node globals，
      // 与后端同一套规则（no-undef / 安全 exec 限制等）。
      'kb-bridge/**/*.js',
    ],
    languageOptions: {
      sourceType: 'commonjs',
      ecmaVersion: 2022,
      globals: {
        ...globals.node,
      },
    },
    rules: {
      ...SHARED_RULES,

      // Style: prefer modern JS
      'prefer-const': ['warn', { destructuring: 'all' }],
      'prefer-arrow-callback': 'warn',
      'prefer-template': 'warn',
      'object-shorthand': ['warn', 'always'],

      // Quality: catch common mistakes
      'no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        // P0.1-a：不再检查 catch 块中未使用的错误变量（如 `catch (e)` 未引用）。
        // 这类是低信号噪声；恢复 eslint 默认（caughtErrors: 'none'），降噪。
        caughtErrors: 'none',
      }],
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-unused-expressions': 'warn',
      'eqeqeq': ['warn', 'smart'],
      'no-constant-condition': 'warn',
      'no-duplicate-imports': 'warn',
      'no-promise-executor-return': 'warn',
      'no-self-compare': 'warn',

      // Security (complementary to P0 command-exec governance): forbid passing a
      // non-literal (variable / string-concat / template) to child_process.exec,
      // which runs its argument through a shell and is the classic command-
      // injection vector. Prefer execFile(base, argsArray) — no shell — or, for
      // the AI terminal, gate the string through evaluateAiExec() first. Existing
      // audited call sites carry an inline eslint-disable with justification.
      'no-restricted-syntax': ['error',
        {
          selector: "CallExpression[callee.name='exec'][arguments.0.type='Identifier']",
          message: 'Do not pass a variable to child_process.exec (shell injection risk). Use execFile(base, argsArray), or gate the command via evaluateAiExec() and add an inline eslint-disable with justification.',
        },
        {
          selector: "CallExpression[callee.name='exec'][arguments.0.type='BinaryExpression']",
          message: 'Do not build an exec() command via string concatenation (shell injection risk). Use execFile(base, argsArray) with separate arguments.',
        },
        {
          selector: "CallExpression[callee.name='exec'][arguments.0.type='TemplateLiteral']",
          message: 'Do not build an exec() command via a template literal (shell injection risk). Use execFile(base, argsArray) with separate arguments.',
        },
      ],

      // Console is used extensively for logging (no-console off via SHARED_RULES)
    },
  },

  // ── Build scripts (.mjs, ES modules) ──
  // These are .mjs ES modules (import/export) — they cannot be linted by the
  // commonjs backend block (which only matches *.js and would error on import).
  // Lint them as modules with the SAME child_process.exec security guard, which
  // previously silently did not apply to any of the 10 build scripts.
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      sourceType: 'module',
      ecmaVersion: 2022,
      globals: {
        ...globals.node,
      },
    },
    rules: {
      ...SHARED_RULES,
      'prefer-const': ['warn', { destructuring: 'all' }],
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      'no-restricted-syntax': ['error',
        {
          selector: "CallExpression[callee.name='exec'][arguments.0.type='Identifier']",
          message: 'Do not pass a variable to child_process.exec (shell injection risk). Use execFile(base, argsArray), or gate the command via evaluateAiExec() and add an inline eslint-disable with justification.',
        },
        {
          selector: "CallExpression[callee.name='exec'][arguments.0.type='BinaryExpression']",
          message: 'Do not build an exec() command via string concatenation (shell injection risk). Use execFile(base, argsArray) with separate arguments.',
        },
        {
          selector: "CallExpression[callee.name='exec'][arguments.0.type='TemplateLiteral']",
          message: 'Do not build an exec() command via a template literal (shell injection risk). Use execFile(base, argsArray) with separate arguments.',
        },
      ],
    },
  },

  // ── Backend files containing browser-context code ──
  // These modules define code that is serialized and executed *inside a browser*
  // via CDP (page.evaluate) or shipped as plugin UI panels. They legitimately
  // reference `document` / `window` / `navigator`, so they need browser globals
  // layered on top of the Node.js backend config above (flat-config merges).
  {
    files: [
      'routes/browser/**/*.js',
      'routes/ai-tools/builtin/web-fetch.js',
      'plugins/**/ui/**/*.js',
      'plugins/agnes-ai/web/**/*.js',
      'plugins/web-grounding/lib/**/*.js',
      'lib/hesigit/page.js',
    ],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
    plugins: { hesi: hesiPlugin },
    rules: {
      // H3: CDP-injected / plugin-UI code runs in the browser too — same XSS guard.
      'hesi/no-unsafe-html': 'warn',
    },
  },

  // ── KB-Bridge web UI (browser ESM, served statically) ──
  // The webui is plain browser code (document / window globals, ES modules),
  // NOT Node backend — it must not inherit the commonjs + node-globals rule set.
  {
    files: ['kb-bridge/webui/src/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      ecmaVersion: 2022,
      globals: {
        ...globals.browser,
        window: 'readonly',
        document: 'readonly',
      },
    },
    plugins: { hesi: hesiPlugin },
    rules: {
      ...SHARED_RULES,
      'prefer-const': ['warn', { destructuring: 'all' }],
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      'prefer-template': 'warn',
      'hesi/no-unsafe-html': 'warn',
    },
  },

  // ── Frontend code (ES modules) ──
  {
    files: ['public/**/*.js'],
    ignores: [
      'public/bundle.js',
      'public/bundle.js.map',
      'public/bundle.p1.js',
      'public/**/*.min.js',
      // Generated build artifacts (esbuild output). Linting minified bundles
      // is meaningless and produces thousands of false positives.
      'public/lazy-chunks/**',
    ],
    languageOptions: {
      sourceType: 'module',
      ecmaVersion: 2022,
      globals: {
        ...globals.browser,
        window: 'readonly',
        document: 'readonly',
        QCLI: 'writable',
        // Injected as a window global by workspace.html's module script
        // (from public/escape.js — the single source of truth). Classic
        // <script> files (e.g. workspace.js) rely on it as a global.
        escapeHtml: 'readonly',
      },
    },
    plugins: { hesi: hesiPlugin },
    rules: {
      ...SHARED_RULES,
      'prefer-const': ['warn', { destructuring: 'all' }],
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      'eqeqeq': ['warn', 'smart'],
      // H3 structural XSS defense: catch un-escaped dynamic HTML assignment.
      // Shipped as `warn` (not `error`) so it surfaces pre-existing XSS-prone
      // sites without breaking lint/CI. Promote to `error` after the flagged
      // sites are remediated.
      'hesi/no-unsafe-html': 'warn',
    },
  },

  // ── Test files (stricter about dependencies) ──
  {
    files: ['test/**/*.js'],
    languageOptions: {
      sourceType: 'commonjs',
      ecmaVersion: 2022,
      globals: {
        ...globals.node,
        describe: 'readonly',
        it: 'readonly',
        test: 'readonly',
        before: 'readonly',
        after: 'readonly',
        beforeEach: 'readonly',
        afterEach: 'readonly',
      },
    },
    rules: {
      ...SHARED_RULES,
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      'prefer-const': 'warn',
    },
  },
];
