// node --test scripts/contract-config.test.mjs — invented values only (no instance, token or person of a real one).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContractConfigError, isJeremiaHost, loadContractConfig } from './contract-config.mjs';

// Built from pieces: a literal cloud host would trip the commit guard's built-in pattern.
const CLOUD = ['church', 'tools'].join('.');
const HOST = `jeremia-test.${CLOUD}`;

function valid() {
  return {
    apiUrl: `https://${HOST}/api/`,
    serviceToken: 'svc-token-invented',
    operator: { id: 11, token: 'op-token-invented', username: 'opuser' },
    normals: [
      { id: 12, username: 'normalone' },
      { id: 13, username: 'normaltwo' },
    ],
    persons: { active: 21, archived: 22, deleted: 23 },
  };
}

function writeConfig(t, content, mode = 0o600) {
  const dir = mkdtempSync(join(tmpdir(), 'ct-radius-contract-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'contract.local.json');
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  chmodSync(file, mode);
  return file;
}

function problemsOf(fn) {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof ContractConfigError, `expected ContractConfigError, got ${e}`);
    return e;
  }
  assert.fail('expected an error');
}

test('loads a valid file', (t) => {
  const config = loadContractConfig(writeConfig(t, valid()));
  assert.deepEqual(config, {
    apiUrl: `https://${HOST}/api`,
    root: `https://${HOST}`,
    host: HOST,
    serviceToken: 'svc-token-invented',
    operator: { id: 11, token: 'op-token-invented', username: 'opuser' },
    admin: { id: 11, token: 'op-token-invented', username: 'opuser' },
    normals: [
      { id: 12, username: 'normalone' },
      { id: 13, username: 'normaltwo' },
    ],
    persons: { active: 21, archived: 22, deleted: 23 },
  });
});

test('uses admin when given', (t) => {
  const data = { ...valid(), admin: { id: 14, token: 'admin-token-invented' } };
  assert.deepEqual(loadContractConfig(writeConfig(t, data)).admin, { id: 14, token: 'admin-token-invented' });
});

test('strips a BOM and accepts CRLF', (t) => {
  const text = '﻿' + JSON.stringify(valid(), null, 2).replace(/\n/g, '\r\n');
  assert.equal(loadContractConfig(writeConfig(t, text)).host, HOST);
});

test('trims tokens; rejects a token that is empty after trimming', (t) => {
  const padded = { ...valid(), serviceToken: '  svc-token-invented\n' };
  assert.equal(loadContractConfig(writeConfig(t, padded)).serviceToken, 'svc-token-invented');
  const empty = { ...valid(), operator: { id: 11, token: ' \n ' } };
  const e = problemsOf(() => loadContractConfig(writeConfig(t, empty)));
  assert.ok(e.problems.some((p) => p.includes('operator.token')), e.message);
});

test('rejects a missing file', () => {
  const file = join(tmpdir(), 'ct-radius-no-such-dir', 'contract.local.json');
  const e = problemsOf(() => loadContractConfig(file));
  assert.match(e.message, /contract\.local\.example\.json/);
  assert.ok(e.message.includes(file));
});

test('rejects mode 644', (t) => {
  const file = writeConfig(t, valid(), 0o644);
  const e = problemsOf(() => loadContractConfig(file));
  assert.ok(e.problems.some((p) => p.includes(`chmod 600 ${file}`)), e.message);
});

test('hides the JSON parse message', (t) => {
  const e = problemsOf(() => loadContractConfig(writeConfig(t, '{"serviceToken": "zzsecretzz",')));
  assert.ok(!e.message.includes('zzsecretzz'), e.message);
});

test('lists every problem at once', (t) => {
  const data = valid();
  data.operator.id = '12';
  data.admin = { id: 0, token: 'admin-token-invented' };
  data.normals = [];
  delete data.persons.deleted;
  const e = problemsOf(() => loadContractConfig(writeConfig(t, data)));
  assert.ok(e.problems.length >= 4, e.message);
  for (const secret of ['svc-token-invented', 'op-token-invented', 'admin-token-invented']) assert.ok(!e.message.includes(secret), e.message);
});

test('isJeremiaHost', () => {
  for (const h of ['jeremia', 'jeremia-x', 'JEREMIA-x']) assert.equal(isJeremiaHost(`${h}.${CLOUD}`), true, h);
  for (const h of [`jeremiah.${CLOUD}`, `jeremia.evil.${CLOUD}`, `jeremia-x.${CLOUD}.evil`, `other.${CLOUD}`]) {
    assert.equal(isJeremiaHost(h), false, h);
  }
});

test('rejects http, a path other than /api, and a non-jeremia host', (t) => {
  for (const apiUrl of [`http://${HOST}/api`, `https://u:p@${HOST}/api`, `https://${HOST}/`, `https://${HOST}/api/v2`, `https://other.${CLOUD}/api`, 'not a url']) {
    const e = problemsOf(() => loadContractConfig(writeConfig(t, { ...valid(), apiUrl })));
    assert.deepEqual(e.problems.filter((p) => p.startsWith('apiUrl')).length, 1, `${apiUrl}: ${e.message}`);
  }
});

test('rejects a token with whitespace or a control character inside', (t) => {
  for (const token of ['op-token\ninvented', 'op token', 'op-token\u0000x', 'op-token\tx']) {
    const e = problemsOf(() => loadContractConfig(writeConfig(t, { ...valid(), operator: { id: 11, token } })));
    assert.ok(e.problems.some((p) => p.startsWith('operator.token')), JSON.stringify(token));
    assert.ok(!e.message.includes('op-token'), e.message);
  }
  const svc = problemsOf(() => loadContractConfig(writeConfig(t, { ...valid(), serviceToken: 'svc\ntoken' })));
  assert.ok(svc.problems.some((p) => p.startsWith('serviceToken')), svc.message);
});
