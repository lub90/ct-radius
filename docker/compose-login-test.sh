#!/usr/bin/env bash
# Logs in against the shipped Docker setup, as an operator would set it up with docs/setup.md: builds the image,
# creates the container folder with setup/generate-necessary-files.sh, runs keygen in the image, fills in config.json,
# .env, clients.conf and the certificates, runs setup/set-permissions.sh and starts setup/docker-compose.yml. Then
# eapol_test (PEAP/MSCHAPv2) from this host:
#   1 a member with a VLAN is accepted, with the VLAN attributes   3 an unknown user is rejected
#   2 a wrong password is rejected                                 4 a guest is accepted, with the guest VLAN
# Afterwards:
#   5 an Accounting-Request (radclient) is answered, and FreeRADIUS writes no accounting files
#   6 the ct-radius-refresh service loaded both lists into the cache volume (files of uid 65998, mode 600)
#   7 the ct-radius-refresh container has no key, no .env and no passphrase (only the ChurchTools URL and token)
#   8 its healthcheck turns healthy
#   9 with the fakes' ChurchTools down it turns unhealthy once the lists are older than the limit, and a manual refresh
#     (refresh-now.sh) fails
#  10 with ChurchTools back, the manual refresh succeeds and the service turns healthy again
#  11 no secret value of the run and no NT hash of a password is in radius.log, authorize.log, the container logs,
#     the healthcheck output or the manual refreshes' output
#  12 the start check of ct-radius-server wrote its OK line to the container log
#  13 the logrotate file that set-permissions.sh installed (here into a folder of the run) rotates both logs with the
#     real logrotate: old lines in copies with the logs' mode and owner, and the next login writes into the emptied logs
# The override shortens the healthcheck to a 1 minute limit, checked every 3 s; its command is the shipped one plus
# --max-age-minutes (the script checks that).
#
# ChurchTools and the ct-pass-store backend are the local fakes (typescript/tests/e2e/fakeServices.ts); nothing else
# is contacted. Because the fakes use a throw-away CA and logins trust only public CAs (#1), a test-only
# docker-compose.override.yml adds that CA (NODE_EXTRA_CA_CERTS) and an inner-tunnel whose exec lines differ from the
# shipped one only by that variable. It also puts both services on the host network, so FreeRADIUS listens on
# 127.0.0.1:1812-1813 (must be free) and reaches the fakes there.
#
# Root: with password-less sudo (CI), set-permissions.sh and `docker compose` run with sudo, as docs/setup.md says.
# Without it (or with CT_LOGIN_TEST_ROOT=container) the root steps run in containers instead: set-permissions.sh in
# ubuntu:24.04 with a sudo that just runs the command, `docker compose` in docker:cli with the Docker socket.
#
# Needs: docker (with compose), eapol_test (package eapoltest), openssl, logrotate (with sudo), Node 24 and `npm ci` in typescript/.
# Usage: docker/compose-login-test.sh [--no-build]     KEEP=1 keeps the folder and the containers on failure.
set -uo pipefail

BUILD=1
case "${1:-}" in
  "") ;;
  --no-build) BUILD=0 ;;
  *) echo "usage: $0 [--no-build]"; exit 2 ;;
esac

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
IMAGE="ct-radius-server:latest"
PROJECT="ct-radius-login-test"
SERVER_CONTAINER="ct-radius-login-test-server"
REFRESH_CONTAINER="ct-radius-login-test-refresh"
SVC_UID=65998

for tool in docker eapol_test openssl node; do
  command -v "$tool" > /dev/null || { echo "$tool not found on PATH"; exit 2; }
done
NODE="$(command -v node)"
if ss -Hlun 2>/dev/null | grep -qE '[:.](1812|1813)\b'; then
  echo "UDP port 1812 or 1813 is in use (another FreeRADIUS?); stop it first"; exit 2
fi

