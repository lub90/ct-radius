#!/usr/bin/env bash
# Builds a throwaway image that copies the whole build context and fails if the context holds anything
# outside the allowlist of .dockerignore (secrets and local files must never reach the Docker daemon).
# Usage: docker/check-build-context.sh
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

listing="$(printf 'FROM ubuntu:24.04\nCOPY . /ctx\nRUN cd /ctx && find . -type f | sort\n' \
  | docker build --no-cache --progress=plain -f - . 2>&1)" || {
  printf '%s\n' "$listing" | tail -n 30
  echo "FAIL: the context build failed"
  exit 1
}

# plain progress prefixes every RUN output line with "#<n> <seconds> "; if that format ever changes, the
# index.ts presence check below fails loudly instead of the sweep passing silently
files="$(printf '%s\n' "$listing" | sed -n 's/^#[0-9]* [0-9.]* \(\.\/.*\)$/\1/p')"

# literal entries (fixed strings, whole line), plus the typescript/src prefix
unexpected="$(printf '%s\n' "$files" | grep -v -F -x \
  -e './typescript/package.json' \
  -e './typescript/package-lock.json' \
  -e './typescript/tsconfig.json' \
  -e './freeradius-configs/default' \
  -e './freeradius-configs/dictionary' \
  -e './freeradius-configs/eap' \
  -e './freeradius-configs/ct_answer_cache' \
  -e './freeradius-configs/ct_login_counters' \
  -e './freeradius-configs/ct_login_limits' \
  -e './freeradius-configs/ct_login_log' \
  -e './freeradius-configs/ct_login_result' \
  -e './freeradius-configs/inner-tunnel' \
  | while IFS= read -r f; do case "$f" in ./typescript/src/*) ;; *) printf '%s\n' "$f" ;; esac; done || true)"

status=0
if [ -n "$unexpected" ]; then
  echo "FAIL: files outside the allowlist are in the build context:"
  printf '%s\n' "$unexpected" | head -n 50
  status=1
fi
if ! printf '%s\n' "$files" | grep -qx './typescript/src/index.ts'; then
  echo "FAIL: ./typescript/src/index.ts is missing from the build context (allowlist too strict, or the build failed)"
  status=1
fi
[ "$status" -eq 0 ] && echo "ok: build context holds only the allowlisted files"
exit "$status"
