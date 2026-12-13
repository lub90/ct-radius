// Tests of the pre-commit privacy check (scripts/check-private.mjs). Run: node --test scripts/check-private.test.mjs
//
// Every term, host and name below is INVENTED. Temp directories only; the real term sources are never read here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir, devNull } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-private.mjs');

const baseEnv = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' };
for (const k of ['CT_PRIVATE_TERMS', 'CT_PASS_STORE_DIR', 'CT_CONTRACT_CONFIG', 'CT_PRIVATE_CHECK']) delete baseEnv[k];
const gitEnv = {
  ...baseEnv,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.test',
};

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' });
}

function write(dir, path, content) {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function tmp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeRepo(t) {
  const repo = tmp(t, 'check-private-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  return repo;
}

// A pass-store directory with the block list and, beside it, a contract.local.json; each part is optional.
function makeStore(t, { terms, contract }) {
  const dir = tmp(t, 'check-private-store-');
  if (terms !== undefined) write(dir, '.private-terms', terms);
  if (contract !== undefined) write(dir, 'contract.local.json', JSON.stringify(contract));
  return dir;
}

// The store's contract.local.json is passed as CT_CONTRACT_CONFIG (the repo root's own default never exists here).
function run(repo, args, env = {}) {
  const full = { ...baseEnv, ...env };
  if (full.CT_PASS_STORE_DIR && full.CT_CONTRACT_CONFIG === undefined) full.CT_CONTRACT_CONFIG = join(full.CT_PASS_STORE_DIR, 'contract.local.json');
  const r = spawnSync('node', [SCRIPT, ...args], { cwd: repo, env: full, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}

function commitFile(repo, path, content) {
  write(repo, path, content);
  git(repo, 'add', path);
  git(repo, 'commit', '-q', '-m', 'x');
}

test('hit is reported with entry number, not the term', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, { terms: '# comment\nzebraquill\n', contract: {} });
  write(repo, 'notes.txt', 'one\nsee zebraquill here\n');
  git(repo, 'add', 'notes.txt');
  const r = run(repo, ['--staged'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 1);
  assert.match(r.out, /^notes\.txt:2: matches block list entry #2$/m);
  assert.doesNotMatch(r.all, /zebraquill/i);
});

test('spaced/dotted variants match', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, { terms: 'zebra quill\n', contract: {} });
  write(repo, 'a.txt', 'Zebra.Quill\nzebra_quill\nZEBRA-QUILL\nzebraquill\nzebra  quill\nzebra quilt\n');
  git(repo, 'add', 'a.txt');
  const r = run(repo, ['--staged'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 1);
  assert.deepEqual(
    r.out.trim().split('\n').map((l) => l.split(': ')[0]),
    ['a.txt:1', 'a.txt:2', 'a.txt:3', 'a.txt:4', 'a.txt:5'],
  );
});

test('allow glob suppresses a hit in a matching path only', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, { terms: 'zebraquill ## allow: LICENSE, docs/**\n', contract: {} });
  write(repo, 'LICENSE', 'zebraquill\n');
  write(repo, 'docs/deep/a.md', 'zebraquill\n');
  write(repo, 'src/a.txt', 'zebraquill\n');
  git(repo, 'add', '.');
  const r = run(repo, ['--staged'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 1);
  assert.equal(r.out.trim(), 'src/a.txt:1: matches block list entry #1');
});

test('contract person "churchtools" is skipped and counted', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, {
    terms: '',
    contract: { normals: [{ username: 'ChurchTools', firstName: 'Bo' }], operator: { email: 'admin' } },
  });
  write(repo, 'a.txt', 'login as churchtools, admin, Bo\n');
  git(repo, 'add', 'a.txt');
  const r = run(repo, ['--staged'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 0);
  assert.match(r.all, /skipped 3 generic contract terms/);
});

test('contract persons become terms', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, {
    terms: '',
    contract: {
      operator: { firstName: 'Zebrafant', token: 'ignoredvalue' },
      normals: [{ username: 'quillmeyer' }, { username: 'test' }],
      admin: { username: 'admin' },
    },
  });
  write(repo, 'a.txt', 'Quillmeyer\nzebrafant\nignoredvalue, test, admin\n');
  git(repo, 'add', 'a.txt');
  const r = run(repo, ['--staged'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 1);
  assert.match(r.out, /^a\.txt:1: matches contract person entry #\d$/m);
  assert.match(r.out, /^a\.txt:2: matches contract person entry #\d$/m);
  assert.doesNotMatch(r.out, /a\.txt:3/);
  assert.match(r.all, /skipped 2 generic contract terms/);
  assert.doesNotMatch(r.all, /quillmeyer|zebrafant/i);
});

test('contract host becomes a term', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, {
    terms: '',
    contract: { apiUrl: 'https://inventedhost.example.test/api', serviceToken: 'plainvalue' },
  });
  write(repo, 'a.txt', 'url: inventedhost.example.test\nplainvalue\n');
  git(repo, 'add', 'a.txt');
  const r = run(repo, ['--staged'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 1);
  assert.match(r.out, /^a\.txt:1: matches contract host entry #1$/m);
  assert.doesNotMatch(r.out, /a\.txt:2/);
  assert.doesNotMatch(r.all, /inventedhost/);
});

test('--staged with unreadable sources exits 2', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, {});
  write(repo, 'a.txt', 'x\n');
  git(repo, 'add', 'a.txt');
  const r = run(repo, ['--staged'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 2);
  assert.match(r.err, /CT_PRIVATE_CHECK=skip/);
});

test('--staged with only the contract file missing exits 2', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, { terms: 'zebraquill\n' });
  write(repo, 'a.txt', 'x\n');
  git(repo, 'add', 'a.txt');
  const r = run(repo, ['--staged'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 2);
  assert.match(r.err, /contract\.local\.json/);
  assert.equal(run(repo, ['--staged'], { CT_PASS_STORE_DIR: store, CT_PRIVATE_CHECK: 'skip' }).code, 0);
});