if [ "${CT_LOGIN_TEST_ROOT:-}" = container ] || ! sudo -n true 2>/dev/null; then ROOT=container; else ROOT=sudo; fi
if [ "$ROOT" = sudo ] && [ ! -x /usr/sbin/logrotate ]; then echo "logrotate not found on this host"; exit 2; fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ct-radius-login-test.XXXXXX")"
RUN="$WORK/fakes"   # the fakes' files (yours)
OP="$WORK/ct-radius" # the operator's container folder
mkdir -p "$RUN" "$OP"
chmod 775 "$OP"      # writable by a group other than root, as Ubuntu creates a user's folders (matters for logrotate)
FAKES_PID=""

# Runs a shell snippet as root. The repository is mounted read-only, the work folder read-write, both at their paths.
root_sh() {
  if [ "$ROOT" = sudo ]; then sudo bash -c "$@"
  else docker run --rm -v "$WORK:$WORK" -v "$REPO:$REPO:ro" ubuntu:24.04 bash -c "$@"; fi
}
# docker compose in the operator's folder, as root (.env is readable by root and group 65998 only)
compose() {
  if [ "$ROOT" = sudo ]; then (cd "$OP" && sudo docker compose -p "$PROJECT" "$@")
  else
    docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$OP:$OP" -w "$OP" docker:cli \
      compose -p "$PROJECT" "$@"
  fi
}

cleanup() {
  local rc=$?
  if [ "$rc" -ne 0 ] && [ "${KEEP:-}" = 1 ]; then
    echo "KEEP=1: left $WORK and the compose project $PROJECT (docker compose -p $PROJECT down -v)"
  else
    [ -f "$OP/docker-compose.yml" ] && compose down -v --timeout 5 > /dev/null 2>&1
    root_sh 'rm -rf "$1"' _ "$WORK" > /dev/null 2>&1
    rm -rf "$WORK" 2> /dev/null # in container mode $WORK is the mount point: it is left empty, and is yours
  fi
  [ -n "$FAKES_PID" ] && { kill "$FAKES_PID" 2>/dev/null; wait "$FAKES_PID" 2>/dev/null; }
  exit "$rc"
}
trap cleanup EXIT

# Reads a root-only file of the container folder (radius.log, authorize.log) to stdout
root_cat() { root_sh "cat '$OP/$1'"; }

fail() {
  echo "FAIL $1: $2"
  echo "--- radius.log tail ---"; root_cat radius.log 2>/dev/null | tail -40
  echo "--- authorize.log tail ---"; root_cat authorize.log 2>/dev/null | tail -20
  echo "--- ct-radius-refresh log tail ---"; docker logs "$REFRESH_CONTAINER" 2>&1 | tail -20
  echo "--- ct-radius-server log tail ---"; docker logs "$SERVER_CONTAINER" 2>&1 | tail -20
  echo "--- fakes.log tail ---"; tail -20 "$RUN/fakes.log"
  [ -n "${OUT:-}" ] && { echo "--- eapol_test tail ---"; echo "$OUT" | grep -v -i password | tail -25; }
  exit 1
}
step() { echo "== $*"; }

# 1) Image
if [ "$BUILD" = 1 ]; then
  step "build the image"
  "$REPO/setup/build-docker.sh" > "$WORK/build.log" 2>&1 || { tail -40 "$WORK/build.log"; echo "image build failed"; exit 1; }
fi
docker image inspect "$IMAGE" > /dev/null 2>&1 || { echo "image $IMAGE not found (run without --no-build)"; exit 2; }

# 2) Fakes of ChurchTools and the ct-pass-store backend on 127.0.0.1
step "start the fakes"
(cd "$REPO/typescript" && exec "$NODE" --import tsx tests/e2e/fakeServices.ts --dir "$RUN") > "$RUN/fakes.log" 2>&1 &
FAKES_PID=$!
for _ in $(seq 1 300); do
  [ -f "$RUN/control.url" ] && break
  kill -0 "$FAKES_PID" 2>/dev/null || { tail -30 "$RUN/fakes.log"; echo "fakeServices.ts died on startup"; exit 1; }
  sleep 0.2
