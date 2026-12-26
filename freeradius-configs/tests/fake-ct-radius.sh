#!/bin/bash
# Stand-in for "node ct-radius/dist/index.js" in the default mode of run-eap-tests.sh (--real runs the real one):
# same stdout contract, mode and password from .cache.
# FreeRADIUS appends its own arguments (--log ... --username ...); they are ignored here.
CACHE="$(dirname "$(readlink -f "$0")")/.cache"
echo "call $(date +%s.%N)" >> "$CACHE/calls.log"
mode="$(cat "$CACHE/mode")"
pw="$(cat "$CACHE/pw")"
# mode ok: the session lines of the scenario, if any
[ "$mode" = ok ] && [ -f "$CACHE/session" ] && cat "$CACHE/session"
case "$mode" in
  ok)
    echo "Cleartext-Password := \"$pw\""
    echo "Ct-Tunnel-Type := 13"
    echo "Ct-Tunnel-Medium-Type := 6"
    echo "Ct-Tunnel-Private-Group-Id := 42"
    ;;
  vlan0)
    echo "Cleartext-Password := \"$pw\""
    echo "Ct-Tunnel-Type := 13"
    echo "Ct-Tunnel-Medium-Type := 6"
    echo "Ct-Tunnel-Private-Group-Id := 0"
    ;;
  novlan) echo "Cleartext-Password := \"$pw\"" ;;
  reject) echo "Auth-Type := Reject" ;;
  error) echo "Auth-Type := Reject"; exit 1 ;;
esac
