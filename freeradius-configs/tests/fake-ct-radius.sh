#!/bin/bash
# Stand-in for "node ct-radius/dist/index.js" in the default mode of run-eap-tests.sh (--real runs the real one):
# same stdout contract, mode and password from .cache.
# FreeRADIUS appends its own arguments (--log ... --username ...); only the name is used: a user with a folder
# .cache/users/<name in lower case, without "#...">/ gets mode, password, session lines and calls.log from there.
CACHE="$(dirname "$(readlink -f "$0")")/.cache"
user="${!#}"; user="${user,,}"; user="${user%%#*}"
[ -d "$CACHE/users/$user" ] && CACHE="$CACHE/users/$user"
echo "call $(date +%s.%N)" >> "$CACHE/calls.log"
# delay: this run takes so many seconds; runs.log gets a line at its start and its end
if [ -f "$CACHE/delay" ]; then
  echo "$(date +%s%N) 1" >> "$CACHE/runs.log"; sleep "$(cat "$CACHE/delay")"; echo "$(date +%s%N) -1" >> "$CACHE/runs.log"
fi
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
  rejected) printf 'Auth-Type := Reject\nCt-Rejected := 1\n' ;; # the name itself is rejected
  error) echo "Auth-Type := Reject"; exit 1 ;;
esac