done
[ -f "$RUN/control.url" ] || { tail -30 "$RUN/fakes.log"; echo "fakeServices.ts did not become ready"; exit 1; }
CONTROL="$(cat "$RUN/control.url")"
jget() { # $1 file, $2 dotted path
  "$NODE" -e 'let v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));for(const k of process.argv[2].split("."))v=v[k];if(v===undefined)process.exit(1);console.log(v)' "$1" "$2"
}

# 3) The container folder, as in docs/setup.md
step "generate the container folder"
printf '%s\n' "$OP" | "$REPO/setup/generate-necessary-files.sh" > "$WORK/generate.log" 2>&1 \
  || { cat "$WORK/generate.log"; echo "generate-necessary-files.sh failed"; exit 1; }
for f in config.json .env clients.conf docker-compose.yml refresh-now.sh logrotate.conf radius.log authorize.log; do
  [ -f "$OP/$f" ] || { cat "$WORK/generate.log"; echo "generate-necessary-files.sh did not create $f"; exit 1; }
done

# Secrets of this run that the fakes don't hand out: the server key's passphrase and the RADIUS shared secret
SERVER_KEY_PWD="Snt-serverkey-$(openssl rand -hex 12)"
RADIUS_SECRET="Snt-radius-$(openssl rand -hex 12)"

# .env: the fakes' values, the server key's passphrase, and container and project names that can't clash with an
# installation (refresh-now.sh runs `docker compose` without -p, so the project name must come from .env).
# Written into the file generate-necessary-files.sh created (mode 600), so the mode stays.
cat "$RUN/.env" - > "$OP/.env" <<EOE
CT_RADIUS_PRIVATE_SERVER_KEY_PWD="$SERVER_KEY_PWD"
CT_RADIUS_SERVER_CONTAINER=$SERVER_CONTAINER
CT_RADIUS_REFRESH_CONTAINER=$REFRESH_CONTAINER
COMPOSE_PROJECT_NAME=$PROJECT
EOE

# config.json: the fakes' config with the paths inside the container
"$NODE" -e '
  const fs = require("fs");
  const c = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  c["ct-groups"].pathToCacheFile = "/ct-radius/cache/groups-cache.sqlite";
  c["ct-groups"].credentials.pathToPrivateDecryptionKey = "/ct-radius/decryption.pem";
  c["ct-groups"].credentials.pathToMachineClientKey = "/ct-radius/machine-client.pem";
  c["ct-guests"].cachePath = "/ct-radius/cache/guest-cache.sqlite";
  fs.writeFileSync(process.argv[2], JSON.stringify(c, null, 2) + "\n");' "$RUN/config.json" "$OP/config.json"
cp "$RUN/decryption.pem" "$OP/decryption.pem"

# clients.conf: this host only
cat > "$OP/clients.conf" <<EOC
client localhost {
    ipaddr = 127.0.0.1
    secret = $RADIUS_SECRET
}
EOC

# Server certificate from a throw-away CA, the key encrypted with CT_RADIUS_PRIVATE_SERVER_KEY_PWD (2 days)
step "create the server certificate"
CERTS="$WORK/certs"; mkdir -p "$CERTS"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=ct-radius-login-test-ca" \
  -keyout "$CERTS/ca.key" -out "$CERTS/ca.pem" 2>/dev/null || { echo "openssl failed (CA)"; exit 1; }
cp "$CERTS/ca.pem" "$OP/ca.pem" # eapol_test reads the copy in certs/: set-permissions.sh makes this one root's
openssl req -newkey rsa:2048 -subj "/CN=ct-radius-login-test-server" -passout "file:/dev/stdin" \
  -keyout "$OP/server.key" -out "$CERTS/server.csr" <<<"$SERVER_KEY_PWD" 2>/dev/null || { echo "openssl failed (key)"; exit 1; }
printf 'extendedKeyUsage=serverAuth\nsubjectAltName=DNS:ct-radius-login-test-server\n' > "$CERTS/ext.cnf"
openssl x509 -req -days 2 -in "$CERTS/server.csr" -CA "$CERTS/ca.pem" -CAkey "$CERTS/ca.key" \
  -CAcreateserial -CAserial "$CERTS/ca.srl" -extfile "$CERTS/ext.cnf" -out "$OP/server.pem" 2>/dev/null || { echo "openssl failed (cert)"; exit 1; }
