#!/usr/bin/env bash
# Smoke test of a built ct-radius image: no ChurchTools, no secrets, nothing written on the host.
# Usage: docker/smoke-test.sh <image> [platform]    (platform e.g. linux/arm64)
set -euo pipefail

image="${1:?usage: $0 <image> [platform]}"
platform="${2:-}"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
node_version="$(sed -n 's/^FROM node:\([0-9][0-9.]*\)-bookworm-slim.*/\1/p' "$here/Dockerfile" | head -n 1)"
[ -n "$node_version" ] || { echo "FAIL: cannot read the node version from $here/Dockerfile" >&2; exit 1; }

# The service user (docker/Dockerfile, setup/docker-compose.yml, setup/set-permissions.sh)
svc="65998:65998"

run_args=(--rm)
[ -n "$platform" ] && run_args+=(--platform "$platform")

failed=0
ok() { echo "ok: $1"; }
fail() { echo "FAIL: $1: $2"; failed=1; }

# check <name> <expected> <actual>
check_equals() {
  if [ "$2" = "$3" ]; then ok "$1"; else fail "$1" "expected '$2', saw '$3'"; fi
}
# check_contains <name> <needle> <haystack>
check_contains() {
  case "$3" in *"$2"*) ok "$1" ;; *) fail "$1" "expected to contain '$2', saw '$3'" ;; esac
}

# Run in the image; a failing command is reported by the caller through the output, not by aborting.
in_image() { docker run "${run_args[@]}" "$image" "$@" 2>&1 || true; }
in_image_as() { local user="$1"; shift; docker run "${run_args[@]}" --user "$user" "$image" "$@" 2>&1 || true; }

check_equals "node version is v$node_version" "v$node_version" "$(in_image node --version)"
check_equals "node runs as $svc" "v$node_version" "$(in_image_as "$svc" node --version)"

for tool in npm npx corepack git; do
  found="$(in_image sh -c "command -v $tool || true")"
  check_equals "$tool is absent" "" "$found"
done

check_contains "freeradius is 3.2" "FreeRADIUS Version 3.2." "$(in_image freeradius -v)"

check_contains "at most 8 requests at a time" "max_servers = 8" "$(in_image grep -E '^\s*max_servers = ' /etc/freeradius/3.0/radiusd.conf)"
check_equals "no proxying" "proxy_requests  = no" "$(in_image grep -E '^\s*(proxy_requests|\$INCLUDE proxy)' /etc/freeradius/3.0/radiusd.conf)"
check_contains "Message-Authenticator is required" "require_message_authenticator = yes" "$(in_image grep -E '^\s*require_message_authenticator = ' /etc/freeradius/3.0/radiusd.conf)"

check_equals "freerad uid" "${svc%%:*}" "$(in_image id -u freerad)"
check_equals "freerad gid" "${svc##*:}" "$(in_image id -g freerad)"
check_equals "/ct-radius and cache owned by $svc" "$svc
$svc" "$(in_image stat -c %u:%g /ct-radius /ct-radius/cache)"

# FreeRADIUS execs absolute program paths from the inner-tunnel config; read them from the installed config so
# this check cannot drift from it, and run each one the way the server does (as the service user). The e2e FreeRADIUS tests
# replace this exec command, so only this check covers the path inside the image.
exec_programs="$(in_image sh -c "sed -n 's/^[^#]*\`\(\/[^ \`]*\).*/\1/p' /etc/freeradius/3.0/sites-available/inner-tunnel | sort -u")"
if [ -z "$exec_programs" ]; then
  fail "inner-tunnel exec paths" "no absolute program path found in the backticked exec lines"
else
  while IFS= read -r program; do
    prog_rc=0
    prog_out="$(docker run "${run_args[@]}" --user "$svc" "$image" "$program" --version 2>&1)" || prog_rc=$?
    if [ "$prog_rc" -eq 0 ]; then ok "inner-tunnel exec $program runs as $svc ($prog_out)"; else fail "inner-tunnel exec $program" "exit $prog_rc: $prog_out"; fi
  done <<< "$exec_programs"
fi

rc=0
help_out="$(docker run "${run_args[@]}" "$image" node /ct-radius/dist/index.js --help 2>&1)" || rc=$?
if [ "$rc" -ne 0 ]; then fail "cli --help" "exit $rc: $help_out"; else check_contains "cli --help" "ChurchTools RADIUS Authenticator" "$help_out"; fi

# keygen: the passphrase is generated inside the container, never stored anywhere
keygen_script='
set -eu
t="$(mktemp -d)"
pw="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d " \n")"
printf "CT_GROUPS_MACHINE_CLIENT_KEY_PWD=\"%s\"\n" "$pw" > "$t/.env"
node /ct-radius/dist/index.js keygen --out "$t/k.pem" --env "$t/.env" >/dev/null || echo "keygen rc=$?"
echo "mode=$(stat -c %a "$t/k.pem")"
echo "head=$(head -n 1 "$t/k.pem")"
'
keygen_out="$(in_image_as "$svc" sh -c "$keygen_script")"
case "$keygen_out" in
  *"mode=600"*"head=-----BEGIN ENCRYPTED PRIVATE KEY-----") ok "keygen writes an encrypted key, mode 600" ;;
  *) fail "keygen" "saw: $keygen_out" ;;
esac

exit "$failed"
