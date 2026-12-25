// Tests of scripts/ci-needed.mjs and of the jobs that use it in ct-radius.yml, docker.yml and extension.yml.
// Run: `node --test scripts/ci-needed.test.mjs` from the repository root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir, devNull } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'ci-needed.mjs');

// Isolate from the developer's git configuration.
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.test',
};

const WORKFLOW = `on:
  push:
    paths:
      - 'part/**'
      # A comment between the entries.
      - 'shared/one.json'
  pull_request:
  schedule:
    - cron: '17 5 * * 1'
`;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' });

function commit(repo, message, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    if (content === null) rmSync(join(repo, path));
    else writeFileSync(join(repo, path), content);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message, '--allow-empty');
}

// A repository whose HEAD is what GitHub checks out for a pull request: the merge of the branch into its base.
// The base has moved on after the branch was made.
function pullRequest(t, change, { base = {}, workflow = WORKFLOW } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'ci-needed-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, 'start', { 'w.yml': workflow, 'part/a/b.txt': 'a', 'shared/one.json': '1', 'other.md': 'o' });
  git(repo, 'checkout', '-qb', 'topic');
  commit(repo, 'topic', change);
  git(repo, 'checkout', '-q', 'main');
  commit(repo, 'base', base);
  git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', 'topic');
  return repo;
}

function run(repo, event = 'pull_request', args = ['w.yml']) {
  const options = { cwd: repo, env: { ...env, GITHUB_EVENT_NAME: event }, encoding: 'utf8' };
  const r = spawnSync(process.execPath, [SCRIPT, ...args], options);
  return { code: r.status, out: r.stdout, err: r.stderr };
}

for (const [name, change, needed] of [
  ['a file in a listed folder', { 'part/a/b.txt': 'changed' }, true],
  ['a new file in a listed folder', { 'part/new.txt': 'n' }, true],
  ['a deleted file in a listed folder', { 'part/a/b.txt': null }, true],
  ['a file moved out of a listed folder', { 'part/a/b.txt': null, 'moved.txt': 'a' }, true],
  ['a listed file', { 'shared/one.json': '2' }, true],
  ['a listed file next to an unlisted one', { 'other.md': 'p', 'shared/one.json': '2' }, true],
  ['only an unlisted file', { 'other.md': 'p' }, false],
  ['an unlisted file next to a listed one', { 'shared/two.json': '2' }, false],
  ['a folder whose name only starts like a listed one', { 'part-two/a.txt': 'x' }, false],
  ['a folder of the listed name deeper down', { 'sub/part/a.txt': 'x' }, false],
  ['no file at all', {}, false],
]) {
  test(`pull request that changes ${name}: needed=${needed}`, (t) => {
    assert.deepEqual(run(pullRequest(t, change)), { code: 0, out: `needed=${needed}\n`, err: '' });
  });
}

test('what only the base branch changed does not count', (t) => {
  const repo = pullRequest(t, { 'other.md': 'p' }, { base: { 'part/a/b.txt': 'base' } });
  assert.deepEqual(run(repo), { code: 0, out: 'needed=false\n', err: '' });
});

test('every other event needs the checks: its trigger has decided already', (t) => {
  const repo = pullRequest(t, { 'other.md': 'p' });
  for (const event of ['push', 'schedule', 'workflow_dispatch', '']) {
    assert.deepEqual(run(repo, event), { code: 0, out: 'needed=true\n', err: '' }, event);
  }
});

// Anything unclear must stop the workflow with a red check, never skip the checks.
const entries = (...lines) => `on:\n  push:\n    paths:\n${lines.join('\n')}\n  pull_request:\n`;
const failsWith = (r, message) => {
  assert.equal(r.code, 1);
  assert.equal(r.out, '');
  assert.match(r.err, message);
};

for (const [name, workflow, message] of [
  ['no paths under push', 'on:\n  push:\n  pull_request:\n', /no paths under push/],
  ['only paths of another trigger', "on:\n  pull_request:\n    paths:\n      - 'part/**'\n", /no paths under push/],
  ['an empty list', entries('      # nothing'), /no paths under push/],
  ['an unquoted entry', entries("      - 'other/**'", '      - part/**'), /unsupported entry/],
  ['text after an entry', entries("      - 'other/**'", "      - 'part/**' # why"), /unsupported entry/],
  ['an entry with other indentation', entries("      - 'other/**'", "        - 'part/**'"), /unsupported entry/],
  // Patterns that mean something else to GitHub than to git, or that git doesn't know.
  ...['!part/**', '**.txt', '**/b.txt', 'part/*', 'part/a/bb?.txt', 'part/a/b+.txt', 'part/[a]/**', 'part/**/b.txt', ''].map((pattern) => [
    `the pattern "${pattern}"`,
    entries("      - 'other/**'", `      - '${pattern}'`),
    /unsupported entry/,
  ]),
]) {
  test(`fails on ${name}`, (t) => {
    failsWith(run(pullRequest(t, { 'part/a/b.txt': 'changed' }, { workflow })), message);
  });
}