grep -q 'ENCRYPTED' "$OP/server.key" || { echo "the server key is not encrypted"; exit 1; }

# keygen in the image, as docs/setup.md runs it; the public key it prints is registered in the fake backend
step "keygen"
KEYGEN_OUT="$(docker run --rm -v "$OP:/out" -v "$OP/.env:/in/.env:ro" "$IMAGE" \
  node /ct-radius/dist/index.js keygen --out /out/machine-client.pem --env /in/.env 2>&1)" \
  || { echo "$KEYGEN_OUT"; echo "keygen failed"; exit 1; }
PUBLIC_KEY="$(sed -n 's/^Public key: *//p' <<<"$KEYGEN_OUT")"
[ -n "$PUBLIC_KEY" ] || { echo "$KEYGEN_OUT"; echo "keygen printed no public key"; exit 1; }
"$NODE" -e 'fetch(process.argv[1] + "/machine-client", {method: "POST", headers: {"content-type": "application/json"},
  body: JSON.stringify({id: "ct-radius", publicKey: process.argv[2]})}).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))' \
  "$CONTROL" "$PUBLIC_KEY" || { echo "registering the machine client in the fake backend failed"; exit 1; }

# The test-only override (see the header). Its files hold no secret.
cp "$RUN/ca.pem" "$OP/fakes-ca.pem"
EXEC='/usr/bin/node /ct-radius/dist/index.js --log /ct-radius/authorize.log --config /ct-radius/config.json --env /ct-radius/.env'
sed "s#\`$EXEC #\`/usr/bin/env NODE_EXTRA_CA_CERTS=/ct-radius/fakes-ca.pem $EXEC #" \
  "$REPO/freeradius-configs/inner-tunnel" > "$OP/inner-tunnel.test"
[ "$(grep -c 'NODE_EXTRA_CA_CERTS=/ct-radius/fakes-ca.pem /usr/bin/node' "$OP/inner-tunnel.test")" -eq 2 ] \
  || { echo "the exec lines in freeradius-configs/inner-tunnel were not found twice; did their format change?"; exit 1; }
diff <(sed 's#/usr/bin/env NODE_EXTRA_CA_CERTS=/ct-radius/fakes-ca.pem ##' "$OP/inner-tunnel.test") \
  "$REPO/freeradius-configs/inner-tunnel" > /dev/null || { echo "inner-tunnel.test differs by more than the CA variable"; exit 1; }
chmod 644 "$OP/fakes-ca.pem" "$OP/inner-tunnel.test"
# The healthcheck: the shipped command plus a short limit (1 minute instead of 45)
SHIPPED_TEST="$(sed -n 's/^      test: \(\[.*"health".*\]\)$/\1/p' "$OP/docker-compose.yml")"
[ "$(grep -c '"health"' <<<"$SHIPPED_TEST")" -eq 1 ] || { echo "no single healthcheck test line in docker-compose.yml"; exit 1; }
HEALTH_TEST="$("$NODE" -e 'console.log(JSON.stringify([...JSON.parse(process.argv[1]), "--max-age-minutes", "1"]).replace(/,/g, ", "))' "$SHIPPED_TEST")"
cat > "$OP/docker-compose.override.yml" <<EOY
# Test only (docker/compose-login-test.sh): the fakes' CA, host network, a short healthcheck
services:
  ct-radius-server:
    network_mode: host
    ports: !reset []
    volumes:
      - './fakes-ca.pem:/ct-radius/fakes-ca.pem:ro'
      - './inner-tunnel.test:/etc/freeradius/3.0/sites-available/inner-tunnel:ro'
  ct-radius-refresh:
    network_mode: host
    environment:
      NODE_EXTRA_CA_CERTS: /ct-radius/fakes-ca.pem
    volumes:
      - './fakes-ca.pem:/ct-radius/fakes-ca.pem:ro'
    healthcheck:
      test: $HEALTH_TEST
      interval: 3s
      start_period: 0s
      retries: 1
