// Lints the page's JavaScript as the phones run it: bundle.py joins the parts of site/js in one scope, so a name
// declared in one part is used in others, and only the joined script tells an undefined or unused name.
// Errors are reported against the part and line they come from. Usage: node scripts/lint-js.js
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import js from '@eslint/js';
import { ESLint } from 'eslint';
import globals from 'globals';

const PARTS = 'site/js';
// what bundle.py puts before the first part
const HEADER_LINES = 2;

const config = [
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2022, sourceType: 'script', globals: globals.browser },
    rules: {
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
      // == null tests for null and undefined at once
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'error',
      'max-depth': ['error', 4],
    },
  },
];

function bundle() {
  const code = 'import sys; sys.path.insert(0, "scripts"); import bundle; sys.stdout.write(bundle.app_js("site"))';
  return execFileSync(process.env.PYTHON || 'python3', ['-c', code], { encoding: 'utf8' });
}

// [first line in the bundle, part name], in bundle order
function partStarts() {
  let line = HEADER_LINES + 1;
  return readdirSync(PARTS)
    .filter(name => name.endsWith('.js'))
    .sort()
    .map(name => {
      const start = [line, name];
      line += readFileSync(`${PARTS}/${name}`, 'utf8').split('\n').length - 1;
      return start;
    });
}

function where(line, starts) {
  const [first, name] = starts.filter(([start]) => start <= line).at(-1) || [1, 'bundle'];
  return `${PARTS}/${name}:${line - first + 1}`;
}

const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: config });
const [result] = await eslint.lintText(bundle());
const starts = partStarts();
for (const m of result.messages) {
  console.log(`${where(m.line, starts)}:${m.column}: ${m.message} (${m.ruleId})`);
}
if (result.messages.length) {
  console.log(`${result.messages.length} problems`);
  process.exit(1);
}