for (const [name, line] of [
  ['a blank line', ''],
  ['a comment with less indentation', '    # comment'],
  ['a comment without indentation', '# comment'],
]) {
  test(`${name} does not end the list`, (t) => {
    const workflow = entries("      - 'other/**'", line, "      - 'part/**'");
    assert.equal(run(pullRequest(t, { 'part/a/b.txt': 'changed' }, { workflow })).out, 'needed=true\n');
  });
}

test('fails when the workflow file is missing or not named', (t) => {
  const repo = pullRequest(t, { 'other.md': 'p' });
  failsWith(run(repo, 'pull_request', ['missing.yml']), /ENOENT/);
  failsWith(run(repo, 'pull_request', []), /usage/);
});

test('fails when HEAD is no merge commit', (t) => {
  const repo = pullRequest(t, { 'other.md': 'p' });
  git(repo, 'checkout', '-q', 'topic');
  failsWith(run(repo), /not a merge commit/);
});

test('fails when git cannot compare', (t) => {
  const repo = pullRequest(t, { 'other.md': 'p' });
  const tree = git(repo, 'rev-parse', 'HEAD^1^{tree}').trim();
  rmSync(join(repo, '.git/objects', tree.slice(0, 2), tree.slice(2)), { force: true });
  failsWith(run(repo), /git diff failed/);
});