test('an unparsable contract file is unreadable, its content never shown', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, { terms: 'zebraquill\n' });
  write(store, 'contract.local.json', '{"serviceToken": "zzsecretzz",');
  write(repo, 'a.txt', 'x\n');
  git(repo, 'add', 'a.txt');
  const r = run(repo, ['--staged'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 2);
  assert.doesNotMatch(r.all, /zzsecretzz/);
});

test('CT_PRIVATE_CHECK=skip exits 0 with a warning', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, {});
  write(repo, 'a.txt', 'x\n');
  git(repo, 'add', 'a.txt');
  const r = run(repo, ['--staged'], { CT_PASS_STORE_DIR: store, CT_PRIVATE_CHECK: 'skip' });
  assert.equal(r.code, 0);
  assert.match(r.err, /warning/i);
});

// Built from parts so this file doesn't contain the offending host itself.
const BAD_HOST = ['foo', 'church', 'tools'].join('.');

test('CI mode flags a non-placeholder church.tools host and accepts xyz and example', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, {});
  commitFile(repo, 'ok.md', 'see https://xyz.church.tools/, https://example.church.tools/ and https://church.tools\n');
  let r = run(repo, ['--all'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 0);
  assert.match(r.all, /no private term sources/i);
  commitFile(repo, 'bad.md', `ok\nsee https://${BAD_HOST}/\n`);
  r = run(repo, ['--all'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 1);
  assert.match(r.out, /^bad\.md:2: matches built-in pattern entry #1 \(commit [0-9a-f]+\)$/m);
  assert.doesNotMatch(r.out, /ok\.md/);
});

// Hosts below are built from parts so this file doesn't contain a flagged host itself.
const host = (...labels) => [...labels, 'church', 'tools'].join('.');
const ALLOWED_LABELS = ['www', 'forum', 'your'];
const STILL_FLAGGED = [
  host('wwwx'),
  host('my-www'),
  host('forum2'),
  host('a', 'www'),
  host('www') + '.evil.example',
];

test('CI mode accepts www, forum and your and still flags look-alikes and deeper hosts', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, {});
  commitFile(repo, 'ok.md', ALLOWED_LABELS.map((l) => `see https://${host(l)}/ and ${host(l)}.\n`).join(''));
  let r = run(repo, ['--all'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 0, r.all);
  for (const bad of STILL_FLAGGED) {
    const other = makeRepo(t);
    commitFile(other, 'bad.md', `see https://${bad}/\n`);
    r = run(other, ['--all'], { CT_PASS_STORE_DIR: store });
    assert.equal(r.code, 1, 'expected a hit for one look-alike host');
    assert.match(r.out, /^bad\.md:1: matches built-in pattern entry #1/m);
  }
});

test('--staged accepts www, forum and your and flags look-alikes', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, { terms: 'zebraquill\n', contract: {} });
  write(repo, 'ok.md', ALLOWED_LABELS.map((l) => `https://${host(l)}/\n`).join(''));
  git(repo, 'add', 'ok.md');
  assert.equal(run(repo, ['--staged'], { CT_PASS_STORE_DIR: store }).code, 0);
  git(repo, 'reset', '-q');
  for (const bad of STILL_FLAGGED) {
    write(repo, 'bad.md', `https://${bad}/\n`);
    git(repo, 'add', 'bad.md');
    assert.equal(run(repo, ['--staged'], { CT_PASS_STORE_DIR: store }).code, 1, 'expected a hit for one look-alike host');
    git(repo, 'reset', '-q');
  }
});

