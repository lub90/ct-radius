#!/usr/bin/env node
// Privacy check for commits (run by .githooks/pre-commit and CI).
//
//   node scripts/check-private.mjs --staged         lines added in the staged diff (the hook)
//   node scripts/check-private.mjs --range A..B     lines added by every commit in the range
//   node scripts/check-private.mjs --all            lines added by every commit in the history of HEAD
//
// Forbidden terms come from local files outside this repository and are NEVER printed:
//   1. the block list $CT_PRIVATE_TERMS, else $CT_PASS_STORE_DIR/.private-terms (default dir ../ct-pass-store);
//   2. the host of every https:// value in $CT_PASS_STORE_DIR/backend/phpunit.xml;
//   3. the strings named username, firstName, lastName or email in the JSON files of
//      $CT_FIXTURES_DIR (default $CT_PASS_STORE_DIR/backend/tests/Contract/fixtures).
// Built in: any *.church.tools host whose instance label is not an allowed one (xyz, example, www, forum, your).
// A hit prints "<file>:<line>: matches <source> entry #<n>" (exit 1). Exit 2: usage or git error, or, in --staged
// mode, a source that can't be read (CT_PRIVATE_CHECK=skip turns that into a warning). In --all/--range mode
// without any source (CI) only the built-in pattern runs.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEPARATORS = '[\\s._-]';
const GENERIC_WORDS = ['churchtools', 'ctradius', 'ct-radius', 'admin', 'test'];
const MIN_FIXTURE_LENGTH = 4;
const FIXTURE_FIELDS = new Set(['username', 'firstName', 'lastName', 'email']);

class UsageError extends Error {}

function usage(message) {
  throw new UsageError(message);
}

function parseArgs(argv) {
  if (argv.length === 1 && argv[0] === '--staged') return { mode: 'staged' };
  if (argv.length === 1 && argv[0] === '--all') return { mode: 'all' };
  if (argv.length === 2 && argv[0] === '--range' && argv[1] && !argv[1].startsWith('-')) {
    return { mode: 'range', range: argv[1] };
  }
  return usage('usage: check-private.mjs --staged | --range <A..B> | --all');
}

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    let i = 0;
    while (args[i] === '-c') i += 2;
    return usage(`check-private: git ${args[i]} failed`);
  }
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------------------------------------------
// Terms

// Runs of space, dot, hyphen and underscore inside a term match each other or nothing: "ab cd" matches "AB-cd".
function termPattern(term) {
  const parts = term.split(new RegExp(`${SEPARATORS}+`)).filter(Boolean);
  return parts.map(escapeRegExp).join(`${SEPARATORS}*`);
}

// Glob on the repo-relative path: "*" and "?" stay within one segment, "**" crosses segments.
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') {
        i++;
        re += '(?:.*/)?';
      } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += escapeRegExp(c);
  }
  return new RegExp(`^${re}$`);
}

function decodeXml(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function readBlockList(file, entries) {
  readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .forEach((raw, i) => {
      let line = raw.trim();
      if (!line || line.startsWith('#')) return;
      let allow = [];
      const exception = /\s*##\s*allow:(.*)$/i.exec(line);
      if (exception) {
        allow = exception[1]
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean)
          .map(globToRegExp);
        line = line.slice(0, exception.index).trim();
      }
      const pattern = termPattern(line);
      if (pattern) entries.push({ source: 'block list', n: i + 1, pattern, allow });
    });
}

function readPhpunit(file, entries) {
  let n = 0;
  for (const tag of readFileSync(file, 'utf8').matchAll(/<env\b([^>]*)>/g)) {
    const value = /\bvalue\s*=\s*"([^"]*)"/.exec(tag[1]) || /\bvalue\s*=\s*'([^']*)'/.exec(tag[1]);
    if (!value) continue;
    const text = decodeXml(value[1]).trim();
    if (!/^https:\/\//i.test(text)) continue;
    let host;
    try {
      host = new URL(text).hostname;
    } catch {
      continue;
    }
    if (host) entries.push({ source: 'phpunit host', n: ++n, pattern: escapeRegExp(host), allow: [] });
  }
}

// Returns the number of skipped generic values.
function readFixtures(dir, entries) {
  let n = 0;
  let skipped = 0;
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const data = JSON.parse(readFileSync(join(dir, name), 'utf8')); // the parser's message may quote content: caller hides it
    const walk = (v, key) => {
      if (Array.isArray(v)) v.forEach((x) => walk(x, key));
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
      else if (typeof v === 'string' && FIXTURE_FIELDS.has(key)) {
        const value = v.trim();
        if (value.length < MIN_FIXTURE_LENGTH || GENERIC_WORDS.includes(value.toLowerCase())) skipped++;
        else entries.push({ source: 'fixture', n: ++n, pattern: escapeRegExp(value), allow: [] });
      }
    };
    walk(data, undefined);
  }
  return skipped;
}