// The workflows themselves: without these properties a required check never reports, or reports green for a failure.
const workflowText = (part) => readFileSync(join(HERE, `../.github/workflows/${part}.yml`), 'utf8');
const lines = (text, pattern) => text.split('\n').filter((line) => pattern.test(line)).map((line) => line.trim());
// Any of these could turn a failure into a green job, or skip a step (comments don't count).
const SOFTENERS = /^(?!\s*#).*(?:(?:^|[\s{,])["']?(?:if|shell|continue-on-error)["']?\s*:|\|\| *(?:true|:)|\bset \+e)/;

for (const { part, checks, paths, notNeeded } of [
  {
    part: 'ct-radius',
    checks: { 'ct-radius': 'CHECKS' },
    paths: [
      'typescript/**',
      'freeradius-configs/**',
      'setup/**',
      'docker/**',
      'scripts/**', // with ci-needed.mjs
      'extension/src/guests/**',
      'extension/package.json',
      'extension/package-lock.json',
      'extension/tsconfig.json',
    ],
    notNeeded: ['README.md', 'docs/testing.md', 'extension/src/main.ts', '.github/workflows/docker.yml'],
  },
  {
    part: 'docker',
    checks: { image: 'IMAGE', 'compose-login': 'COMPOSE_LOGIN' },
    paths: ['docker/**', 'setup/**', '.dockerignore', 'typescript/**', 'freeradius-configs/**', 'scripts/ci-needed.mjs'],
    notNeeded: ['README.md', 'docs/testing.md', 'extension/src/main.ts', 'scripts/check-private.mjs'],
  },
  {
    part: 'extension',
    checks: { extension: 'CHECKS' },
    paths: [
      'extension/**',
      'typescript/src/types/**',
      'typescript/src/core/modules/ct-guests/**',
      'typescript/package.json',
      'typescript/package-lock.json',
      'typescript/tsconfig.json',
      'scripts/check-private.mjs',
      'scripts/check-lockfiles.mjs',
      'scripts/contract-config.mjs',
      'scripts/contract-config.d.mts',
      'scripts/ci-needed.mjs',
    ],
    notNeeded: ['README.md', 'docs/testing.md', 'typescript/src/index.ts', 'setup/config.json'],
  },
]) {
  const text = workflowText(part);
  const names = Object.keys(checks);
  const job = (name) => {
    const found = new RegExp(`\n  ${name}:\n((?: {4}.*\n|\n| {2}#.*\n)+)`).exec(text);
    assert.ok(found, `${part}.yml has no job "${name}"`);
    return found[1];
  };

  test(`${part}.yml starts on every pull request, also when its base branch changes`, () => {
    const [, trigger] = /\n {2}pull_request:\n((?: {3,}.*\n| *#.*\n|\n)*)/.exec(text);
    assert.deepEqual(lines(trigger, /^\s*[^\s#]/), ['types: [opened, synchronize, reopened, edited]']);
  });

  // A shorter list would answer "not needed" for a change that can break the checks.
  test(`${part}.yml: the list has every path the checks read, and each one exists`, () => {
    const list = [...text.split('\n  pull_request:\n')[0].matchAll(/^ {6}- '(.*)'$/gm)].map((m) => m[1]);
    for (const path of [...paths, `.github/workflows/${part}.yml`]) assert.ok(list.includes(path), path);
    for (const path of list) assert.ok(existsSync(join(HERE, '..', path.replace(/\/\*\*$/, ''))), path);
  });

  for (const path of [paths[0].replace('**', 'sub/file.txt'), `.github/workflows/${part}.yml`, 'scripts/ci-needed.mjs']) {
    test(`${part}.yml: a pull request that changes ${path} needs the checks`, (t) => {
      assert.equal(run(pullRequest(t, { [path]: 'changed' }, { workflow: text })).out, 'needed=true\n');
    });
  }

  test(`${part}.yml: a pull request that changes only unrelated files does not need the checks`, (t) => {
    const change = Object.fromEntries(notNeeded.map((path) => [path, 'changed']));
    assert.equal(run(pullRequest(t, change, { workflow: text })).out, 'needed=false\n');
  });

  test(`${part}.yml: the checks follow the answer of ci-needed.mjs`, () => {
    const changes = job('changes');
    assert.match(changes, /\n {4}outputs:\n {6}needed: \$\{\{ steps\.needed\.outputs\.needed \}\}\n/);
    assert.match(changes, /\n {10}persist-credentials: false\n {10}fetch-depth: 2\n/);
    const step = `\n        id: needed\n        run: node scripts/ci-needed.mjs .github/workflows/${part}.yml >> "$GITHUB_OUTPUT"\n`;
    assert.ok(changes.includes(step));
    for (const check of names) {
      assert.ok(job(check).startsWith("    needs: changes\n    if: needs.changes.outputs.needed == 'true'\n"), check);
    }
  });

  test(`${part}.yml: no step is skipped, and no failure is hidden`, () => {
    const conditions = [...names.map(() => "if: needs.changes.outputs.needed == 'true'"), 'if: always()'];
    assert.deepEqual(lines(text, SOFTENERS), conditions);
  });

  test(`${part}.yml: only its own newer run cancels a run`, () => {
    assert.ok(text.includes(`\nconcurrency:\n  group: ${part}-\${{ github.ref }}\n  cancel-in-progress: true\n`));
  });

  test(`${part}.yml: the closing job knows every other job`, () => {
    const jobs = [...text.split('\njobs:\n')[1].matchAll(/^ {2}([\w-]+):/gm)].map((m) => m[1]);
    assert.deepEqual(jobs, ['changes', ...names, `${part}-ok`]);
  });

  test(`${part}.yml: the closing job always reports, green only when all checks passed or weren't needed`, () => {
    const closing = job(`${part}-ok`);
    const values = Object.entries(checks).map(([name, key]) => `          ${key}: \${{ needs.${name}.result }}\n`);
    const head = `    name: ${part} ok
    needs: [changes, ${names.join(', ')}]
    if: always()
    runs-on: ubuntu-latest
    steps:
      - name: Checks passed or not needed
        env:
          CHANGES: \${{ needs.changes.result }}
          NEEDED: \${{ needs.changes.outputs.needed }}
${values.join('')}        run: |
`;
    assert.equal(closing.slice(0, head.length), head);
    const script = closing.slice(head.length);
    assert.match(script, /^(?: {10}.*\n)+$/); // nothing after the script
    assert.doesNotMatch(script, /\$\{\{/); // values reach the shell only through env
    const results = ['success', 'failure', 'cancelled', 'skipped'];
    let combinations = [[]];
    for (const options of [results, ['true', 'false', ''], ...names.map(() => results)]) {
      combinations = combinations.flatMap((c) => options.map((option) => [...c, option]));
    }
    const keys = ['CHANGES', 'NEEDED', ...Object.values(checks)];
    const green = combinations.filter((c) => {
      const values = Object.fromEntries(keys.map((key, i) => [key, c[i]]));
      return spawnSync('bash', ['-e', '-c', script], { env: { ...process.env, ...values } }).status === 0;
    });
    assert.deepEqual(green, [
      ['success', 'true', ...names.map(() => 'success')],
      ['success', 'false', ...names.map(() => 'skipped')],
    ]);
  });
}

// Its two jobs are required checks as well, and it runs these tests.
test('secrets.yml runs on every push and pull request, with the names of the required checks', () => {
  const text = workflowText('secrets');
  assert.ok(text.includes('\non:\n  push:\n  pull_request:\n\n'));
  assert.deepEqual(lines(text, /^ {4}name:/), ['name: secret scan (gitleaks)', 'name: privacy check']);
  assert.deepEqual(lines(text, SOFTENERS), []);
  assert.ok(text.includes('\nconcurrency:\n  group: secrets-${{ github.ref }}\n'));
  const scan = `run: '"$RUNNER_TEMP/gitleaks" git --config .gitleaks.toml --redact --verbose --no-banner --exit-code 1 .'`;
  assert.deepEqual(lines(text, /gitleaks" git /), [scan]);
});

test('secrets.yml runs every test file of scripts/', () => {
  const [, named] = /\n {8}run: node --test (.*)\n/.exec(workflowText('secrets'));
  const files = readdirSync(HERE).filter((name) => name.endsWith('.test.mjs'));
  assert.deepEqual(named.split(' ').sort(), files.map((name) => `scripts/${name}`).sort());
});
