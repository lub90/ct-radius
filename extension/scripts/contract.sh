#!/usr/bin/env bash
# npm run test:contract: the extension's live contract run against the ChurchTools test instance "jeremia"
# (tests/contract/setup.contract.test.ts). Adapted from typescript/scripts/contract.sh (credential part only).
#
# Reads CT_API_URL from $CT_PASS_STORE_DIR/backend/phpunit.xml (default ../ct-pass-store next to this repository) into
# this process's environment only: never printed, never on a command line, never in a file. The operator is the admin
# fixture user of $CT_PASS_STORE_DIR/backend/tests/Contract/fixtures, read by the test into memory only. Nothing is
# written into $CT_PASS_STORE_DIR. The test file refuses every host but jeremia before its first request. The token
# (CT_API_TOKEN) is not read: no call of this run uses it.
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
if ! command -v php >/dev/null 2>&1; then
  echo "contract: missing prerequisite: php (reads ct-pass-store's backend/phpunit.xml)" >&2
  exit 1
fi

# Nothing from the caller's environment: the URL comes from phpunit.xml below, the fixtures from CT_PASS_STORE_DIR.
unset CT_API_URL CT_API_TOKEN CT_FIXTURES_DIR

cps_dir=${CT_PASS_STORE_DIR:-../ct-pass-store}
case "$cps_dir" in /*) ;; *) cps_dir="$repo_dir/$cps_dir" ;; esac
if [ -d "$cps_dir" ]; then cps_dir=$(cd "$cps_dir" && pwd); fi
# The test reads the admin fixture user (the operator) from $CT_PASS_STORE_DIR/backend/tests/Contract/fixtures.
export CT_PASS_STORE_DIR="$cps_dir"
phpunit="$cps_dir/backend/phpunit.xml"
if [ ! -f "$phpunit" ]; then
  echo "contract: missing prerequisite: backend/phpunit.xml in the ct-pass-store checkout (CT_PASS_STORE_DIR)" >&2
  exit 1
fi

read_env() {
  # The value of <env name="$2" value="…"/> in phpunit.xml, on stdout into a variable; empty when unreadable.
  php -r '$x = @simplexml_load_file($argv[1]); if ($x === false) exit(0);
    foreach ($x->xpath("//env") as $e) { if ((string) $e["name"] === $argv[2]) { echo (string) $e["value"]; break; } }' "$1" "$2" 2>/dev/null || true
}
CT_API_URL=$(read_env "$phpunit" CT_API_URL)
export CT_API_URL

exec "$vitest_bin" run --config vitest.contract.config.ts "$@"
