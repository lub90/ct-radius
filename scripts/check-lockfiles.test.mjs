// Tests of scripts/check-lockfiles.mjs. Run: node --test scripts/check-lockfiles.test.mjs
// All shas and paths are invented; temp directories only (plus one run against the real repo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-lockfiles.mjs');
const SHA = '0123456789abcdef0123456789abcdef01234567';

function lockfile(resolved) {
  return JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { name: 'demo' },
      'node_modules/ct-utils': { version: '0.1.0', resolved },
      'node_modules/left-pad': { version: '1.0.0', resolved: 'https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz' },
    },
  });
}

function run(root) {
  return spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
}

function repoWith(resolved) {
  const root = mkdtempSync(join(tmpdir(), 'lockcheck-'));
  mkdirSync(join(root, 'typescript'));
  mkdirSync(join(root, 'extension'));
  writeFileSync(join(root, 'typescript', 'package-lock.json'), lockfile(resolved));
  writeFileSync(join(root, 'extension', 'package-lock.json'), lockfile('git+https://github.com/example-org/ct-utils.git#' + SHA));
  return root;
}

test('lockfiles resolve ct-utils over https: git+ssh fails and names the package', () => {
  const root = repoWith('git+ssh://git@github.com/example-org/ct-utils.git#' + SHA);
  try {
    const r = run(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ct-utils/);
    assert.match(r.stderr, /typescript[\\/]package-lock\.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('lockfiles resolve ct-utils over https: git+https passes', () => {
  const root = repoWith('git+https://github.com/example-org/ct-utils.git#' + SHA);
  try {
    assert.equal(run(root).status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('lockfiles resolve ct-utils over https: the real repo passes', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});
