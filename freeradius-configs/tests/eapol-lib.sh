# eapol_test helpers shared by freeradius-configs/tests/run-eap-tests.sh and docker/compose-login-test.sh.
# Source it, then set:
#   EAP_WORK     a directory for the temporary eapol_test config (deleted right after each login)
#   EAP_CA       the CA file that signed the RADIUS server's certificate
#   EAP_SECRET   the RADIUS shared secret of client 127.0.0.1
# and define fail <scenario> <message> (it must exit). login sets OUT; OUT holds the password, never write it to a file.

OUT=""
# $1 = identity, $2 = client password, more arguments go to eapol_test (e.g. -M <device>)
# EAP_OUTER: another outer identity than "anonymous". EAP_NAME: the identity in eapol_test's own P"..." notation, for
# characters the plain one can't hold (\n); $1 is ignored then.
# EAP_METHOD, EAP_INNER: another method than PEAP outside and MSCHAPv2 inside the tunnel.
# EAP_EXTRA: more lines of the network block, e.g. a client certificate.
login() {
  local conf="$EAP_WORK/peap.$BASHPID.conf"
  (umask 077 && cat > "$conf" <<EOC
network={
    ssid="test"
    key_mgmt=WPA-EAP
    eap=${EAP_METHOD:-PEAP}
    identity=${EAP_NAME:-"\"$1\""}
    anonymous_identity="${EAP_OUTER:-anonymous}"
    password="$2"
    phase2="auth=${EAP_INNER:-MSCHAPV2}"
    ca_cert="$EAP_CA"
    ${EAP_EXTRA:-}
}
EOC
  )
  OUT="$(eapol_test -c "$conf" -s "$EAP_SECRET" -a 127.0.0.1 "${@:3}" 2>&1)"
  rm -f "$conf"
}

# The VLAN and session attributes of the final Access-Accept as whole lines: 'Tunnel-Type = 13',
# 'Tunnel-Medium-Type = 6', 'Tunnel-Private-Group-Id = "42"', 'Session-Timeout = 14400', 'Termination-Action = 1'.
# eapol_test prints the value of each attribute on the next line, the tagged Tunnel ones in hex.
accept_attributes() {
  awk '/RADIUS message: code=/{acc=($0 ~ /code=2 /); if (acc) buf=""; next}
       acc && /^ *Attribute [0-9]+ \(/{name=$3; gsub(/[()]/, "", name); next}
       acc && /^ *Value: / && name != ""{buf=buf name " " $2 "\n"; name=""}
       END{printf "%s", buf}' <<<"$OUT" |
  while read -r name value; do
    case "$name" in
      Tunnel-Type|Tunnel-Medium-Type) echo "$name = $((16#$value))" ;;
      Session-Timeout|Termination-Action) echo "$name = $value" ;;
      Tunnel-Private-Group-Id)
        local s="" i
        if [[ "$value" == \'*\' ]]; then s="${value:1:${#value}-2}"
        else for ((i = 0; i < ${#value}; i += 2)); do s+="$(printf "\\x${value:i:2}")"; done; fi
        echo "$name = \"$s\"" ;;
    esac
  done
}

# $1 nr, $2 SUCCESS|FAILURE, $3 vlan (or "-" for none)
check_login() {
  local nr="$1" expect="$2" vlan="$3" got attrs
  got="$(grep -xE 'SUCCESS|FAILURE' <<<"$OUT" | tail -1)"
  [ "$got" = "$expect" ] || fail "$nr" "expected $expect, got '${got:-none}'"
  attrs="$(accept_attributes)"
  if [ "$expect" = FAILURE ]; then
    grep -q 'RADIUS message: code=2 ' <<<"$OUT" && fail "$nr" "an Access-Accept arrived for a rejected login"
    # A timeout is a FAILURE for eapol_test, too
    grep -q 'RADIUS message: code=3 ' <<<"$OUT" || fail "$nr" "no Access-Reject arrived (timeout?)"
  elif [ "$vlan" = "-" ]; then
    grep -q '^Tunnel-' <<<"$attrs" && fail "$nr" "unexpected VLAN attribute in accept: $(tr '\n' ';' <<<"$attrs")"
    # Second check on eapol_test's raw lines, independent of the decoding above
    awk '/RADIUS message: code=/{acc=($0 ~ /code=2 /); if (acc) buf=""} acc{buf=buf $0 "\n"} END{printf "%s", buf}' <<<"$OUT" \
      | grep -qE 'Attribute (64|65|81) ' && fail "$nr" "unexpected attribute 64, 65 or 81 in accept"
  else
    for line in "Tunnel-Type = 13" "Tunnel-Medium-Type = 6" "Tunnel-Private-Group-Id = \"$vlan\""; do
      grep -qxF -- "$line" <<<"$attrs" || fail "$nr" "accept lacks the line '$line' (got: $(tr '\n' ';' <<<"$attrs"))"
    done
  fi
  return 0
}

# $1 nr, $2 smallest and $3 largest expected Session-Timeout of the accept, or "-" for no session attribute at all
check_session() {
  local nr="$1" min="$2" max="${3:-$2}" attrs got
  attrs="$(accept_attributes)"
  if [ "$min" = "-" ]; then
    grep -qE '^(Session-Timeout|Termination-Action) ' <<<"$attrs" && fail "$nr" "unexpected session attribute (got: $(tr '\n' ';' <<<"$attrs"))"
    return 0
  fi
  got="$(sed -n 's/^Session-Timeout = //p' <<<"$attrs")"
  [[ "$got" =~ ^[0-9]+$ ]] && [ "$got" -ge "$min" ] && [ "$got" -le "$max" ] || fail "$nr" "expected Session-Timeout $min to $max, got '${got:-none}'"
  grep -qxF 'Termination-Action = 1' <<<"$attrs" || fail "$nr" "accept lacks Termination-Action = RADIUS-Request"
}
