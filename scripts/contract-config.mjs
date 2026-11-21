// The contract runs' credentials: contract.local.json at the repository root (gitignored, mode 600), template
// contract.local.example.json. Read by typescript/scripts/contract.sh's tests and extension/scripts/contract.sh's tests.
// Every error names fields and the path, never a value: the file holds login tokens.
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export class ContractConfigError extends Error {
  constructor(problems) {
    super(`contract.local.json: ${problems.join('; ')}`);
    this.name = 'ContractConfigError';
    this.problems = problems;
  }
}

/** The owner's rule: `jeremia` or `jeremia-…` directly under the ChurchTools cloud domain, case-insensitively. */
export function isJeremiaHost(hostname) {
  const labels = String(hostname).toLowerCase().split('.');
  return labels.length === 3 && labels[1] === 'church' && labels[2] === 'tools' && /^jeremia(-[a-z0-9-]+)?$/.test(labels[0]);
}

export function defaultConfigPath() {
  return join(REPO_ROOT, 'contract.local.json');
}

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const text = (v) => (typeof v === 'string' ? v.trim() : '');
// A login token is one printable word: whitespace or a control character inside would split it in error texts and
// slip past the redaction of `Login <token>`.
const badToken = (t) => /[\s\p{Cc}]/u.test(t);

function tokenPerson(value, field, problems) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    problems.push(`${field} must be an object with id and token`);
    return null;
  }
  if (!isId(value.id)) problems.push(`${field}.id must be a positive integer`);
  const token = text(value.token);
  if (token === '') problems.push(`${field}.token is missing or empty`);
  else if (badToken(token)) problems.push(`${field}.token contains whitespace or a control character`);
  if (value.username !== undefined && text(value.username) === '') problems.push(`${field}.username is empty`);
  const person = { id: value.id, token };
  if (value.username !== undefined) person.username = text(value.username);
  return person;
}

function apiUrlOf(raw, problems) {
  let url;
  try {
    url = new URL(text(raw));
  } catch {
    problems.push('apiUrl is missing or not a URL');
    return null;
  }
  const path = url.pathname.replace(/\/+$/, '');
  if (url.protocol !== 'https:') problems.push('apiUrl must be https');
  else if (path !== '/api' || url.search || url.hash || url.username || url.password) problems.push('apiUrl must be https://<instance>/api');
  else if (!isJeremiaHost(url.hostname)) problems.push('apiUrl is not the jeremia test instance');
  else return { apiUrl: `${url.origin}/api`, root: url.origin, host: url.hostname.toLowerCase() };
  return null;
}

export function loadContractConfig(file = defaultConfigPath()) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    throw new ContractConfigError([`cannot read ${file} (copy contract.local.example.json there and fill it in)`]);
  }
  const problems = [];
  if ((statSync(file).mode & 0o077) !== 0) problems.push(`${file} is readable by others: run chmod 600 ${file}`);
  let data;
  try {
    data = JSON.parse(raw.replace(/^﻿/, ''));
  } catch {
    throw new ContractConfigError([...problems, `${file} is not valid JSON`]); // the parser's message may quote content
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ContractConfigError([...problems, `${file} must hold a JSON object`]);

  const url = apiUrlOf(data.apiUrl, problems);
  const serviceToken = text(data.serviceToken);
  if (serviceToken === '') problems.push('serviceToken is missing or empty');
  else if (badToken(serviceToken)) problems.push('serviceToken contains whitespace or a control character');
  const operator = tokenPerson(data.operator, 'operator', problems);
  const admin = data.admin === undefined ? operator && { ...operator } : tokenPerson(data.admin, 'admin', problems);

  const normals = [];
  if (!Array.isArray(data.normals) || data.normals.length === 0) problems.push('normals must be a non-empty list');
  else
    data.normals.forEach((n, i) => {
      if (!n || typeof n !== 'object' || !isId(n.id)) problems.push(`normals[${i}].id must be a positive integer`);
      const username = text(n?.username);
      if (username === '') problems.push(`normals[${i}].username is missing or empty`);
      normals.push({ id: n?.id, username });
    });

  const persons = {};
  for (const key of ['active', 'archived', 'deleted']) {
    const v = data.persons?.[key];
    if (!isId(v)) problems.push(`persons.${key} must be a positive integer`);
    persons[key] = v;
  }

  if (problems.length > 0) throw new ContractConfigError(problems);
  return { ...url, serviceToken, operator, admin, normals, persons };
}
