#!/usr/bin/env node
// Build check: the extension bundle must carry no instance host, no login and no private term.
//
//   node scripts/check-dist.mjs [--dist dist] [--env .env]
//
// Fails (exit 1) on, anywhere in the files of the dist folder:
//   - any https://<x>.church.tools host with x other than the placeholders xyz and example;
//   - the value of VITE_BASE_URL, VITE_USERNAME or VITE_PASSWORD from the local .env (if present; a generic VITE_USERNAME
//     such as "churchtools" is skipped, it occurs in library text);
//   - the fake marker of ct-utils (FAKE_MARKER): every fake ChurchTools carries it, so the demo mode (src/dev/) and any
//     other use of a fake must not be in a production bundle;
//   - any private term (see ../scripts/check-private.mjs).
// Values and terms are never printed, only which source matched. Without .env and terms (CI) only the built-in
// pattern runs ("CI mode"). Exit 2: usage error, or a dist folder
// that is missing, empty or has no index.html and .js file.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAKE_MARKER } from 'ct-utils/fake';
import { loadTerms } from '../../scripts/check-private.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ENV_VARS = ['VITE_BASE_URL', 'VITE_USERNAME', 'VITE_PASSWORD'];
// Values too short or too generic to tell a leak from library text (same words as check-private.mjs): not searched.
const GENERIC_WORDS = ['churchtools', 'ctradius', 'ct-radius', 'admin', 'test'];
const MIN_LENGTH = 4;
const PLACEHOLDERS = ['xyz', 'example'];
// A label is a whole run of [a-z0-9-]: the tail of a placeholder label is not a host of its own.
const HOST = new RegExp(
  `(?<![a-z0-9-])(?!(?:${PLACEHOLDERS.join('|')})\\.church\\.tools\\b)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.church\\.tools\\b`,
  'giu',
);

function parseArgs(argv) {
  const opts = { dist: resolve(here, '..', 'dist'), env: resolve(here, '..', '.env') };
  for (let i = 0; i < argv.length; i += 2) {
    if ((argv[i] === '--dist' || argv[i] === '--env') && argv[i + 1]) opts[argv[i].slice(2)] = resolve(argv[i + 1]);
    else throw new Error('usage: check-dist.mjs [--dist <dir>] [--env <file>]');
  }
  return opts;
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// KEY=value lines; surrounding quotes dropped; empty values ignored.
function readEnvValues(file) {
  if (!existsSync(file)) return null;
  const values = [];
  let skipped = 0;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(raw);
    if (!m || !ENV_VARS.includes(m[1])) continue;
    const value = m[2].replace(/^(["'])(.*)\1$/, '$2');
    if (!value) continue;
    if (m[1] === 'VITE_USERNAME' && (value.length < MIN_LENGTH || GENERIC_WORDS.includes(value.toLowerCase()))) skipped++;
    else values.push({ name: m[1], value });
  }
  if (skipped) process.stderr.write(`check-dist: skipped ${skipped} generic .env value(s)\n`);
  return values;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.dist) || !statSync(opts.dist).isDirectory()) {
    process.stderr.write('check-dist: dist folder not found\n');
    return 2;
  }
  const envValues = readEnvValues(opts.env);
  const { terms, skipped, sources } = loadTerms();
  if (skipped.length > 0) {
    process.stderr.write(`check-dist: warning: cannot read ${skipped.join(', ')}; those sources are NOT checked\n`);
  }
  if (envValues === null && sources === 0) process.stderr.write('CI mode: built-in patterns only\n');
  // Also catch a value that the bundler wrote JSON-escaped (a slash as \/).
  const needles = (envValues ?? []).map(({ name, value }) => ({
    label: `.env ${name}`,
    texts: [value, JSON.stringify(value).slice(1, -1)],
  }));
  const out = [];
  const files = walk(opts.dist);
  if (!files.some((f) => f === join(opts.dist, 'index.html')) || !files.some((f) => f.endsWith('.js'))) {
    process.stderr.write('check-dist: dist has no index.html or no .js file: nothing to check\n');
    return 2;
  }
  const rules = [
    ...needles.map((n) => ({ label: n.label, test: (s) => n.texts.some((x) => s.includes(x)) })),
    ...terms.map((e) => ({
      label: `${e.source} entry #${e.n}`,
      test: (s) => ((e.regex.lastIndex = 0), e.regex.test(s)),
    })),
  ];
  const hitsPath = (p) => rules.some((r) => r.test(p)) || ((HOST.lastIndex = 0), HOST.test(p));
  for (const file of files) {
    const text = readFileSync(file, 'latin1') + '\n' + readFileSync(file, 'utf8');
    const rel = relative(opts.dist, file);
    const shown = hitsPath(rel) ? '(path withheld)' : rel;
    HOST.lastIndex = 0;
    if (HOST.test(text)) out.push(`${shown}: contains a church.tools host other than the placeholders`);
    if (text.includes(FAKE_MARKER)) out.push(`${shown}: contains FAKE_MARKER (demo or fake code in the bundle)`);
    for (const r of rules) if (r.test(text)) out.push(`${shown}: matches ${r.label}`);
  }
  if (out.length > 0) {
    process.stdout.write(out.join('\n') + '\n');
    return 1;
  }
  return 0;
}

try {
  process.exitCode = main();
} catch (err) {
  // Never print an error message as such: it may quote a value.
  process.stderr.write(/^usage:/.test(err?.message) ? `${err.message}\n` : `check-dist: internal error (${err?.name})\n`);
  process.exitCode = 2;
}
