#!/bin/bash
# Runs FreeRADIUS locally with the real freeradius-configs and checks the login scenarios with
# eapol_test (PEAP / MSCHAPv2). Never contacts ChurchTools or any backend.
#
#   run-eap-tests.sh          42 scenarios against fake-ct-radius.sh (the exec contract and the answer cache)
#   run-eap-tests.sh --real   14 scenarios against the real, freshly built ct-radius (typescript/dist) and local
#                             fakes of ChurchTools and the ct-pass-store backend (typescript/tests/e2e/fakeServices.ts),
#                             then the exec time limit and the secret-in-log guard
set -u
MODE=fake
case "${1:-}" in
  "") ;;
  --real) MODE=real ;;
  *) echo "usage: $0 [--real]"; exit 2 ;;
esac
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
CACHE="$HERE/.cache"
ROOT="$CACHE/root"
RADDB="$CACHE/raddb"
RUN="$CACHE/real"
EXEC_LIMIT_MS=8000
mkdir -p "$CACHE"

# 1) FreeRADIUS binaries from the Ubuntu packages, unpacked without root
if [ ! -x "$ROOT/usr/sbin/freeradius" ]; then
  mkdir -p "$CACHE/debs" "$ROOT"
  (cd "$CACHE/debs" && apt-get download freeradius freeradius-common freeradius-config libfreeradius3) || exit 2
  for d in "$CACHE"/debs/*.deb; do dpkg -x "$d" "$ROOT" || exit 2; done
fi

# 2) Fresh raddb on every run
rm -rf "${RADDB:?}"
cp -r "$ROOT/etc/freeradius/3.0" "$RADDB"
sed -i -E \
  -e "s|^logdir = .*|logdir = $CACHE/log|" \
  -e "s|^raddbdir = .*|raddbdir = $RADDB|" \
  -e "s|^run_dir = .*|run_dir = $CACHE/run|" \
  -e "s|^libdir = .*|libdir = $ROOT/usr/lib/freeradius|" \
  -e 's|^(\s*)user = freerad|\1#user = freerad|' \
  -e 's|^(\s*)group = freerad|\1#group = freerad|' \
  "$RADDB/radiusd.conf"
mkdir -p "$CACHE/log" "$CACHE/run"
LOGIN_LOG="$CACHE/log/radius.log"; rm -f "$LOGIN_LOG" # only the line per login: the server itself logs to server.log
rm -f "$RADDB"/mods-enabled/* "$RADDB"/sites-enabled/*
for m in always attr_filter chap date detail detail.log digest dynamic_clients echo exec expiration expr files linelog logintime mschap ntlm_auth pap passwd preprocess radutmp realm replicate soh sradutmp totp unix unpack utf8; do
  ln -s "../mods-available/$m" "$RADDB/mods-enabled/$m"
done
cp "$REPO/freeradius-configs/default" "$RADDB/sites-enabled/default"
cp "$REPO/freeradius-configs/inner-tunnel" "$RADDB/sites-enabled/inner-tunnel"
cp "$REPO/freeradius-configs/dictionary" "$RADDB/dictionary"
cp "$REPO/freeradius-configs/eap" "$RADDB/mods-enabled/eap"
if [ -f "$REPO/freeradius-configs/ct_answer_cache" ]; then
  cp "$REPO/freeradius-configs/ct_answer_cache" "$RADDB/mods-enabled/ct_answer_cache"
fi
cp "$REPO/freeradius-configs/ct_login_counters" "$RADDB/mods-enabled/ct_login_counters"
cp "$REPO/freeradius-configs/ct_login_limits" "$RADDB/policy.d/ct_login_limits"
cp "$REPO/freeradius-configs/ct_login_log" "$RADDB/mods-enabled/ct_login_log"
cp "$REPO/freeradius-configs/ct_login_result" "$RADDB/policy.d/ct_login_result"
# No waiting time for each reject
sed -i -E 's/^(\s*reject_delay = )1$/\10/' "$RADDB/radiusd.conf"
# The same changes of radiusd.conf as in docker/Dockerfile
sed -i -E 's/^(\s*max_servers = )[0-9]+$/\18/' "$RADDB/radiusd.conf"
grep -qE '^\s*max_servers = 8$' "$RADDB/radiusd.conf" || { echo "max_servers was not set"; exit 2; }
sed -i -E -e 's/^(proxy_requests\s*= )yes$/\1no/' -e '/^\$INCLUDE proxy\.conf$/d' "$RADDB/radiusd.conf"
grep -qE '^proxy_requests\s*= no$' "$RADDB/radiusd.conf" && ! grep -qE '^\s*\$INCLUDE proxy' "$RADDB/radiusd.conf" || { echo "proxying was not switched off"; exit 2; }
sed -i -E 's/^(\s*require_message_authenticator = )auto$/\1yes/' "$RADDB/radiusd.conf"
grep -qE '^\s*require_message_authenticator = yes$' "$RADDB/radiusd.conf" || { echo "require_message_authenticator was not set"; exit 2; }
cat > "$RADDB/clients.conf" <<'EOC'
client localhost {
    ipaddr = 127.0.0.1
    secret = testing123
}
# The exception docs/setup.md names for devices whose server test has no Message-Authenticator
client exception {
    ipaddr = 127.0.0.2
    secret = testing123
    require_message_authenticator = no
}
EOC

# Test CA and server certificate (2 days)
CERTS="$RADDB/certs"
rm -rf "${CERTS:?}"; mkdir -p "$CERTS"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=ct-radius-test-ca" \
  -keyout "$CERTS/ca.key" -out "$CERTS/ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -subj "/CN=ct-radius-test-server" -passout pass:spikepw \
  -keyout "$CERTS/server.key" -out "$CERTS/server.csr" 2>/dev/null
printf 'extendedKeyUsage=serverAuth\nsubjectAltName=DNS:ct-radius-test-server\n' > "$CERTS/ext.cnf"
openssl x509 -req -days 2 -in "$CERTS/server.csr" -CA "$CERTS/ca.pem" -CAkey "$CERTS/ca.key" \
  -CAcreateserial -extfile "$CERTS/ext.cnf" -out "$CERTS/server.pem" 2>/dev/null

SERVER_PID=""; FAKES_PID=""
cleanup() {
  [ -n "$SERVER_PID" ] && { kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; }
  [ -n "$FAKES_PID" ] && { kill "$FAKES_PID" 2>/dev/null; wait "$FAKES_PID" 2>/dev/null; }
}
trap cleanup EXIT

# 3) Point the exec line at the fake ct-radius or at the real one, shorten the cache TTL to 12 s (real: 6 s)
EXEC_PATTERN='/usr/bin/node /ct-radius/dist/index.js --log [^ ]+ --config [^ ]+ --env [^ ]+'
if [ "$MODE" = fake ]; then
  EXEC_CMD="$HERE/fake-ct-radius.sh"
else
  NODE="$(command -v node)" || { echo "node not found on PATH"; exit 2; }
  (cd "$REPO/typescript" && npm run build --silent) || { echo "npm run build failed in typescript/"; exit 2; }
  rm -rf "${RUN:?}"; mkdir -p "$RUN"
  (cd "$REPO/typescript" && exec "$NODE" --import tsx tests/e2e/fakeServices.ts --dir "$RUN") > "$RUN/fakes.log" 2>&1 &
  FAKES_PID=$!
  for _ in $(seq 1 300); do
    [ -f "$RUN/control.url" ] && break
    kill -0 "$FAKES_PID" 2>/dev/null || { echo "fakeServices.ts died on startup"; tail -30 "$RUN/fakes.log"; exit 2; }
    sleep 0.2
  done
  [ -f "$RUN/control.url" ] || { echo "fakeServices.ts did not become ready"; tail -30 "$RUN/fakes.log"; exit 2; }
  CONTROL="$(cat "$RUN/control.url")"
  # Timing wrapper in front of the real command: one "start" line per run, an "end" line with the duration.
  # ct-radius' stderr goes to a file the secret guard searches (FreeRADIUS drops it outside debug mode);
  # stdout stays untouched, it is the answer for FreeRADIUS.
  # FreeRADIUS gives the program no environment of its own, so the wrapper uses bash builtins only.
  cat > "$RUN/timed-exec.sh" <<EOW
#!/bin/bash
t0=\${EPOCHREALTIME/./}
echo "start \$t0 \$\$" >> "$RUN/exec-times.log"
"\$@" 2>> "$RUN/ct-radius.stderr"
rc=\$?
t1=\${EPOCHREALTIME/./}
echo "end \$t0 \$\$ \$(( (t1 - t0) / 1000 )) rc=\$rc" >> "$RUN/exec-times.log"
exit \$rc
EOW
  chmod +x "$RUN/timed-exec.sh"
  : > "$RUN/exec-times.log"; : > "$RUN/authorize.log"; : > "$RUN/ct-radius.stderr"
  EXEC_CMD="$RUN/timed-exec.sh /usr/bin/env NODE_EXTRA_CA_CERTS=$RUN/ca.pem $NODE $REPO/typescript/dist/index.js --log $RUN/authorize.log --config $RUN/config.json --env $RUN/.env"
fi
sed -i -E "s#$EXEC_PATTERN#$EXEC_CMD#" "$RADDB/sites-enabled/inner-tunnel"
if grep -q '/ct-radius/dist/index.js' "$RADDB/sites-enabled/inner-tunnel" \
  || [ "$(grep -cF -- "$EXEC_CMD --username" "$RADDB/sites-enabled/inner-tunnel")" -ne 2 ]; then
  echo "The exec line in inner-tunnel was not replaced twice; did its format change?"; exit 2
fi
if [ -f "$RADDB/mods-enabled/ct_answer_cache" ]; then
  # inner-tunnel shortens an entry only below the cache's own ttl
  ttl="$(sed -nE 's/^\s*ttl = ([0-9]+)$/\1/p' "$RADDB/mods-enabled/ct_answer_cache")"
  grep -qF "if (&control:Tmp-Integer-0 < $ttl) {" "$RADDB/sites-enabled/inner-tunnel" \
    || { echo "inner-tunnel compares with another value than the ttl ($ttl) of ct_answer_cache"; exit 2; }
  sed -i -E "s/^(\s*ttl = )[0-9]+/\1$([ "$MODE" = fake ] && echo 12 || echo 6)/" "$RADDB/mods-enabled/ct_answer_cache"
fi

# Fake mode: a pause after failed logins of 20 s instead of 5 minutes
PAUSE=20
if [ "$MODE" = fake ]; then
  sed -i "s/&Cache-TTL := -300$/\&Cache-TTL := -$PAUSE/" "$RADDB/policy.d/ct_login_limits"
  [ "$(grep -c "&Cache-TTL := -$PAUSE$" "$RADDB/policy.d/ct_login_limits")" -eq 2 ] || { echo "the pause was not replaced twice"; exit 2; }
  grep -q '&Cache-TTL := -86400$' "$RADDB/policy.d/ct_login_limits" || { echo "a device is not known for 24 hours"; exit 2; }
  # eapol_test always sends a Calling-Station-Id: drop the one of this device, as if the access point sent none
  NO_ID='02:00:00:00:00:ff'
  sed -i '0,/^        filter_username$/s//        if (\&Calling-Station-Id == "02-00-00-00-00-FF") {\n            update request {\n                \&Calling-Station-Id !* ANY\n            }\n        }\n        filter_username/' "$RADDB/sites-enabled/default"
  grep -q '02-00-00-00-00-FF' "$RADDB/sites-enabled/default" || { echo "the test device without an ID was not added"; exit 2; }
fi

# Fake mode: before each login's key is built, fill the buffer FreeRADIUS hands to functions like %{tolower:...} with
# backslashes and free it. With one function inside another FreeRADIUS 3.2.5 also reads the unused rest of that buffer, and
# a backslash in its last byte makes the result empty. In operation that byte is random: a few logins in a thousand fail.
if [ "$MODE" = fake ]; then
  fill="$(printf '%%{control:Tmp-String-9}%.0s' {1..9})"
  cat > "$CACHE/fill-buffer" <<EOF
    update control {
        &Tmp-String-9 := "$(printf '\\\\%.0s' {1..240})"
    }
    if ("%{tolower:$fill}" == "") {
        noop
    }
EOF
  sed -i "/^ct_login_limits {$/r $CACHE/fill-buffer" "$RADDB/policy.d/ct_login_limits"
  grep -qF "%{tolower:$fill}" "$RADDB/policy.d/ct_login_limits" || { echo "the buffer is not filled before a login"; exit 2; }
fi

# 4) Start the server. The fake run logs debug output like -X, but keeps the threads. The real run logs as in production (no debug output): FreeRADIUS' debug log shows
#    ct-radius' answer, the cleartext password, and its log is searched for secrets below.
: > "$CACHE/server.log"
if [ "$MODE" = fake ]; then FR_LOG=(-fxx -l "$CACHE/server.log"); else FR_LOG=(-f -l "$CACHE/server.log"); fi
LD_LIBRARY_PATH="$ROOT/usr/lib/freeradius" CT_RADIUS_PRIVATE_SERVER_KEY_PWD=spikepw \
  "$ROOT/usr/sbin/freeradius" "${FR_LOG[@]}" -D "$ROOT/usr/share/freeradius" -d "$RADDB" >> "$CACHE/server.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 60); do
  grep -q "Ready to process requests" "$CACHE/server.log" && break
  kill -0 "$SERVER_PID" 2>/dev/null || { echo "FreeRADIUS died on startup"; tail -30 "$CACHE/server.log"; exit 2; }
  sleep 0.5
done
grep -q "Ready to process requests" "$CACHE/server.log" || { echo "FreeRADIUS did not become ready"; tail -30 "$CACHE/server.log"; exit 2; }

# 5) Helpers
# shellcheck source=eapol-lib.sh
. "$HERE/eapol-lib.sh"
EAP_WORK="$CACHE"; EAP_CA="$CERTS/ca.pem"; EAP_SECRET=testing123
fail() {
  echo "FAIL scenario $1: $2"
  echo "--- server.log tail ---"; tail -60 "$CACHE/server.log"
  if [ "$MODE" = real ]; then
    echo "--- authorize.log tail ---"; tail -20 "$RUN/authorize.log"
    echo "--- fakes.log tail ---"; tail -20 "$RUN/fakes.log"
  fi
  echo "--- eapol_test tail ---"; echo "$OUT" | tail -25
  exit 1
}

# The new lines of radius.log since line $1 for user $2, only "accepted" or "rejected (<reason>)" of each
login_results() { tail -n +"$(($1 + 1))" "$LOGIN_LOG" 2>/dev/null | sed -nE "s/^.* : Auth: Login (accepted|rejected \\([^)]*\\)): device [^,]*, access point 127\\.0\\.0\\.1 \\([^)]*\\), user '$2'\$/\\1/p"; }
login_lines() { if [ -f "$LOGIN_LOG" ]; then wc -l < "$LOGIN_LOG"; else echo 0; fi; }
# $1 nr, $2 lines before the login, $3 user, $4 the one result expected: a login writes exactly one line
check_log() {
  local got; got="$(login_results "$2" "$3")"
  [ "$got" = "$4" ] || fail "$1" "radius.log: expected one line '$4' for '$3', got '${got:-none}'"
  [ "$(( $(login_lines) - $2 ))" -eq 1 ] || fail "$1" "radius.log has $(( $(login_lines) - $2 )) new lines, expected 1"
}
# $1 nr, $2 lines before the login, $3 everything after the time of its line
check_line() {
  local got; got="$(tail -n +"$(($2 + 1))" "$LOGIN_LOG" | sed 's/^.\{24\} : //')"
  [ "$got" = "$3" ] || fail "$1" "radius.log: expected '$3', got '$got'"
}

if [ "$MODE" = fake ]; then
  # $1 nr, $2 mode, $3 stored pw, $4 client pw, $5 SUCCESS|FAILURE, $6 expected calls, $7 vlan (or "-"), $8 sleep seconds
  scenario() {
    local nr="$1" mode="$2" stored="$3" client="$4" expect="$5" calls="$6" vlan="$7" wait="${8:-0}"
    [ "$wait" -gt 0 ] && sleep "$wait"
    echo "$mode" > "$CACHE/mode"; printf '%s' "$stored" > "$CACHE/pw"
    : > "$CACHE/calls.log"
    local lines result; lines="$(login_lines)"
    login alice "$client"
    check_login "$nr" "$expect" "$vlan"
    case "$expect $mode" in
      SUCCESS*) result=accepted ;;
      *reject|*error) result='rejected (ct-radius failed, see authorize.log)' ;; # no Ct-Rejected: a technical failure
      *) if [ "$stored" = "$client" ]; then result="rejected (the guest's end date has passed)"; else result='rejected (wrong password)'; fi ;;
    esac
    check_log "$nr" "$lines" alice "$result"
    local n; n="$(wc -l < "$CACHE/calls.log")"
    [ "$n" -eq "$calls" ] || fail "$nr" "expected calls=$calls, got calls=$n"
    printf 'OK   %2s  %-8s %-7s calls=%s vlan=%s\n' "$nr" "$mode" "$expect" "$n" "$vlan"
  }

  # 41: requests without EAP. Before the first login: with "auto", the package's value, FreeRADIUS asks for a
  # Message-Authenticator only once a client has sent one. $1 method, $2 "signed" (with a Message-Authenticator),
  # "unsigned" or "forged" (a wrong one), $3 the client's address; prints the code of the answer (3: reject) or "none"
  raw() { node "$HERE/raw-request.mjs" "$EAP_SECRET" "$1" "$2" "${3:-127.0.0.1}"; }
  : > "$CACHE/calls.log"
  for method in pap mschapv2; do
    for signing in unsigned forged; do
      got="$(raw "$method" "$signing")"; [ "$got" = none ] || fail 41 "$method, Message-Authenticator $signing: expected no answer, got '$got'"
    done
  done
  for method in pap mschapv2; do
    got="$(raw "$method" signed)"; [ "$got" = 3 ] || fail 41 "$method without EAP: expected an Access-Reject (3), got '$got'"
  done
  # Rejected because no module takes them, not because of a wrong password
  [ "$(grep -c 'No Auth-Type found' "$CACHE/server.log")" -eq 2 ] || fail 41 "a request without EAP was handed to a password check"
  got="$(raw pap unsigned 127.0.0.2)"; [ "$got" = 3 ] || fail 41 "a client with require_message_authenticator = no: expected an answer (3), got '$got'"
  # The server test docs/setup.md recommends for controllers
  got="$(raw status signed)"; [ "$got" = 2 ] || fail 41 "Status-Server: expected an Access-Accept (2), got '$got'"
  [ -s "$CACHE/calls.log" ] && fail 41 "ct-radius ran for a request without EAP"
  echo "OK   41  requests without EAP are rejected; with a missing or wrong Message-Authenticator they get no answer"

  rm -f "$CACHE/session"
  P1='Test1234!pass'; P2='NewPass5678!x'
  scenario 1  ok      "$P1" "$P1"              SUCCESS 1 42
  scenario 2  ok      "$P1" "$P1"              SUCCESS 0 42
  scenario 3  ok      "$P1" 'WrongPassword1!'  FAILURE 1 -
  scenario 4  ok      "$P1" "$P1"              SUCCESS 1 42
  scenario 5  ok      "$P2" "$P2"              SUCCESS 1 42
  scenario 6  ok      "$P2" "$P2"              SUCCESS 0 42
  scenario 7  reject  "$P2" "$P2"              FAILURE 1 -  13
  scenario 8  reject  "$P2" "$P2"              FAILURE 1 -
  scenario 9  error   "$P2" "$P2"              FAILURE 1 -
  scenario 10 novlan  "$P2" "$P2"              SUCCESS 1 -  13
  scenario 11 ok      "$P2" "$P2"              SUCCESS 0 -
  # VLAN 0 must reach the Access-Accept; a new password forces a cache miss
  # and is as long as ct-radius allows (256 characters)
  P3="$(printf 'Vlan0Pass9012!z%.0s' {1..17})x"
  scenario 12 vlan0   "$P3" "$P3"              SUCCESS 1 0
  check_session 12 -

  # Session limits; $1 seconds of the setting, $2 seconds until the guest's end (or "-")
  session() {
    { echo "Ct-Session-Timeout := $1"; [ "$2" = "-" ] || echo "Ct-Valid-Until := $(( $(date +%s) + $2 ))"; } > "$CACHE/session"
  }
  P4='SessionPass1!a'; session 14400 -
  scenario 13 ok      "$P4" "$P4"              SUCCESS 1 42; check_session 13 14400
  scenario 14 ok      "$P4" "$P4"              SUCCESS 0 42; check_session 14 14400
  # A guest close to the end: the time left, also from the cache, whose entry ends with it (the ttl here is 12 s)
  P5='SessionPass2!b'; session 14400 5
  scenario 15 ok      "$P5" "$P5"              SUCCESS 1 42; check_session 15 3 5
  scenario 16 ok      "$P5" "$P5"              SUCCESS 0 42 2; check_session 16 1 3
  session 14400 -
  scenario 17 ok      "$P5" "$P5"              SUCCESS 1 42 4; check_session 17 14400
  # The end has passed (an answer that took too long): no accept, nothing stored
  P6='SessionPass3!c'
  now=$(date +%s); while [ "$(date +%s)" = "$now" ]; do sleep 0.02; done; session 14400 0 # early in a second: the end is now
  scenario 18 ok      "$P6" "$P6"              FAILURE 1 -
  scenario 19 ok      "$P6" "$P6"              FAILURE 1 -
  # An end further away than the session doesn't shorten it; one after 2106 is the largest 32-bit value
  P7='SessionPass4!d'; printf 'Ct-Session-Timeout := 900\nCt-Valid-Until := 4294967295\n' > "$CACHE/session"
  scenario 20 ok      "$P7" "$P7"              SUCCESS 1 42; check_session 20 900
  # After a password change the retry takes the new answer's limits, not the cached ones
  P8='SessionPass5!e'; rm -f "$CACHE/session"
  scenario 21 ok      "$P8" "$P8"              SUCCESS 1 42; check_session 21 -
  # A guest with an end becomes permanent and gets a new password: the old end is gone, too
  P9='SessionPass6!f'; session 14400 10
  scenario 22 ok      "$P9" "$P9"              SUCCESS 1 42; check_session 22 8 10
  P10='SessionPass7!g'; session 14400 -
  scenario 23 ok      "$P10" "$P10"            SUCCESS 1 42; check_session 23 14400

  # Limits of failed logins. Each scenario has its own user (users/<name>/ for the fake), so they run in parallel.
  RIGHT='LimitPass1!f'; WRONG='LimitPass2!g'
  NR=0; NAME=""; DIR=""
  user() { # $1 name, $2 mode; makes it the user of the next attempts
    NAME="$1"; DIR="$CACHE/users/$1"
    [ -d "$DIR" ] || { mkdir -p "$DIR"; printf '%s' "$RIGHT" > "$DIR/pw"; : > "$DIR/calls.log"; }
    echo "$2" > "$DIR/mode"
  }
  # The device ID $1 of this scenario
  mac() { printf '02:00:00:00:%02x:%02x' "$NR" "$1"; }
  calls() { wc -l < "$DIR/calls.log"; }
  # $1 password, $2 SUCCESS|FAILURE, $3 expected ct-radius runs (or "any"), $4 device, $5 other spelling of the name
  attempt() {
    local before got name="${5:-$NAME}"; before="$(calls)"
    login "$name" "$1" -M "$4"
    echo "$2" >> "$CACHE/attempts/$name"
    got="$(grep -xE 'SUCCESS|FAILURE' <<<"$OUT" | tail -1)"
    [ "$got" = "$2" ] || fail "$NR" "$name $4: expected $2, got '${got:-none}'"
    [ "$2" = SUCCESS ] || grep -q 'RADIUS message: code=3 ' <<<"$OUT" || fail "$NR" "$name $4: no Access-Reject arrived"
    [ "$3" = any ] || [ "$(( $(calls) - before ))" -eq "$3" ] || fail "$NR" "$name $4: expected $3 runs, got $(( $(calls) - before ))"
  }
  repeat() { local n="$1" i; shift; for ((i = 0; i < n; i++)); do "$@"; done; }
  # $1 failed logins of the user, at most 4 for each device from number $2 on: no device reaches its own limit
  fail_name() { local i; for ((i = 0; i < $1; i++)); do attempt "$WRONG" FAILURE 1 "$(mac $(($2 + i / 4)))"; done; }
  wait_until() { while [ "$(date +%s%N)" -lt "$1" ]; do sleep 0.1; done; }
  after() { echo $(( $(date +%s%N) + $1 * 1000000000 )); } # the time in $1 seconds
  passed() { printf 'OK   %2s  %s\n' "$NR" "$1"; }

  limit_device() {
    local half end
    NR=24; user bob ok
    repeat 4 attempt "$WRONG" FAILURE 1 "$(mac 1)"
    attempt "$RIGHT" SUCCESS 1 "$(mac 1)"
    repeat 5 attempt "$WRONG" FAILURE 1 "$(mac 1)" # a success forgot the 4 before
    half="$(after $((PAUSE / 2)))"; end="$(after $((PAUSE + 2)))"
    attempt "$RIGHT" FAILURE 0 "$(mac 1)"
    attempt "$RIGHT" FAILURE 0 "$(mac 1)" BOB
    attempt "$RIGHT" SUCCESS 1 "$(mac 2)"
    wait_until "$half"; attempt "$WRONG" FAILURE 0 "$(mac 1)" # doesn't extend the pause
    wait_until "$end"; attempt "$RIGHT" SUCCESS any "$(mac 1)"
    passed "5 failed logins of a device: pause, also for other spellings; another device and a later login get in"
  }
  limit_name() {
    local half end
    NR=25; user carol ok
    attempt "$RIGHT" SUCCESS 1 "$(mac 99)"
    fail_name 19 1
    attempt "$RIGHT" SUCCESS any "$(mac 6)"
    fail_name 1 5
    half="$(after $((PAUSE / 2)))"; end="$(after $((PAUSE + 2)))"
    attempt "$RIGHT" FAILURE 0 "$(mac 7)"
    attempt "$RIGHT" SUCCESS any "$(mac 99)"
    wait_until "$half"
    repeat 5 attempt "$WRONG" FAILURE any "$(mac 99)" # a known device has its own limit and doesn't extend the pause of others
    attempt "$RIGHT" FAILURE 0 "$(mac 99)"
    wait_until "$end"; attempt "$RIGHT" SUCCESS any "$(mac 7)"
    passed "20 failed logins of a name: pause for unknown devices, known ones get in"
  }
  limit_errors() {
    NR=26; user dora error
    repeat 6 attempt "$RIGHT" FAILURE 1 "$(mac 1)"
    user dora ok; attempt "$RIGHT" SUCCESS 1 "$(mac 1)"
    # The same with a cached answer: the wrong password makes ct-radius run again, which fails
    for _ in 1 2 3 4 5 6; do
      user dora ok; attempt "$RIGHT" SUCCESS any "$(mac 2)"
      user dora error; attempt "$WRONG" FAILURE 1 "$(mac 1)"
    done
    user dora ok; attempt "$RIGHT" SUCCESS 1 "$(mac 1)"
    passed "technical failures don't count"
  }
  limit_rejected() {
    NR=27; user erik rejected
    repeat 5 attempt "$RIGHT" FAILURE 1 "$(mac 1)"
    attempt "$RIGHT" FAILURE 0 "$(mac 1)"
    # The same with a cached answer
    user emma ok
    for _ in 1 2 3 4 5; do
      user emma ok; attempt "$RIGHT" SUCCESS any "$(mac 2)"
      user emma rejected; attempt "$WRONG" FAILURE 1 "$(mac 1)"
    done
    user emma ok; attempt "$RIGHT" FAILURE 0 "$(mac 1)"
    attempt "$RIGHT" SUCCESS any "$(mac 2)"
    passed "names ct-radius rejects count"
  }
  limit_spellings() {
    local i
    NR=28; user finn ok
    echo "Ct-Account := \"$(printf finn | sha256sum | cut -d' ' -f1)\"" > "$DIR/session"
    for i in $(seq 1 19); do attempt "$WRONG" FAILURE 1 "$(mac $((i / 4)))" "finn#$i"; done
    attempt "$RIGHT" SUCCESS any "$(mac 7)" 'finn#40'
    attempt "$WRONG" FAILURE 1 "$(mac 5)" 'Finn#20'
    attempt "$RIGHT" FAILURE 1 "$(mac 8)" 'finn#99'
    attempt "$RIGHT" FAILURE 0 "$(mac 8)" 'finn#40' # from the answer cache
    attempt "$RIGHT" FAILURE 0 "$(mac 8)"
    attempt "$RIGHT" SUCCESS any "$(mac 7)"         # known by another spelling
    passed "all spellings ct-radius reads as one user count together, also for cached answers"
  }
  limit_no_device() {
    NR=29; user gina ok
    repeat 19 attempt "$WRONG" FAILURE 1 "$NO_ID"
    attempt "$RIGHT" SUCCESS 1 "$NO_ID"
    attempt "$WRONG" FAILURE 1 "$NO_ID"
    attempt "$RIGHT" FAILURE 0 "$NO_ID"
    passed "without a Calling-Station-Id only the limit per name applies"
  }
  limit_other_names() {
    NR=30; user ivan ok
    repeat 5 attempt "$WRONG" FAILURE 1 "$(mac 1)"
    attempt "$RIGHT" FAILURE 0 "$(mac 1)"
    user judy ok
    attempt "$RIGHT" SUCCESS 1 "$(mac 1)"
    attempt "$RIGHT" SUCCESS 0 "$(mac 9)"
    user ivan ok
    fail_name 15 2
    attempt "$RIGHT" FAILURE 0 "$(mac 9)"
    passed "a device's failed and successful logins count only for that name"
  }
  # $1 number of logins at once, $2 password, $3 SUCCESS|FAILURE, $4 how many different devices, from number 1 on
  at_once() {
    local i pids=()
    for ((i = 0; i < $1; i++)); do attempt "$2" "$3" any "$(mac $((1 + i % $4)))" & pids+=($!); done
    for i in "${pids[@]}"; do wait "$i" || exit 1; done
  }
  limit_parallel() {
    local most
    NR=31; user hugo ok; echo 0.5 > "$DIR/delay"
    at_once 8 "$WRONG" FAILURE 1
    at_once 8 "$WRONG" FAILURE 1
    attempt "$RIGHT" FAILURE 0 "$(mac 1)"
    attempt "$RIGHT" SUCCESS any "$(mac 2)"
    NR=32; user ida ok; echo 0.5 > "$DIR/delay"
    at_once 16 "$WRONG" FAILURE 16
    most="$(sort -n "$DIR/runs.log" | awk '{n += $2; if (n > m) m = n} END{print m}')"
    [ "$most" -ge 3 ] && [ "$most" -le 8 ] || fail 32 "$most ct-radius runs at the same time, expected 3 to 8"
    NR=31; passed "failed logins at the same time are counted"
    NR=32; passed "at most 8 ct-radius runs at the same time (16 logins at once: $most)"
  }
  # The other rejects
  user_log() { # $1 nr, $2 user, $3 expected result, $4 what it shows; the login never runs ct-radius
    local lines; lines="$(login_lines)"; : > "$CACHE/calls.log"
    login "$2" "$P1"; check_login "$1" FAILURE -
    check_log "$1" "$lines" "$4" "$3"
    [ -s "$CACHE/calls.log" ] && fail "$1" "ct-radius ran"
    printf 'OK   %2s  %s\n' "$1" "$5"
  }
  user_log 33 'al ice' 'rejected (malformed username)' 'al ice' "a malformed username is logged, ct-radius doesn't run"
  # The device refuses the certificate: its username is never sent, the line has the outer one
  EAP_CA="$CACHE/other-ca.pem"
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=other-ca" -keyout /dev/null -out "$EAP_CA" 2>/dev/null
  user_log 34 alice 'rejected (ended before the password check, e.g. the device refuses the certificate)' anonymous "a login that ends before the password check is logged"
  EAP_CA="$CERTS/ca.pem"


  # 36: device, access point and name in the line, from the tunnel and from the outer request
  AP='access point 127.0.0.1 (0A-1B-2C-3D-4E-5F:Guest WiFi)'; DEV=(-M 02:00:00:00:24:01 -N '30:s:0A-1B-2C-3D-4E-5F:Guest WiFi')
  echo ok > "$CACHE/mode"; printf '%s' "$P1" > "$CACHE/pw"
  NR=36
  exact() { # $1 the line expected, $2 SUCCESS|FAILURE, then the arguments of login; the scenario is $NR
    local lines; lines="$(login_lines)"
    login "${@:3}"; check_login "$NR" "$2" "$([ "$2" = SUCCESS ] && echo 42 || echo -)"
    check_line "$NR" "$lines" "$1"
  }
  exact "Auth: Login accepted: device 02-00-00-00-24-01, $AP, user 'nora'" SUCCESS nora "$P1" "${DEV[@]}"
  exact "Auth: Login rejected (wrong password): device 02-00-00-00-24-01, $AP, user 'nora'" FAILURE nora 'WrongPassword1!' "${DEV[@]}"
  exact "Auth: Login rejected (malformed username): device unknown, $AP, user 'al ice'" FAILURE 'al ice' "$P1" -M "$NO_ID" "${DEV[@]:2}"
  EAP_OUTER='ano nymous' exact "Auth: Login rejected (malformed username): device 02-00-00-00-24-01, $AP, user 'ano nymous'" FAILURE nora "$P1" "${DEV[@]}"
  echo "OK   36  device, access point and username are in the line, also for a malformed outer name"

  # 37: whatever a device or access point sends stays in its place: no new line, no field of its own, nothing expanded
  NR=37
  EAP_NAME="P\"eve\\nMon Jan  1 00:00:00 2024 : Auth: Login accepted: device x, access point 1 (x), user 'boss'\"" \
    exact "Auth: Login rejected (malformed username): device 02-00-00-00-24-01, $AP, user 'eve=0AMon Jan  1 00:00:00 2024 : Auth: Login accepted: device x=2C access point 1 =28x=29=2C user =27boss=27'" FAILURE - "$P1" "${DEV[@]}"
  exact "Auth: Login rejected (malformed username): device 02-00-00-00-24-01, $AP, user '=25=7Bcontrol:Cleartext-Password=7D x'" FAILURE '%{control:Cleartext-Password} x' "$P1" "${DEV[@]}"
  # Umlauts stay readable; invisible characters that reorder a terminal's text don't get through
  exact "Auth: Login accepted: device 02-00-00-00-24-01, $AP, user 'jörg'" SUCCESS jörg "$P1" "${DEV[@]}"
  exact "Auth: Login accepted: device 02-00-00-00-24-01, $AP, user 'nora=E2=80=AE=C2=9B'" SUCCESS $'nora\u202e\u009b' "$P1" "${DEV[@]}"
  hex() { printf '%s' "$1" | od -An -tx1 | tr -d ' \n'; }
  exact "Auth: Login accepted: device 02-00-00-00-24-01, access point 127.0.0.1 (ap=29=2C user =27boss=27=0Ax : Auth: Login accepted), user 'nora'" SUCCESS nora "$P1" \
    "${DEV[@]:0:2}" -N "30:x:$(hex $'ap), user \'boss\'\nx : Auth: Login accepted')"
  echo "OK   37  line breaks, quotes, commas and brackets in a name or station ID are escaped"

  # 38: a radius.log that can't be written changes no result
  mv "$LOGIN_LOG" "$LOGIN_LOG.kept"
  for broken in full mode; do
    if [ "$broken" = full ]; then ln -s /dev/full "$LOGIN_LOG"; else : > "$LOGIN_LOG"; chmod 000 "$LOGIN_LOG"; fi
    login nora "$P1" "${DEV[@]}"; check_login 38 SUCCESS 42
    login nora 'WrongPassword1!' "${DEV[@]}"; check_login 38 FAILURE -
    # and the outer reject
    login 'al ice' "$P1" "${DEV[@]}"; check_login 38 FAILURE -
    EAP_OUTER='ano nymous' login nora "$P1" "${DEV[@]}"; check_login 38 FAILURE -
    rm -f "$LOGIN_LOG"
  done
  mv "$LOGIN_LOG.kept" "$LOGIN_LOG"
  echo "OK   38  a full disk or an unwritable radius.log rejects nobody and accepts nobody"

  # 39: an outer identity with the package's example realm is answered here like any other, never sent on
  NR=39
  for outer in anonymous@example.com anonymous@church.invalid; do
    EAP_OUTER="$outer" exact "Auth: Login accepted: device 02-00-00-00-24-01, $AP, user 'nora'" SUCCESS nora "$P1" "${DEV[@]}"
  done
  exact "Auth: Login accepted: device 02-00-00-00-24-01, $AP, user 'nora@example.com'" SUCCESS nora@example.com "$P1" "${DEV[@]}"
  echo "OK   39  a realm in the outer or inner name changes nothing"

  # 40: outside the tunnel the server offers PEAP at once and nothing else, whatever the device asks for.
  # Methods: 4 MD5, 13 TLS, 25 PEAP, 26 MSCHAPv2 (1, the question for the name, is left out)
  methods() { grep -vx 1 | sort -un | xargs; }
  offered() { sed -nE 's/^EAP: Received EAP-Request id=[0-9]+ method=([0-9]+) .*/\1/p' <<<"$OUT" | methods; }
  login nora "$P1"; check_login 40 SUCCESS 42
  [ "$(offered)" = 25 ] || fail 40 "expected only PEAP (25), the server offered: $(offered)"
  # The most a device could bring for EAP-TLS: a certificate of the CA the server knows
  openssl req -newkey rsa:2048 -nodes -subj "/CN=nora" -keyout "$CACHE/client.key" -out "$CACHE/client.csr" 2>/dev/null
  openssl x509 -req -days 2 -in "$CACHE/client.csr" -CA "$CERTS/ca.pem" -CAkey "$CERTS/ca.key" -CAcreateserial \
    -extfile <(echo extendedKeyUsage=clientAuth) -out "$CACHE/client.pem" 2>/dev/null || fail 40 "no client certificate"
  for method in TLS MSCHAPV2 MD5 GTC TTLS PWD; do
    : > "$CACHE/calls.log"; extra=""
    [ "$method" = TLS ] && extra="client_cert=\"$CACHE/client.pem\"
    private_key=\"$CACHE/client.key\""
    EAP_METHOD="$method" EAP_EXTRA="$extra" login nora "$P1"; check_login 40 FAILURE -
    [ "$(offered)" = 25 ] || fail 40 "a device that wants $method: expected only PEAP (25), the server offered: $(offered)"
    [ -s "$CACHE/calls.log" ] && fail 40 "a device that wants $method: ct-radius ran"
  done
  echo "OK   40  only PEAP outside the tunnel, also for a device with a client certificate"

  # 42: the same inside the tunnel, with MSCHAPv2 (33, the result at the end, is left out)
  inside() { sed -nE 's/^EAP-PEAP: Phase 2 Request: type=([0-9]+).*/\1/p' <<<"$OUT" | grep -vx 33 | methods; }
  login nora "$P1"; check_login 42 SUCCESS 42
  [ "$(inside)" = 26 ] || fail 42 "expected only MSCHAPv2 (26), the server offered: $(inside)"
  for inner in MD5 GTC; do
    : > "$CACHE/calls.log"
    EAP_INNER="$inner" login nora "$P1"; check_login 42 FAILURE -
    [ "$(inside)" = 26 ] || fail 42 "a device that wants $inner: expected only MSCHAPv2 (26), the server offered: $(inside)"
    [ -s "$CACHE/calls.log" ] && fail 42 "$inner inside the tunnel: ct-radius ran"
  done
  echo "OK   42  only MSCHAPv2 inside the tunnel"

  rm -rf "${CACHE:?}/users" "$CACHE/attempts"; mkdir -p "$CACHE/attempts"
  LIMIT_LINES="$(login_lines)"
  PIDS=()
  for s in limit_device limit_name limit_errors limit_rejected limit_spellings limit_no_device limit_other_names; do
    (trap - EXIT; "$s") & PIDS+=($!)
  done
  failed=0
  for p in "${PIDS[@]}"; do wait "$p" || failed=1; done
  [ "$failed" -eq 0 ] || exit 1
  limit_parallel # alone: it needs all threads
  # 35: every login of the limit scenarios has exactly one line, with its result; a pause is named
  for f in "$CACHE"/attempts/*; do
    name="$(basename "$f")"
    want="$(sed 's/SUCCESS/accepted/; s/FAILURE/rejected/' "$f" | sort | uniq -c)"
    got="$(login_results "$LIMIT_LINES" "${name//#/=23}" | sed 's/ (.*//' | sort | uniq -c)"
    [ "$got" = "$want" ] || fail 35 "radius.log for '$name': expected $(tr '\n' ' ' <<<"$want"), got $(tr '\n' ' ' <<<"$got")"
  done
  [ "$(login_results "$LIMIT_LINES" BOB)" = 'rejected (pause after too many failed logins)' ] || fail 35 "the pause of BOB is not named"
  login_results "$LIMIT_LINES" carol | grep -qxF 'rejected (pause after too many failed logins)' || fail 35 "the pause of the name carol is not named"
  [ "$(login_results "$LIMIT_LINES" erik | sort | uniq -c | awk '{print $1}' | tr '\n' ' ')" = '1 5 ' ] || fail 35 "erik: expected 5 refused by ct-radius and 1 pause"
  echo "OK   35  each of the $(cat "$CACHE"/attempts/* | wc -l) logins of the limit scenarios has one line in radius.log"
  echo "All 42 scenarios passed."
  exit 0
