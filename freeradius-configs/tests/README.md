# FreeRADIUS login tests

`run-eap-tests.sh` starts a real FreeRADIUS 3.2 (Ubuntu package, unpacked locally) with the
configs from `freeradius-configs/` and logs in over PEAP/MSCHAPv2 with `eapol_test`.
ct-radius is replaced by `fake-ct-radius.sh`, and the answer cache TTL is shortened to 6 s.

It proves that:

- one login runs ct-radius exactly once (on a cache miss), and a repeat login within the TTL runs it 0 times
- a wrong password is rejected, and a changed password is picked up (cached answer fails, one retry)
- a reject or an error from ct-radius rejects the login, and nothing is cached for it
- the VLAN attributes reach the final Access-Accept, and users without a VLAN get none

## Prerequisites

- Ubuntu 24.04 with `eapol_test` (package `eapoltest`, or the wpa_supplicant build tool) and `openssl`
- `apt-get download` and `dpkg -x` work without root; the packages are unpacked into `.cache/`
- ports 1812, 1813 and 18120 on 127.0.0.1 must be free

## Run

    bash freeradius-configs/tests/run-eap-tests.sh

Exit code 0 means all 11 scenarios passed. Everything generated lives in `.cache/` (gitignored);
the downloaded packages are reused, the raddb is rebuilt each run. The test is fully local and
never contacts ChurchTools or the ct-pass-store backend.
