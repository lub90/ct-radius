#!/usr/bin/env bash
# npm run test:contract: the live contract run (docs/testing.md, "The contract run").
#
# 1. Exports backend/ of the ct-pass-store commit pinned in tests/contract/ct-pass-store.lock from $CT_PASS_STORE_DIR
#    (default ../ct-pass-store next to this repository) with `git archive` into tests/contract/.cache/ and installs its
#    composer packages there (dev packages included: the sandbox is autoload-dev), with no ChurchTools credential in the
#    environment and without plugins or scripts. Nothing is ever written into $CT_PASS_STORE_DIR.
# 2. Passes the path of contract.local.json (repository root, gitignored, mode 600; override with CT_CONTRACT_CONFIG)
#    as CT_CONTRACT_CONFIG and runs vitest with vitest.contract.config.ts. The tests read the file into memory:
#    no token is ever in an environment variable or on a command line.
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

# No credential from the caller's environment: the tests read them from contract.local.json.
unset CT_API_URL CT_API_TOKEN CT_FIXTURES_DIR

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

config=${CT_CONTRACT_CONFIG:-$repo_dir/contract.local.json}
case "$config" in /*) ;; *) config="$repo_dir/$config" ;; esac
export CT_CONTRACT_CONFIG="$config"

exec "$vitest_bin" run --config vitest.contract.config.ts "$@"