fi

# ---- Real mode ----
jget() { # $1 file, $2 dotted path
  "$NODE" -e 'let v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));for(const k of process.argv[2].split("."))v=v[k];if(v===undefined)process.exit(1);console.log(v)' "$1" "$2"
}
ctl() { # $1 method, $2 path, $3 JSON body (optional); prints the answer
  "$NODE" -e 'const [m,u,b]=process.argv.slice(1);fetch(u,{method:m,...(b?{body:b,headers:{"content-type":"application/json"}}:{})}).then(async r=>{const t=await r.text();if(!r.ok){console.error(r.status+" "+t);process.exit(1)}console.log(t)}).catch(e=>{console.error(e.message);process.exit(1)})' "$1" "$CONTROL$2" "${3:-}" \
    || { echo "control request $1 $2 failed"; exit 1; }
}
persons_calls() {
  ctl GET /calls | "$NODE" -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).ct["/persons"]??0))'
}
# All ChurchTools requests so far, any path (the fake counts none while it is down: it drops the connection first)
ct_calls() {
  ctl GET /calls | "$NODE" -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(Object.values(JSON.parse(d).ct).reduce((a,b)=>a+b,0)))'
}
secret() { jget "$RUN/sentinels.json" "secrets.$1"; }
user() { jget "$RUN/seed.json" "users.$1.username"; }

