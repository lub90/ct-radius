# FreeRADIUS login tests

`run-eap-tests.sh` starts a real FreeRADIUS 3.2 (Ubuntu package, unpacked locally) with the
configs from `freeradius-configs/` and logs in over PEAP/MSCHAPv2 with `eapol_test`. The answer
cache TTL is shortened to 6 s. It has two modes. The `eapol_test` login and the checks of the answer (accept or
reject, VLAN attributes) are in `eapol-lib.sh`, shared with `docker/compose-login-test.sh`, which logs in against the
shipped Docker setup (see `docs/testing.md`).

## Default: the exec contract, with a fake ct-radius

    bash freeradius-configs/tests/run-eap-tests.sh

ct-radius is replaced by `fake-ct-radius.sh`. Exit code 0 and `All 42 scenarios passed.` prove that:

- one login runs ct-radius exactly once (on a cache miss), and a repeat login within the TTL runs it 0 times
- a wrong password is rejected, and a changed password is picked up (cached answer fails, one retry)
- a reject or an error from ct-radius rejects the login, and nothing is cached for it
- every login has exactly one line with its result, device, access point and username in `radius.log`; nothing a device
  sends can fake a line or a field, and a log that can't be written changes no result
- only PEAP with MSCHAPv2 inside gets in: other methods and requests without EAP are refused, one with a missing or wrong
  `Message-Authenticator` gets no answer (`raw-request.mjs` sends those), and a realm in a name is never proxied
- the VLAN attributes reach the final Access-Accept (VLAN 0 too), and users without a VLAN get none

## `--real`: the login path end to end

    bash freeradius-configs/tests/run-eap-tests.sh --real

Builds `typescript/` (`npm run build`), starts local fakes of ChurchTools and the ct-pass-store
backend (`typescript/tests/e2e/fakeServices.ts`, https with a throw-away CA) and lets FreeRADIUS run
the real `typescript/dist/index.js` through the exec line of `inner-tunnel`:

    <run>/timed-exec.sh /usr/bin/env NODE_EXTRA_CA_CERTS=<run>/ca.pem <node> <repo>/typescript/dist/index.js
        --log <run>/authorize.log --config <run>/config.json --env <run>/.env

`<run>` is `.cache/real/`, rebuilt each run; `<node>` is the `node` on `PATH`. `timed-exec.sh` only
measures each ct-radius run and keeps its stderr in `<run>/ct-radius.stderr` (FreeRADIUS
drops it outside debug mode); stdout stays FreeRADIUS' answer. Every secret (API token, both key passphrases, all passwords) is a fresh
random value per run, listed in `<run>/sentinels.json`; the decryption key and the machine key are
generated per run, both encrypted.

Exit code 0 and `All 14 real scenarios passed.` prove that:

1. a member is accepted with VLAN 42; 2. a member without VLAN is accepted without Tunnel attributes
3. a wrong password is rejected; 4. a guest is accepted (VLAN 40); 5. an unknown user (twice) and an unknown name with the guest prefix are rejected without any ChurchTools request
6. an expired guest is rejected; 7. a guest with a VLAN not in `allowedVlans` is rejected
8. a password changed in the backend is accepted after the cache retry
9. with ChurchTools down and an old snapshot, a member is accepted and an `ERROR` line is logged
10. with the backend down the login is rejected; 11. after `dist/index.js refresh` a login needs no `/persons` call
12. with ChurchTools down, an unknown guest name is rejected without trying ChurchTools (no error line), and the refresh job fails (its error output is searched too)
13. after 5 rejects of an unknown or malformed name ct-radius doesn't run for it any more
14. guests with unusual usernames (umlaut, space, `#`, `@`, dots) get in exactly when `usernameProblem`, the rule of the extension's form, accepts the name

After each scenario the run checks that ct-radius itself ran (its runs and its own log lines). After
all of them: every ct-radius run took less than 8 s (the slowest is printed), and no secret value and no
NT hash of a password is in any file of `<run>` or in FreeRADIUS' log; a hit prints only the secret's
name. Not searched: `sentinels.json` and `.env`, which hand the secrets out; in `<run>/cache/` the
guest passwords are allowed, the guest snapshot stores them (as ChurchTools does), but every snapshot
file there must be readable by its owner only (mode `600`). In this mode
FreeRADIUS logs as in production, without debug output: its debug output shows ct-radius' answer,
which is the cleartext password.

## Prerequisites

- Ubuntu 24.04 with `eapol_test` (package `eapoltest`, or the wpa_supplicant build tool) and `openssl`
- `apt-get download` and `dpkg -x` work without root; the packages are unpacked into `.cache/`
- ports 1812, 1813 and 18120 on 127.0.0.1 must be free; the fakes use free ports
- Node 24 on `PATH`; for `--real` also `npm ci` done in `typescript/`

Everything generated lives in `.cache/` (gitignored); the downloaded packages are reused, the
raddb is rebuilt each run. Both modes are fully local and never contact ChurchTools or the
ct-pass-store backend.