// Instance labels that may appear in docs and tests: xyz, example and your are placeholders; www and forum are
// public ChurchTools sites. Only the bare host counts: a deeper subdomain or a longer domain is still flagged.
const ALLOWED_HOST_LABELS = ['xyz', 'example', 'www', 'forum', 'your'];
const BUILTIN = {
  source: 'built-in pattern',
  n: 1,
  // any <label>.church.tools host except the allowed labels
  pattern: `\\b(?!(?<![a-z0-9-]\\.)(?:${ALLOWED_HOST_LABELS.join('|')})\\.church\\.tools\\b(?![.-]?[a-z0-9]))[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.church\\.tools\\b`,
  allow: [],
};

// Loads every source. `unreadable` names the sources that can't be read (never their content).
function loadEntries(root, env) {
  const entries = [];
  const notes = [];
  const unreadable = [];
  let found = 0;
  const storeDir = resolve(root, env.CT_PASS_STORE_DIR || '../ct-pass-store');
  const termsFile = env.CT_PRIVATE_TERMS || join(storeDir, '.private-terms');
  const phpunit = join(storeDir, 'backend', 'phpunit.xml');
  const fixtures = env.CT_FIXTURES_DIR || join(storeDir, 'backend', 'tests', 'Contract', 'fixtures');
  const sources = [
    ['block list (.private-terms)', termsFile, readBlockList],
    ['phpunit.xml', phpunit, readPhpunit],
    [
      'contract fixtures',
      fixtures,
      (dir, list) => {
        notes.push(`check-private: skipped ${readFixtures(dir, list)} generic fixture terms`);
      },
    ],
  ];
  for (const [label, path, read] of sources) {
    if (!existsSync(path)) {
      unreadable.push(label);
      continue;
    }
    try {
      const before = entries.length;
      read(path, entries);
      found++;
      if (entries.length === before) notes.push(`check-private: note: ${label} yields no terms`);
    } catch {
      unreadable.push(label); // no message: it could quote a value
    }
  }
  entries.push(BUILTIN);
  for (const e of entries) e.regex = new RegExp(e.pattern, 'giu');
  return { entries, notes, unreadable, found };
}

// ---------------------------------------------------------------------------------------------------------------
// Matching

function checker(entries, report) {
  const pathHit = new Set();
  const matches = (e, text) => {
    e.regex.lastIndex = 0;
    return e.regex.test(text);
  };
  const withheld = new Map();
  // A file name that itself matches a term must not be printed in line reports.
  const shown = (file) => {
    if (!withheld.has(file)) withheld.set(file, entries.some((e) => matches(e, file)));
    return withheld.get(file) ? '(path withheld)' : file;
  };
  return {
    line(file, lineNo, text, suffix) {
      for (const e of entries) {
        if (e.allow.some((g) => g.test(file))) continue;
        if (matches(e, text)) report(`${shown(file)}:${lineNo}: matches ${e.source} entry #${e.n}${suffix}`);
      }
    },
    path(file, suffix) {
      for (const e of entries) {
        if (e.allow.some((g) => g.test(file))) continue;
        const key = `${file}\0${e.source}#${e.n}${suffix}`;
        if (matches(e, file) && !pathHit.has(key)) {
          pathHit.add(key);
          report(`(path withheld): file path matches ${e.source} entry #${e.n}${suffix}`);
        }
      }
    },
  };
}

function unquotePath(p) {
  if (!p.startsWith('"')) return p;
  const bytes = [];
  const s = p.slice(1, -1);
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '\\') {
      bytes.push(...Buffer.from(s[i]));
      continue;
    }
    const c = s[++i];
    if (/[0-7]/.test(c)) {
      bytes.push(parseInt(s.slice(i, i + 3), 8));
      i += 2;
    } else bytes.push({ n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11 }[c] ?? c.charCodeAt(0));
  }
  return Buffer.from(bytes).toString('utf8');
}

const COMMIT_MARK = '\u0001commit ';