SC_LOG=0; SC_EXEC=0
begin() { SC_LINES="$(login_lines)"; SC_LOG="$(wc -l < "$RUN/authorize.log")"; SC_EXEC="$(wc -l < "$RUN/exec-times.log")"; }
new_log() { tail -n +"$((SC_LOG + 1))" "$RUN/authorize.log"; }
# $1 nr, $2 expected ct-radius runs, $3 summary. Every ct-radius run writes at least one line to its log
# (the answer it forwarded, or the error): fewer new lines than runs means something else answered.
finish() {
  local nr="$1" execs="$2" summary="$3" starts ends slowest lines=0
  for _ in $(seq 1 30); do
    lines="$(new_log | grep -cF '"levelNum":')"
    [ "$lines" -ge "$execs" ] && break; sleep 0.1
  done
  [ "$lines" -ge "$execs" ] && [ "$lines" -gt 0 ] \
    || fail "$nr" "authorize.log has $lines new ct-radius line(s) for $execs run(s) (did the real ct-radius run?)"
  # The wrapper writes its "end" line after ct-radius exited, which can be just after FreeRADIUS answered
  for _ in $(seq 1 30); do
    starts="$(tail -n +"$((SC_EXEC + 1))" "$RUN/exec-times.log" | grep -c '^start ')"
    ends="$(tail -n +"$((SC_EXEC + 1))" "$RUN/exec-times.log" | grep -c '^end ')"
    [ "$ends" -ge "$starts" ] && break; sleep 0.1
  done
  [ "$starts" -eq "$execs" ] || fail "$nr" "expected $execs ct-radius run(s), got $starts"
  [ "$ends" -eq "$starts" ] || fail "$nr" "a ct-radius run did not end (killed by FreeRADIUS?)"
  slowest="$(grep '^end ' "$RUN/exec-times.log" | tail -n "$ends" | awk 'BEGIN{m=0} $4>m{m=$4} END{print m}')"
  printf 'OK   %2s  %-62s runs=%s slowest=%sms\n' "$nr" "$summary" "$starts" "$slowest"
  LAST_SLOWEST="$slowest"
}