EOY

# 4) set-permissions.sh, as the operator runs it (it calls sudo itself)
# "y": install the log rotation, into a folder of this run instead of the host's /etc/logrotate.d
ROTATION="$WORK/logrotate.d"; mkdir -p "$ROTATION"
step "set-permissions.sh ($ROOT)"
if [ "$ROOT" = sudo ]; then
  printf '%s\ny\n' "$OP" | LOGROTATE_DIR="$ROTATION" "$REPO/setup/set-permissions.sh" > "$WORK/permissions.log" 2>&1
else
  root_sh 'printf "#!/bin/sh\nexec \"\$@\"\n" > /usr/local/bin/sudo && chmod 755 /usr/local/bin/sudo &&
           printf "%s\ny\n" "$1" | LOGROTATE=/bin/true LOGROTATE_DIR="$3" bash "$2"' _ "$OP" "$REPO/setup/set-permissions.sh" "$ROTATION" > "$WORK/permissions.log" 2>&1
fi || { cat "$WORK/permissions.log"; echo "set-permissions.sh failed"; exit 1; }
grep -q 'File not found' "$WORK/permissions.log" && { cat "$WORK/permissions.log"; echo "set-permissions.sh missed a file"; exit 1; }
[ "$(stat -c '%a %u %g' "$ROTATION/ct-radius" 2>/dev/null)" = '644 0 0' ] \
  || { cat "$WORK/permissions.log"; echo "set-permissions.sh did not install the log rotation"; exit 1; }
[ -r "$OP/.env" ] && [ "$ROOT" = sudo ] && [ "$(id -u)" != 0 ] && { echo ".env is still readable for $(id -un)"; exit 1; }

# 5) Start
step "docker compose up"
compose up -d > "$WORK/up.log" 2>&1 || { cat "$WORK/up.log"; fail start "docker compose up failed"; }
for _ in $(seq 1 60); do
  root_cat radius.log 2>/dev/null | grep -q "Ready to process requests" && break
  [ "$(docker inspect -f '{{.State.Running}}' "$SERVER_CONTAINER" 2>/dev/null)" = true ] || fail start "ct-radius-server is not running"
  sleep 1
done
root_cat radius.log | grep -q "Ready to process requests" || fail start "FreeRADIUS did not become ready"

# 6) Logins (checks 1-4)
# shellcheck source=../freeradius-configs/tests/eapol-lib.sh
. "$REPO/freeradius-configs/tests/eapol-lib.sh"
EAP_WORK="$WORK"; EAP_CA="$CERTS/ca.pem"; EAP_SECRET="$RADIUS_SECRET"
user() { jget "$RUN/seed.json" "users.$1.username"; }
secret() { jget "$RUN/sentinels.json" "secrets.$1"; }
MEMBER_VLAN="$(jget "$RUN/seed.json" memberVlan)"; GUEST_VLAN="$(jget "$RUN/seed.json" guestVlan)"

login "$(user anna)" "$(secret annaPassword)"; check_login 1 SUCCESS "$MEMBER_VLAN"
echo "OK   1  member accepted with VLAN $MEMBER_VLAN"
login "$(user anna)" 'WrongPassword1!'; check_login 2 FAILURE -
echo "OK   2  wrong password rejected"
login "$(user unknown)" 'Whatever1!'; check_login 3 FAILURE -
echo "OK   3  unknown user rejected"
login "$(user guestValid)" "$(secret guestPassword1)"; check_login 4 SUCCESS "$GUEST_VLAN"
echo "OK   4  guest accepted with VLAN $GUEST_VLAN"
OUT=""
# radius.log has one line with the result of each login
for line in "accepted:$(user anna)" "rejected (wrong password):$(user anna)" \
  "rejected (refused by ct-radius, see authorize.log):$(user unknown)" "accepted:$(user guestValid)"; do
  n="$(root_cat radius.log | grep -F " : Auth: Login ${line%%:*}: device " | grep -c ", user '${line##*:}'\$")"
  [ "$n" -eq 1 ] || fail 4 "radius.log has $n lines '${line%%:*}' for ${line##*:}, expected 1"
