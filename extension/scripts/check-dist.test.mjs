// Tests of the build check (scripts/check-dist.mjs). Run: node --test scripts/check-dist.test.mjs
// Every host, term and value below is INVENTED. Temp directories only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAKE_MARKER } from 'ct-utils/fake';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-dist.mjs');

function setup(t, files, { env, terms, bare, noDist } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'check-dist-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dist = join(dir, 'dist');
  if (!noDist) mkdirSync(dist);
  if (!bare) writeFileSync(join(dist, 'index.html'), '<html></html>');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dist, path)), { recursive: true });
    writeFileSync(join(dist, path), content);
  }
  const args = ['--dist', dist, '--env', join(dir, '.env')];
  if (env !== undefined) writeFileSync(join(dir, '.env'), env);
  const e = { ...process.env, CT_PASS_STORE_DIR: join(dir, 'no-store') };
  delete e.CT_PRIVATE_TERMS;
  e.CT_CONTRACT_CONFIG = join(dir, 'no-contract.local.json'); // never the repository's real file
  if (terms !== undefined) {
    writeFileSync(join(dir, 'terms'), terms);
    e.CT_PRIVATE_TERMS = join(dir, 'terms');
  }
  return spawnSync(process.execPath, [SCRIPT, ...args], { env: e, encoding: 'utf8' });
}

test('host other than xyz fails', (t) => {
  const r = setup(t, { 'assets/a.js': `fetch("https://acme-demo${'.church.tools'}/api")` });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /church\.tools/);
  assert.ok(!r.stdout.includes('acme-demo') && !r.stderr.includes('acme-demo'));
});

test('xyz placeholder passes', (t) => {
  const r = setup(t, { 'assets/a.js': 'url="https://xyz.church.tools"; other="https://example.church.tools"' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /CI mode: built-in patterns only/);
});

test('.env base URL value in a bundle fails', (t) => {
  const env = 'VITE_BASE_URL=https://backend-invented.test/path\nVITE_USERNAME=\nVITE_KEY=abc\n';
  const r = setup(t, { 'assets/a.js': 'x="https://backend-invented.test/path"' }, { env });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /VITE_BASE_URL/);
  assert.ok(!r.stdout.includes('backend-invented'));
  const clean = setup(t, { 'assets/a.js': 'x=1' }, { env });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
});

test('private term in a bundle fails, term not printed', (t) => {
  const r = setup(t, { 'assets/a.js': 'name="Zebulon Quux"' }, { terms: 'zebulon quux\n' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /block list entry #1/);
  assert.ok(!/zebulon/i.test(r.stdout + r.stderr));
});

test('generic .env value is skipped, a specific one still fails', (t) => {
  const bundle = { 'assets/a.js': 'lib="churchtools-client"; pw="s3cret-invented-pw"' };
  const generic = setup(t, bundle, { env: 'VITE_USERNAME=churchtools\n' });
  assert.equal(generic.status, 0, generic.stdout + generic.stderr);
  const specific = setup(t, bundle, { env: 'VITE_PASSWORD=s3cret-invented-pw\n' });
  assert.equal(specific.status, 1);
  assert.ok(!specific.stdout.includes('s3cret'));
});

test('missing, empty or incomplete dist exits 2', (t) => {
  assert.equal(setup(t, {}, { noDist: true, bare: true }).status, 2);
  assert.equal(setup(t, {}, { bare: true }).status, 2);
  assert.equal(setup(t, { 'assets/a.js': 'x=1' }, { bare: true }).status, 2); // no index.html
  assert.equal(setup(t, { 'a.css': 'x{}' }).status, 2); // no .js
});

test('unreadable private sources are warned about, not silent', (t) => {
  const r = setup(t, { 'assets/a.js': 'x=1' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /warning: cannot read .*NOT checked/);
  assert.match(r.stderr, /CI mode: built-in patterns only/);
});

test('short or generic password and base URL are still searched', (t) => {
  const bundle = { 'assets/a.js': 'pw="admin"; u="a.b"' };
  const pw = setup(t, bundle, { env: 'VITE_PASSWORD=admin\n' });
  assert.equal(pw.status, 1);
  assert.match(pw.stdout, /VITE_PASSWORD/);
  assert.equal(setup(t, bundle, { env: 'VITE_BASE_URL=a.b\n' }).status, 1);
});

test('FAKE_MARKER of ct-utils in a bundle fails', (t) => {
  const r = setup(t, { 'assets/a.js': `Object.defineProperty(o,"${FAKE_MARKER}",{value:!0})` });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAKE_MARKER/);
  assert.equal(setup(t, { 'assets/a.js': 'x=1' }).status, 0);
});