ANNA="$(user anna)"; BEN="$(user ben)"; UNKNOWN="$(user unknown)"
G1="$(user guestValid)"; G2="$(user guestExpired)"; G3="$(user guestVlanNotAllowed)"
ANNA_ID="$(jget "$RUN/seed.json" users.anna.personId)"
MEMBER_VLAN="$(jget "$RUN/seed.json" memberVlan)"; GUEST_VLAN="$(jget "$RUN/seed.json" guestVlan)"
MAX_AGE="$(jget "$RUN/seed.json" snapshotMaxAgeSeconds)"
PW_ANNA="$(secret annaPassword)"; PW_BEN="$(secret benPassword)"; PW_ANNA_NEW="$(secret annaPasswordChanged)"
PW_G1="$(secret guestPassword1)"; PW_G2="$(secret guestPassword2)"; PW_G3="$(secret guestPassword3)"

begin; login "$ANNA" "$PW_ANNA"; check_login 1 SUCCESS "$MEMBER_VLAN"; check_session 1 14400
finish 1 1 "member accepted with VLAN $MEMBER_VLAN"

begin; login "$BEN" "$PW_BEN"; check_login 2 SUCCESS -
finish 2 1 "member without VLAN accepted, no Tunnel attributes"

begin; login "$ANNA" 'WrongPassword1!'; check_login 3 FAILURE -
check_log 3 "$SC_LINES" "$ANNA" 'rejected (wrong password)'
finish 3 1 "wrong password rejected"

