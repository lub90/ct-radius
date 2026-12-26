#!/bin/bash
# Runs FreeRADIUS locally with the real freeradius-configs and checks the login scenarios with
# eapol_test (PEAP / MSCHAPv2). Never contacts ChurchTools or any backend.
#
#   run-eap-tests.sh          23 scenarios against fake-ct-radius.sh (the exec contract and the answer cache)
#   run-eap-tests.sh --real   12 scenarios against the real, freshly built ct-radius (typescript/dist) and local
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
cat > "$RADDB/clients.conf" <<'EOC'
client localhost {
    ipaddr = 127.0.0.1
    secret = testing123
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

# 4) Start the server. The real run logs as in production (no debug output): FreeRADIUS' debug log shows
#    ct-radius' answer, the cleartext password, and its log is searched for secrets below.
: > "$CACHE/server.log"
if [ "$MODE" = fake ]; then FR_LOG=(-X); else FR_LOG=(-f -l "$CACHE/server.log"); fi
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

if [ "$MODE" = fake ]; then
  # $1 nr, $2 mode, $3 stored pw, $4 client pw, $5 SUCCESS|FAILURE, $6 expected calls, $7 vlan (or "-"), $8 sleep seconds
  scenario() {
    local nr="$1" mode="$2" stored="$3" client="$4" expect="$5" calls="$6" vlan="$7" wait="${8:-0}"
    [ "$wait" -gt 0 ] && sleep "$wait"
    echo "$mode" > "$CACHE/mode"; printf '%s' "$stored" > "$CACHE/pw"
    : > "$CACHE/calls.log"
    login alice "$client"
    check_login "$nr" "$expect" "$vlan"
    local n; n="$(wc -l < "$CACHE/calls.log")"
    [ "$n" -eq "$calls" ] || fail "$nr" "expected calls=$calls, got calls=$n"
    printf 'OK   %2s  %-8s %-7s calls=%s vlan=%s\n' "$nr" "$mode" "$expect" "$n" "$vlan"
  }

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
  P3='Vlan0Pass9012!z'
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
  echo "All 23 scenarios passed."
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
begin() { SC_LOG="$(wc -l < "$RUN/authorize.log")"; SC_EXEC="$(wc -l < "$RUN/exec-times.log")"; }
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
done < <(find "$RUN" "$CACHE/server.log" -type f -print0)
# The snapshots are files only their owner may read: the guest snapshot holds the guest passwords.
[ -f "$RUN/cache/guest-cache.sqlite" ] || { echo "FAIL secret-in-log: no guest snapshot, the mode check would not see it"; exit 1; }
for f in "$RUN"/cache/*.sqlite; do
  mode="$(stat -c %a "$f")"
  case "$mode" in [0-7]00) ;; *) echo "FAIL secret-in-log: ${f#"$REPO"/} has mode $mode (readable by others)"; hits=1 ;; esac
done
[ "$hits" -eq 0 ] || exit 1
echo "No secret found in $(find "$RUN" -type f | wc -l) run files and the FreeRADIUS log; the snapshots are owner-only."
echo "All 12 real scenarios passed."
