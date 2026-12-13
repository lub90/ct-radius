#!/usr/bin/env bash
# npm run test:contract: the extension's live contract run against the ChurchTools test instance "jeremia"
# (tests/contract/setup.contract.test.ts). Adapted from typescript/scripts/contract.sh (credential part only).
#
# Passes the path of contract.local.json (repository root, gitignored, mode 600; override with CT_CONTRACT_CONFIG) as
# CT_CONTRACT_CONFIG. The test reads the instance and the operator's login token from it into memory only: no token is
# ever in an environment variable, on a command line or in another file. The reader refuses every host but jeremia
# before the first request.
set -euo pipefail

ext_dir=$(cd "$(dirname "$0")/.." && pwd)
repo_dir=$(cd "$ext_dir/.." && pwd)
cd "$ext_dir"

# The local vitest only: never let npx download an unpinned one and run it with the token.
vitest_bin="$ext_dir/node_modules/.bin/vitest"
if [ ! -x "$vitest_bin" ]; then
  echo "contract: missing prerequisite: extension/node_modules/.bin/vitest (run npm ci in extension/); aborting before any credential is read" >&2
  exit 1
fi
# Nothing from the caller's environment but the file's path: the test reads everything else from the file.
unset CT_API_URL CT_API_TOKEN CT_FIXTURES_DIR CT_PASS_STORE_DIR
config=${CT_CONTRACT_CONFIG:-$repo_dir/contract.local.json}
case "$config" in /*) ;; *) config="$repo_dir/$config" ;; esac
export CT_CONTRACT_CONFIG="$config"

exec "$vitest_bin" run --config vitest.contract.config.ts "$@"