begin; login "$G1" "$PW_G1"; check_login 4 SUCCESS "$GUEST_VLAN"; check_session 4 3000 3600
finish 4 1 "guest accepted with VLAN $GUEST_VLAN"

# 5: unknown names never load ChurchTools (both snapshots are current after scenarios 1 and 4): a member-like name twice,
# and a name with the guest prefix but no guest record
G_UNKNOWN="$(user guestUnknown)"
before="$(ct_calls)"
begin; login "$UNKNOWN" 'Whatever1!'; check_login 5 FAILURE -
login "$UNKNOWN" 'Whatever1!'; check_login 5 FAILURE -
login "$G_UNKNOWN" 'Whatever1!'; check_login 5 FAILURE -
after="$(ct_calls)"
[ "$after" -eq "$before" ] || fail 5 "unknown names caused $((after - before)) ChurchTools request(s)"
finish 5 3 "unknown user and unknown guest rejected, no ChurchTools request"

begin; login "$G2" "$PW_G2"; check_login 6 FAILURE -
check_log 6 "$SC_LINES" "$G2" 'rejected (refused by ct-radius, see authorize.log)'
finish 6 1 "expired guest rejected"

begin; login "$G3" "$PW_G3"; check_login 7 FAILURE -
finish 7 1 "guest with a VLAN not in allowedVlans rejected"