// The path of a "diff --git a/<p> b/<p>" header (the same path twice under --no-renames), or of a "diff --cc <p>"
// header. Empty and binary files have no "+++" line, so their path comes only from here.
function headerPath(line) {
  const combined = /^diff --(?:cc|combined) (.*)$/.exec(line);
  if (combined) return unquotePath(combined[1]);
  const rest = line.slice('diff --git '.length);
  const half = (rest.length - 1) / 2;
  return Number.isInteger(half) ? unquotePath(rest.slice(half + 1)).replace(/^b\//, '') : null;
}

// Walks a unified diff (-U0) and checks the path and every added line. Merge commits come as combined diffs
// (--cc): only lines added against every parent are the merge's own, the others are checked in their parent.
// The path is checked once per file and commit, from its header, unless the file is deleted.
function checkDiff(diff, check) {
  let file = null;
  let lineNo = 0;
  let inHunk = false;
  let parents = 1;
  let suffix = '';
  let pendingPath = null;
  const flushPath = () => {
    if (pendingPath !== null) check.path(pendingPath, suffix);
    pendingPath = null;
  };
  for (const line of diff.split('\n')) {
    if (line.startsWith(COMMIT_MARK)) {
      flushPath();
      suffix = ` (commit ${line.slice(COMMIT_MARK.length).trim()})`;
      inHunk = false;
      file = null;
    } else if (/^diff --(?:git|cc|combined) /.test(line)) {
      flushPath();
      inHunk = false;
      file = null;
      pendingPath = headerPath(line);
    } else if (!inHunk && line.startsWith('deleted file mode ')) {
      pendingPath = null; // removing a path is fine
    } else if (!inHunk && line.startsWith('+++ ')) {
      const p = line.slice(4).replace(/\t$/, '');
      file = p === '/dev/null' ? null : unquotePath(p).replace(/^b\//, '');
      if (pendingPath === null && file) check.path(file, suffix);
      flushPath();
    } else if (/^@@+ /.test(line)) {
      flushPath();
      const m = /^(@@+) (?:-\d+(?:,\d+)? )+\+(\d+)(?:,\d+)? \1/.exec(line);
      parents = m ? m[1].length - 1 : 1;
      lineNo = m ? Number(m[2]) : 0;
      inHunk = true;
    } else if (inHunk) {
      const columns = line.slice(0, parents);
      if (columns.length < parents || /[^ +-]/.test(columns) || columns.includes('-')) continue;
      if (file && columns === '+'.repeat(parents)) check.line(file, lineNo, line.slice(parents), suffix);
      lineNo++;
    }
  }
  flushPath();
}

const DIFF_OPTS = ['-c', 'core.quotePath=true', '-c', 'diff.noprefix=false'];
const DIFF_FLAGS = ['-U0', '--no-color', '--no-ext-diff', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/'];

function history(root, range) {
  return git([...DIFF_OPTS, 'log', '--reverse', '-p', '--cc', ...DIFF_FLAGS, `--format=${COMMIT_MARK}%h`, range, '--'], root);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const env = process.env;
  const root = git(['rev-parse', '--show-toplevel'], process.cwd()).trim();
  const { entries, notes, unreadable, found } = loadEntries(root, env);
  for (const note of notes) process.stderr.write(`${note}\n`);

  if (unreadable.length > 0) {
    const list = unreadable.join(', ');
    if (opts.mode !== 'staged') {
      process.stderr.write(`check-private: warning: cannot read ${list}; those sources are NOT checked\n`);
    } else if (env.CT_PRIVATE_CHECK === 'skip') {
      process.stderr.write(`check-private: warning: cannot read ${list}; those sources are NOT checked (CT_PRIVATE_CHECK=skip)\n`);
    } else {
      process.stderr.write(
        `check-private: cannot read ${list}. Set CT_PASS_STORE_DIR / CT_PRIVATE_TERMS to the private sources, or set CT_PRIVATE_CHECK=skip to check only the built-in pattern.\n`,
      );
      return 2;
    }
  }
  if (found === 0) {
    process.stderr.write('check-private: no private term sources found; only the built-in patterns are checked\n');
  }

  const out = [];
  const check = checker(entries, (msg) => out.push(msg));
  if (opts.mode === 'staged') {
    checkDiff(git([...DIFF_OPTS, 'diff', '--cached', ...DIFF_FLAGS], root), check);
  } else {
    const range = opts.mode === 'all' ? 'HEAD' : opts.range;
    git(['rev-list', '--quiet', range, '--'], root); // a bad revision must not look like "no hits"
    checkDiff(history(root, range), check);
  }
  if (out.length > 0) {
    process.stdout.write(out.join('\n') + '\n');
    return 1;
  }
  return 0;
}

// The private terms for other checks (extension/scripts/check-dist.mjs). `terms` are entries
// {source, n, pattern, regex} without the built-in pattern; `skipped` names the unreadable sources (never their
// content); `sources` counts the readable ones. Reads the same files as the CLI, relative to this repository.
export function loadTerms(env = process.env) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const { entries, unreadable, found } = loadEntries(root, env);
  return { terms: entries.filter((e) => e !== BUILTIN), skipped: unreadable, sources: found };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (err) {
    // Never print an error message as such: it may quote a value.
    process.stderr.write(err instanceof UsageError ? `${err.message}\n` : `check-private: internal error (${err?.name})\n`);
    process.exitCode = 2;
  }
}
