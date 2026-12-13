// Fails when a lockfile in typescript/ or extension/ resolves a package over git+ssh. CI runners and Docker builds
// have no SSH key, so `npm ci` would hang or fail. Use git+https. Usage: node scripts/check-lockfiles.mjs [repoRoot]
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
let bad = 0;

for (const dir of ['typescript', 'extension']) {
  const file = join(root, dir, 'package-lock.json');
  if (!existsSync(file)) continue;
  const lock = JSON.parse(readFileSync(file, 'utf8'));
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (typeof entry?.resolved === 'string' && entry.resolved.startsWith('git+ssh:')) {
      const name = path.replace(/^.*node_modules\//, '') || '(root)';
      console.error(`${join(dir, 'package-lock.json')}: ${name} resolves over git+ssh; use git+https`);
      bad++;
    }
  }
}

process.exit(bad ? 1 : 0);