# 8: the first login stores the answer in FreeRADIUS' cache, the second is served from it (no run); after the
# change the cached answer fails and the one retry asks ct-radius again
begin; login "$ANNA" "$PW_ANNA"; check_login 8 SUCCESS "$MEMBER_VLAN"
runs_before="$(grep -c '^start ' "$RUN/exec-times.log")"
login "$ANNA" "$PW_ANNA"; check_login 8 SUCCESS "$MEMBER_VLAN"
[ "$(grep -c '^start ' "$RUN/exec-times.log")" -eq "$runs_before" ] || fail 8 "the repeat login was not served from FreeRADIUS' cache"
ctl POST /set-password "{\"personId\":$ANNA_ID,\"password\":\"$PW_ANNA_NEW\"}" > /dev/null
login "$ANNA" "$PW_ANNA_NEW"; check_login 8 SUCCESS "$MEMBER_VLAN"
[ "$(login_results "$SC_LINES" "$ANNA" | uniq -c | xargs)" = '3 accepted' ] || fail 8 "radius.log lacks a line per login, also from the cache"
finish 8 2 "changed password accepted after the cache retry"

# 9: wait until the snapshot is older than maxSnapshotAgeSeconds, so the login tries a refresh
sleep "$((MAX_AGE + 1))"
ctl POST /down '{"service":"ct","down":true}' > /dev/null
begin; login "$BEN" "$PW_BEN"; check_login 9 SUCCESS -
ctl POST /down '{"service":"ct","down":false}' > /dev/null
new_log | grep -qF '"level":"ERROR"' || fail 9 "no error line in authorize.log while ChurchTools was down"
finish 9 1 "ChurchTools down, old snapshot used: accepted, error logged"