test('--range checks only the commits in the range', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, { terms: 'zebraquill\n', contract: {} });
  commitFile(repo, 'base.txt', 'base\n');
  commitFile(repo, 'old.txt', 'zebraquill\n');
  commitFile(repo, 'new.txt', 'fine\n');
  const env = { CT_PASS_STORE_DIR: store };
  assert.equal(run(repo, ['--range', 'HEAD~1..HEAD'], env).code, 0);
  const r = run(repo, ['--range', 'HEAD~2..HEAD'], env);
  assert.equal(r.code, 1);
  assert.match(r.out, /^old\.txt:1: matches block list entry #1/m);
});

test('an empty file and a binary file with a term in the name are caught by path, without printing it', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, { terms: 'zebraquill\n', contract: {} });
  write(repo, 'zebraquill-empty.txt', '');
  writeFileSync(join(repo, 'zebraquill.bin'), Buffer.from([0, 1, 2, 0, 255]));
  git(repo, 'add', '.');
  const r = run(repo, ['--staged'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 1);
  assert.equal(r.out.trim().split('\n').length, 2);
  assert.match(r.out, /^\(path withheld\): file path matches block list entry #1$/m);
  assert.doesNotMatch(r.all, /zebraquill/i);
});

test('a term in a file name is not printed in line reports either', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, { terms: 'zebraquill\n', contract: {} });
  write(repo, 'zebraquill.txt', 'zebraquill\n');
  git(repo, 'add', '.');
  const r = run(repo, ['--staged'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 1);
  assert.match(r.out, /^\(path withheld\):1: matches block list entry #1$/m);
  assert.doesNotMatch(r.all, /zebraquill/i);
});

test('one missing source: --staged exits 2, --all warns and still checks', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, { terms: 'zebraquill\n' }); // no contract.local.json
  commitFile(repo, 'a.txt', 'fine\n');
  write(repo, 'b.txt', 'x\n');
  git(repo, 'add', 'b.txt');
  const staged = run(repo, ['--staged'], { CT_PASS_STORE_DIR: store });
  assert.equal(staged.code, 2);
  assert.match(staged.err, /cannot read contract\.local\.json/);
  const all = run(repo, ['--all'], { CT_PASS_STORE_DIR: store });
  assert.equal(all.code, 0);
  assert.match(all.err, /cannot read contract\.local\.json/);
});

test('a source without any term is noted', (t) => {
  const repo = makeRepo(t);
  const store = makeStore(t, { terms: 'zebraquill\n', contract: { serviceToken: 'plain' } });
  commitFile(repo, 'a.txt', 'fine\n');
  const r = run(repo, ['--all'], { CT_PASS_STORE_DIR: store });
  assert.equal(r.code, 0);
  assert.match(r.err, /contract\.local\.json yields no terms/);
});