done
[ "$(root_sh 'stat -c "%a %g" "$1"' _ "$OP/radius.log")" = "660 $SVC_UID" ] || fail 4 "the mode or group of radius.log changed"

# Check 5: accounting from an access point gets its answer, and FreeRADIUS writes no accounting files (they would grow
#    without rotation). radclient runs in the server container (host network); the secret goes through a file.
ACCT="$(docker exec -i "$SERVER_CONTAINER" sh -c '
  umask 077; cat > /tmp/acct-secret
  printf "User-Name = \"acct-probe\"\nAcct-Status-Type = Start\nAcct-Session-Id = \"probe-1\"\nNAS-IP-Address = 127.0.0.1\n" \
    | radclient -r 1 -t 3 -S /tmp/acct-secret 127.0.0.1:1813 acct; rc=$?; rm -f /tmp/acct-secret; exit $rc' \
  2>&1 <<<"$RADIUS_SECRET")" \
  || fail 5 "no Accounting-Response: $ACCT"
grep -q 'Accounting-Response' <<<"$ACCT" || fail 5 "no Accounting-Response: $ACCT"
docker exec "$SERVER_CONTAINER" sh -c 'test ! -e /var/log/freeradius/radacct' \
  || fail 5 "FreeRADIUS wrote accounting files to /var/log/freeradius/radacct"
echo "OK   5  accounting answered, no accounting files written"

# Check 6: the refresh service loaded both lists into the cache volume, as the service user, owner-only
for _ in $(seq 1 60); do
  logs="$(docker logs "$REFRESH_CONTAINER" 2>&1)"
  grep -qF 'Refresh of module ct-groups succeeded' <<<"$logs" && grep -qF 'Refresh of module ct-guests succeeded' <<<"$logs" && break
  sleep 1
done
grep -qF 'Refresh of module ct-groups succeeded' <<<"$logs" && grep -qF 'Refresh of module ct-guests succeeded' <<<"$logs" \
  || fail refresh "ct-radius-refresh did not report both refreshes as succeeded"
files="$(docker run --rm -v "${PROJECT}_ct-radius-cache:/cache:ro" --entrypoint stat "$IMAGE" -c '%n %u %a' \
  /cache/groups-cache.sqlite /cache/guest-cache.sqlite 2>&1)" || fail refresh "a snapshot file is missing: $files"
while read -r name uid mode; do
  [ "$uid" = "$SVC_UID" ] || fail refresh "$name belongs to uid $uid, not $SVC_UID"
  case "$mode" in [0-7]00) ;; *) fail refresh "$name has mode $mode (readable by others)" ;; esac
done <<<"$files"
echo "OK   6  ct-radius-refresh wrote both snapshots (uid $SVC_UID, owner-only)"

# Check 7: the refresh container holds only the ChurchTools URL and token (issue #5). Names only, never values.
for name in CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD CT_GROUPS_MACHINE_CLIENT_KEY_PWD CT_RADIUS_PRIVATE_SERVER_KEY_PWD; do
  if docker exec "$REFRESH_CONTAINER" printenv "$name" > /dev/null 2>&1; then fail 7 "ct-radius-refresh has $name in its environment"; fi
done
for name in CT_SERVER_URL CT_API_TOKEN; do
  docker exec "$REFRESH_CONTAINER" printenv "$name" > /dev/null 2>&1 || fail 7 "ct-radius-refresh lacks $name"
done
# positive control: a failing `docker exec ... test` must not pass as "file absent"
docker exec "$REFRESH_CONTAINER" test -e /ct-radius/config.json || fail 7 "cannot check files in ct-radius-refresh (no config.json seen)"
for file in /ct-radius/.env /ct-radius/machine-client.pem /ct-radius/decryption.pem; do
  if docker exec "$REFRESH_CONTAINER" test -e "$file"; then fail 7 "ct-radius-refresh has $file"; fi
done
echo "OK   7  ct-radius-refresh has only the ChurchTools URL and token: no key, no .env, no passphrase"