ctl POST /down '{"service":"backend","down":true}' > /dev/null
begin; login "$ANNA" "$PW_ANNA_NEW"; check_login 10 FAILURE -
ctl POST /down '{"service":"backend","down":false}' > /dev/null
check_log 10 "$SC_LINES" "$ANNA" 'rejected (ct-radius failed, see authorize.log)'
finish 10 1 "backend down: rejected"
[ "$LAST_SLOWEST" -lt "$EXEC_LIMIT_MS" ] || fail 10 "the run took ${LAST_SLOWEST} ms (limit $EXEC_LIMIT_MS ms)"

# 11: the refresh job builds the snapshot from scratch; the next login needs no /persons call
rm -f "$RUN"/cache/*
/usr/bin/env NODE_EXTRA_CA_CERTS="$RUN/ca.pem" "$NODE" "$REPO/typescript/dist/index.js" refresh \
  --config "$RUN/config.json" --env "$RUN/.env" --log "$RUN/refresh.log" > "$RUN/refresh.out" 2>&1 \
  || { cat "$RUN/refresh.out"; tail -20 "$RUN/refresh.log"; fail 11 "dist/index.js refresh failed"; }
[ -s "$RUN/cache/groups-cache.sqlite" ] || fail 11 "refresh wrote no groups snapshot"
ctl POST /reset-calls > /dev/null
begin; login "$ANNA" "$PW_ANNA_NEW"; check_login 11 SUCCESS "$MEMBER_VLAN"
[ "$(persons_calls)" -eq 0 ] || fail 11 "the login after the refresh called /persons"
finish 11 1 "after refresh: member accepted without a /persons call"

# 12: ChurchTools down: an unknown guest name is rejected from the current snapshots without trying ChurchTools
# (a refresh attempt would log an ERROR line), and the refresh job fails; its error output (refresh.out) is
# searched by the guard below
ctl POST /down '{"service":"ct","down":true}' > /dev/null
begin; login "$G_UNKNOWN" 'Whatever1!'; check_login 12 FAILURE -
if new_log | grep -qF '"level":"ERROR"'; then
  ctl POST /down '{"service":"ct","down":false}' > /dev/null; fail 12 "the unknown guest's login tried ChurchTools (error line)"
fi
if /usr/bin/env NODE_EXTRA_CA_CERTS="$RUN/ca.pem" "$NODE" "$REPO/typescript/dist/index.js" refresh \
  --config "$RUN/config.json" --env "$RUN/.env" --log "$RUN/refresh.log" >> "$RUN/refresh.out" 2>&1; then
  fail 12 "dist/index.js refresh succeeded although ChurchTools was down"
fi
ctl POST /down '{"service":"ct","down":false}' > /dev/null
grep -qF 'Refresh of module ct-guests failed' "$RUN/refresh.log" || fail 12 "refresh.log does not report the failed guest refresh"
finish 12 1 "ChurchTools down: unknown guest rejected without trying it, refresh job fails"

# 13: the limit of failed logins with the real answers: an unknown and a malformed name (exit code 0 for both)
begin
for name in "nobody-$RANDOM" 'a#b#c'; do
  for _ in 1 2 3 4 5; do login "$name" 'Whatever1!' -M 02:00:00:00:0d:01; check_login 13 FAILURE -; done
  runs="$(grep -c '^start ' "$RUN/exec-times.log")"
  login "$name" 'Whatever1!' -M 02:00:00:00:0d:01; check_login 13 FAILURE -
  [ "$(grep -c '^start ' "$RUN/exec-times.log")" -eq "$runs" ] || fail 13 "'$name' was not paused after 5 rejects"
done
finish 13 10 "5 rejects of a name: pause without a ct-radius run"

# 14: a guest can log in exactly when the extension's form accepts the username (usernameProblem). Each name has a guest.
begin; probes=0; rejected=0; runs="$(grep -c '^start ' "$RUN/exec-times.log")"
while IFS=$'\t' read -r expect name; do
  probes=$((probes + 1)); [ "$expect" = FAILURE ] && rejected=$((rejected + 1))
  login "$name" "$PW_G1" -M "02:00:00:00:0e:$(printf %02x "$probes")"
  got="$(grep -xE 'SUCCESS|FAILURE' <<<"$OUT" | tail -1)"
  [ "$got" = "$expect" ] || fail 14 "'$name': usernameProblem says $expect, FreeRADIUS ${got:-nothing}"
done < <("$NODE" --input-type=module -e '
  import { readFileSync } from "node:fs";
  const { usernameProblem } = await import(process.argv[1]);
  for (const n of JSON.parse(readFileSync(process.argv[2], "utf8")).probeNames) console.log((usernameProblem(n) ? "FAILURE" : "SUCCESS") + "\t" + n);
' "$REPO/typescript/dist/types/isAllowedString.js" "$RUN/seed.json")
[ "$probes" -ge 25 ] && [ "$rejected" -ge 14 ] || fail 14 "only $probes names tried, $rejected of them refused by the form"
finish 14 "$(( $(grep -c '^start ' "$RUN/exec-times.log") - runs ))" "$probes usernames: $((probes - rejected)) get in, the $rejected the form refuses don't"

# 6) Time limit: every ct-radius run under the limit
starts="$(grep -c '^start ' "$RUN/exec-times.log")"; ends="$(grep -c '^end ' "$RUN/exec-times.log")"
[ "$ends" -eq "$starts" ] || fail time "$((starts - ends)) ct-radius run(s) did not end"
slowest="$(awk 'BEGIN{m=0} /^end /&&$4>m{m=$4} END{print m}' "$RUN/exec-times.log")"
echo "Slowest ct-radius run: ${slowest} ms of ${starts} (limit ${EXEC_LIMIT_MS} ms)"
[ "$slowest" -lt "$EXEC_LIMIT_MS" ] || fail time "a ct-radius run took ${slowest} ms"

# 7) Secret-in-log guard: no secret value and no NT hash of a password in any file of the run or in
# FreeRADIUS' log. Not searched: sentinels.json and .env (they hand the secrets out). The guest snapshot
# in cache/ holds the guest passwords by design (ChurchTools stores them in cleartext too), so cache/ is
# searched for every secret except those.
SENTINELS="$("$NODE" -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  for (const [n,v] of Object.entries(j.secrets)) console.log(n+"\t"+v);
  for (const [n,v] of Object.entries(j.ntHashes)) console.log(n+" (NT hash)\t"+v);' "$RUN/sentinels.json")"
[ -n "$SENTINELS" ] || { echo "no sentinels read"; exit 1; }
for f in ct-radius.stderr refresh.out refresh.log authorize.log; do
  [ -f "$RUN/$f" ] || { echo "FAIL secret-in-log: $f is missing, the guard would not see it"; exit 1; }
done
hits=0
while IFS= read -r -d '' file; do
  case "$file" in "$RUN/sentinels.json"|"$RUN/.env") continue ;; esac
  while IFS=$'\t' read -r name value; do
    case "$file:$name" in "$RUN/cache/"*:guestPassword*) continue ;; esac
    if grep -aqiF -e "$value" "$file"; then
      echo "FAIL secret-in-log: sentinel '$name' found in ${file#"$REPO"/}"; hits=1
    fi
  done <<<"$SENTINELS"
done < <(find "$RUN" "$CACHE/server.log" "$LOGIN_LOG" -type f -print0)
[ -s "$LOGIN_LOG" ] || { echo "FAIL secret-in-log: no line per login in radius.log, the guard would not see it"; exit 1; }
# The snapshots are files only their owner may read: the guest snapshot holds the guest passwords.
[ -f "$RUN/cache/guest-cache.sqlite" ] || { echo "FAIL secret-in-log: no guest snapshot, the mode check would not see it"; exit 1; }
for f in "$RUN"/cache/*.sqlite; do
  mode="$(stat -c %a "$f")"
  case "$mode" in [0-7]00) ;; *) echo "FAIL secret-in-log: ${f#"$REPO"/} has mode $mode (readable by others)"; hits=1 ;; esac
done
[ "$hits" -eq 0 ] || exit 1
echo "No secret found in $(find "$RUN" -type f | wc -l) run files and the FreeRADIUS log; the snapshots are owner-only."
echo "All 14 real scenarios passed."
