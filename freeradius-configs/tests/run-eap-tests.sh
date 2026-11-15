#!/bin/bash
# Runs FreeRADIUS locally with the real freeradius-configs and a fake ct-radius, and checks the
# login scenarios with eapol_test (PEAP / MSCHAPv2). Never contacts ChurchTools or any backend.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
CACHE="$HERE/.cache"
ROOT="$CACHE/root"
RADDB="$CACHE/raddb"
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

# 3) Point the scripts at the fake ct-radius, shorten the cache TTL to 6 s
FAKE="$HERE/fake-ct-radius.sh"
sed -i -E "s#/usr/bin/node /ct-radius/dist/index.js --log [^ ]+ --config [^ ]+ --env [^ ]+#$FAKE#" \
  "$RADDB/sites-enabled/inner-tunnel"
if [ -f "$RADDB/mods-enabled/ct_answer_cache" ]; then
  sed -i -E 's/^(\s*ttl = )[0-9]+/\16/' "$RADDB/mods-enabled/ct_answer_cache"
fi

# 4) Start the server
: > "$CACHE/server.log"
LD_LIBRARY_PATH="$ROOT/usr/lib/freeradius" CT_RADIUS_PRIVATE_SERVER_KEY_PWD=spikepw \
  "$ROOT/usr/sbin/freeradius" -X -D "$ROOT/usr/share/freeradius" -d "$RADDB" > "$CACHE/server.log" 2>&1 &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null' EXIT
for _ in $(seq 1 60); do
  grep -q "Ready to process requests" "$CACHE/server.log" && break
  kill -0 "$SERVER_PID" 2>/dev/null || { echo "FreeRADIUS died on startup"; tail -30 "$CACHE/server.log"; exit 2; }
  sleep 0.5
done
grep -q "Ready to process requests" "$CACHE/server.log" || { echo "FreeRADIUS did not become ready"; tail -30 "$CACHE/server.log"; exit 2; }

# 5) Scenarios
login() { # $1 = client password; sets OUT
  cat > "$CACHE/peap.conf" <<EOC
network={
    ssid="test"
    key_mgmt=WPA-EAP
    eap=PEAP
    identity="alice"
    anonymous_identity="anonymous"
    password="$1"
    phase2="auth=MSCHAPV2"
    ca_cert="$CERTS/ca.pem"
}
EOC
  : > "$CACHE/calls.log"
  OUT="$(eapol_test -c "$CACHE/peap.conf" -s testing123 -a 127.0.0.1 2>&1)"
}
fail() { echo "FAIL scenario $1: $2"; echo "--- server.log tail ---"; tail -60 "$CACHE/server.log"; echo "--- eapol_test tail ---"; echo "$OUT" | tail -25; exit 1; }

# $1 nr, $2 mode, $3 stored pw, $4 client pw, $5 SUCCESS|FAILURE, $6 expected calls, $7 vlan (or "-"), $8 sleep seconds
scenario() {
  local nr="$1" mode="$2" stored="$3" client="$4" expect="$5" calls="$6" vlan="$7" wait="${8:-0}"
  [ "$wait" -gt 0 ] && sleep "$wait"
  echo "$mode" > "$CACHE/mode"; printf '%s' "$stored" > "$CACHE/pw"
  login "$client"
  local got; got="$(grep -oE '^(SUCCESS|FAILURE)' <<<"$OUT" | head -1)"
  local n; n="$(wc -l < "$CACHE/calls.log")"
  [ "$got" = "$expect" ] || fail "$nr" "expected $expect, got '${got:-none}' (calls=$n)"
  [ "$n" -eq "$calls" ] || fail "$nr" "expected calls=$calls, got calls=$n"
  # Attributes of the final Access-Accept: eapol_test prints the last received RADIUS message
  local acc; acc="$(awk '/RADIUS message: code=2/{buf=""} {buf=buf"\n"$0} END{print buf}' <<<"$OUT")"
  if [ "$vlan" = "-" ]; then
    if [ "$expect" = "SUCCESS" ]; then
      grep -qE 'Attribute (64|65|81) ' <<<"$acc" && fail "$nr" "unexpected VLAN attribute in accept"
    fi
  else
    grep -qE "Attribute 81 .*" <<<"$acc" || fail "$nr" "no attribute 81 in accept"
    grep -A3 -E 'Attribute 81 ' <<<"$acc" | grep -q "$vlan" || fail "$nr" "attribute 81 is not $vlan"
  fi
  printf 'OK   %2s  %-8s %-7s calls=%s vlan=%s\n' "$nr" "$mode" "$got" "$n" "$vlan"
}

P1='Test1234!pass'; P2='NewPass5678!x'
scenario 1  ok      "$P1" "$P1"              SUCCESS 1 3432
scenario 2  ok      "$P1" "$P1"              SUCCESS 0 3432
scenario 3  ok      "$P1" 'WrongPassword1!'  FAILURE 1 -
scenario 4  ok      "$P1" "$P1"              SUCCESS 1 3432
scenario 5  ok      "$P2" "$P2"              SUCCESS 1 3432
scenario 6  ok      "$P2" "$P2"              SUCCESS 0 3432
scenario 7  reject  "$P2" "$P2"              FAILURE 1 -  7
scenario 8  reject  "$P2" "$P2"              FAILURE 1 -
scenario 9  error   "$P2" "$P2"              FAILURE 1 -
scenario 10 novlan  "$P2" "$P2"              SUCCESS 1 -  7
scenario 11 ok      "$P2" "$P2"              SUCCESS 0 -
# VLAN 0 must reach the Access-Accept; a new password forces a cache miss, value "0" is hex 30
P3='Vlan0Pass9012!z'
scenario 12 vlan0   "$P3" "$P3"              SUCCESS 1 30
echo "All 12 scenarios passed."