# Checks 8-10: the healthcheck of ct-radius-refresh
health() { docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$REFRESH_CONTAINER" 2>/dev/null; }
wait_health() { # $1 wanted status, $2 seconds, $3 check
  local _
  for _ in $(seq 1 "$2"); do [ "$(health)" = "$1" ] && return 0; sleep 1; done
  fail "$3" "ct-radius-refresh is '$(health)', not '$1', after $2 s"
}
ct_down() { # $1 true|false
  "$NODE" -e 'fetch(process.argv[1] + "/down", {method: "POST", headers: {"content-type": "application/json"},
    body: JSON.stringify({service: "ct", down: process.argv[2] === "true"})}).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))' \
    "$CONTROL" "$1" || fail health "switching the fake ChurchTools failed"
}
# The operator's manual refresh: refresh-now.sh with sudo; in container mode its command through docker:cli (no
# bash there), like the script without -p. Its output is kept for the secret guard.
refresh_now() {
  if [ "$ROOT" = sudo ]; then (cd "$OP" && sudo ./refresh-now.sh)
  else # what refresh-now.sh runs, also without -p
    docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$OP:$OP" -w "$OP" docker:cli \
      compose exec -T ct-radius-refresh node /ct-radius/dist/index.js refresh --config /ct-radius/config.json
  fi >> "$WORK/refresh-now.out" 2>&1
}
: > "$WORK/refresh-now.out"

wait_health healthy 120 8
echo "OK   8  ct-radius-refresh is healthy"

ct_down true
wait_health unhealthy 150 9
refresh_now && { ct_down false; fail 9 "the manual refresh succeeded although ChurchTools was down"; }
sleep 6
[ "$(health)" = unhealthy ] || { ct_down false; fail 9 "ct-radius-refresh turned '$(health)' after a failed refresh"; }
grep -qF 'Refresh of module ct-groups failed' "$WORK/refresh-now.out" || {
  ct_down false; tail -5 "$WORK/refresh-now.out" | cut -c1-300; fail 9 "the manual refresh did not report the failure"; }
echo "OK   9  ChurchTools down: unhealthy once the lists are older than the limit; the manual refresh fails"

ct_down false
refresh_now || fail 10 "the manual refresh failed with ChurchTools back"
wait_health healthy 30 10
echo "OK   10 ChurchTools back: the manual refresh succeeds, healthy again"

# Check 11, secret guard: no secret value and no NT hash in radius.log, authorize.log, the container logs, the healthcheck
#    output and the manual refreshes' output
SENTINELS="$("$NODE" -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  for (const [n,v] of Object.entries(j.secrets)) console.log(n+"\t"+v);
  for (const [n,v] of Object.entries(j.ntHashes)) console.log(n+" (NT hash)\t"+v);' "$RUN/sentinels.json")"
SENTINELS+=$'\n'"CT_RADIUS_PRIVATE_SERVER_KEY_PWD"$'\t'"$SERVER_KEY_PWD"$'\n'"RADIUS shared secret"$'\t'"$RADIUS_SECRET"
hits=0
for source in radius.log authorize.log "$SERVER_CONTAINER" "$REFRESH_CONTAINER" healthcheck refresh-now; do
  case "$source" in
    *.log) text="$(root_cat "$source")" ;;
    healthcheck) text="$(docker inspect -f '{{json .State.Health.Log}}' "$REFRESH_CONTAINER")" ;;
    refresh-now) text="$(cat "$WORK/refresh-now.out")" ;;
    *) text="$(docker logs "$source" 2>&1)" ;;
  esac
  [ -n "$text" ] || { [ "$source" = "$SERVER_CONTAINER" ] && continue; fail secrets "$source is empty, the guard would see nothing"; }
  while IFS=$'\t' read -r name value; do
    if grep -aqiF -e "$value" <<<"$text"; then echo "FAIL secrets: '$name' found in $source"; hits=1; fi
  done <<<"$SENTINELS"
done
[ "$hits" -eq 0 ] || exit 1
echo "OK   11 no secret in radius.log, authorize.log, the container logs, the healthcheck or refresh output"

