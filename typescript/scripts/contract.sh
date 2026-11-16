#!/usr/bin/env bash
# npm run test:contract: the live contract run (docs/testing.md, "The contract run").
#
# 1. Exports backend/ of the ct-pass-store commit pinned in tests/contract/ct-pass-store.lock from $CT_PASS_STORE_DIR
#    (default ../ct-pass-store next to this repository) with `git archive` into tests/contract/.cache/ and installs its
#    composer packages there (dev packages included: the sandbox is autoload-dev), with no ChurchTools credential in the
#    environment and without plugins or scripts. Nothing is ever written into $CT_PASS_STORE_DIR.
# 2. Reads CT_API_URL and CT_API_TOKEN from $CT_PASS_STORE_DIR/backend/phpunit.xml into this process's environment
#    only (never printed, never on a command line) and runs vitest with vitest.contract.config.ts.
# A step that can't run is skipped here; tests/contract/live/setup.ts then lists everything that is missing.
set -euo pipefail

ts_dir=$(cd "$(dirname "$0")/.." && pwd)
repo_dir=$(cd "$ts_dir/.." && pwd)
cd "$ts_dir"

# The local vitest only: never let npx download an unpinned one and run it with the token. Checked before any credential
# is read; tests/contract/live/setup.ts runs inside vitest and so can't list this one.
vitest_bin="$ts_dir/node_modules/.bin/vitest"
if [ ! -x "$vitest_bin" ]; then
  echo "contract: missing prerequisite: typescript/node_modules/.bin/vitest (run npm ci in typescript/); aborting before any credential is read" >&2
  exit 1
fi

# No credential from the caller's environment: they come from phpunit.xml below, after the install step.
unset CT_API_URL CT_API_TOKEN

cps_dir=${CT_PASS_STORE_DIR:-../ct-pass-store}
case "$cps_dir" in /*) ;; *) cps_dir="$repo_dir/$cps_dir" ;; esac
if [ -d "$cps_dir" ]; then cps_dir=$(cd "$cps_dir" && pwd); fi
export CT_PASS_STORE_DIR="$cps_dir"

have() { command -v "$1" >/dev/null 2>&1; }

lock="$ts_dir/tests/contract/ct-pass-store.lock"
sha=$(sed -n 's/^[[:space:]]*commit[[:space:]]*=[[:space:]]*\([0-9a-f]\{40\}\)[[:space:]]*$/\1/p' "$lock" 2>/dev/null | head -n 1 || true)

if [ -n "$sha" ] && have git && have tar && git -C "$cps_dir" cat-file -e "${sha}^{commit}" 2>/dev/null; then
  cache="$ts_dir/tests/contract/.cache/ct-pass-store-$sha"
  marker="$cache/.complete"
  if [ ! -f "$marker" ]; then
    echo "contract: exporting ct-pass-store ${sha:0:12} backend/ into tests/contract/.cache/" >&2
    rm -rf "$cache"
    mkdir -p "$cache"
    if ! git -C "$cps_dir" archive "$sha" backend | tar -x -C "$cache"; then
      echo "contract: git archive of ct-pass-store ${sha:0:12} failed" >&2
    elif have composer; then
      if env -u CT_API_URL -u CT_API_TOKEN composer install --working-dir="$cache/backend" \
        --no-plugins --no-scripts --no-interaction --no-progress --quiet; then
        # written last: the export and the install are complete
        echo "$sha" > "$marker"
      else
        echo "contract: composer install in the exported backend failed" >&2
      fi
    fi
  fi
fi

phpunit="$cps_dir/backend/phpunit.xml"
read_env() {
  # The value of <env name="$2" value="…"/> in phpunit.xml, on stdout into a variable; empty when unreadable.
  have php && [ -f "$1" ] || return 0
  php -r '$x = @simplexml_load_file($argv[1]); if ($x === false) exit(0);
    foreach ($x->xpath("//env") as $e) { if ((string) $e["name"] === $argv[2]) { echo (string) $e["value"]; break; } }' "$1" "$2" 2>/dev/null || true
}
CT_API_URL=$(read_env "$phpunit" CT_API_URL)
CT_API_TOKEN=$(read_env "$phpunit" CT_API_TOKEN)
export CT_API_URL CT_API_TOKEN

exec "$vitest_bin" run --config vitest.contract.config.ts "$@"