# Check 12: the start check (docker/Dockerfile) found the keys and passphrases and said so in the container log
docker logs "$SERVER_CONTAINER" 2>&1 | grep -qF 'ct-radius check: OK' \
  || fail 12 "no 'ct-radius check: OK' line in the ct-radius-server log"
docker logs "$SERVER_CONTAINER" 2>&1 | grep -qF 'ct-radius check failed' && fail 12 "the start check of ct-radius-server failed"
echo "OK   12 the start check of ct-radius-server loaded the keys and passphrases"
# Check 13: the installed rotation with the real logrotate (-f: now, not after a day). In container mode logrotate comes
#    from the Ubuntu package, in a small image that Docker keeps in its cache. The second run compresses the first copies.
LOGROTATE_IMAGE="ct-radius-login-test-logrotate"
if [ "$ROOT" = container ]; then
  printf 'FROM ubuntu:24.04\nRUN apt-get update && apt-get install -y --no-install-recommends logrotate\n' \
    | docker build -t "$LOGROTATE_IMAGE" - > "$WORK/logrotate-image.log" 2>&1 \
    || { tail -10 "$WORK/logrotate-image.log"; fail 13 "building the image with logrotate failed"; }
fi
rotate() {
  if [ "$ROOT" = sudo ]; then sudo logrotate -f -s "$WORK/logrotate.state" "$ROTATION/ct-radius"
  else
    docker run --rm -v "$WORK:$WORK" "$LOGROTATE_IMAGE" logrotate -f -s "$WORK/logrotate.state" "$ROTATION/ct-radius"
  fi > "$WORK/logrotate.log" 2>&1 && [ ! -s "$WORK/logrotate.log" ] || { cat "$WORK/logrotate.log"; fail 13 "logrotate failed"; }
}
before="$(root_sh 'cat "$1" | sha256sum' _ "$OP/authorize.log")"
# FreeRADIUS makes radius.log its own, so compare with the owner before the rotation instead of a fixed one
owners() { root_sh 'cd "$1" && shift && stat -c "%a %u %g" "$@"' _ "$OP" "$@"; }
owned="$(owners radius.log authorize.log)"
rotate
[ "$(root_sh 'cat "$1/radius.log" "$1/authorize.log" | wc -c' _ "$OP")" -eq 0 ] || fail 13 "the logs were not emptied"
got="$(owners radius.log authorize.log)"; [ "$got" = "$owned" ] || fail 13 "the logs' mode or owner changed: $got"
got="$(owners radius.log.1 authorize.log.1)"; [ "$got" = "$owned" ] || fail 13 "the copies have another mode or owner: $got"
grep -qvE "^660 [0-9]+ $SVC_UID\$" <<<"$owned" && fail 13 "the logs are not group $SVC_UID's with mode 660: $owned"
[ "$(root_sh 'cat "$1" | sha256sum' _ "$OP/authorize.log.1")" = "$before" ] || fail 13 "authorize.log.1 is not the old authorize.log"
root_cat radius.log.1 | grep -qF ' : Auth: Login accepted: device ' || fail 13 "radius.log.1 lacks the old logins"
login "$(user unknown)" 'Whatever1!'; check_login 13 FAILURE -
OUT=""
[ "$(root_cat radius.log | grep -cF ' : Auth: Login rejected (refused by ct-radius, see authorize.log): ')" -eq 1 ] \
  || fail 13 "the login after the rotation is not in radius.log"
root_cat authorize.log | grep -q . || fail 13 "ct-radius did not write into the emptied authorize.log"
for log in radius.log authorize.log; do
  [ "$(root_sh 'head -c 1 "$1" | od -An -tx1 | tr -d " "' _ "$OP/$log")" != 00 ] || fail 13 "$log has a hole after the rotation"
done
rotate
root_sh 'gzip -dc "$1"' _ "$OP/radius.log.2.gz" | grep -qF ' : Auth: Login accepted: device ' || fail 13 "radius.log.2.gz lacks the old logins"
echo "OK   13 the installed log rotation keeps the old lines and logins go on into the emptied logs"
echo "All 13 container checks passed."
