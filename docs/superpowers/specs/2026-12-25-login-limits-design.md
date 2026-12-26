# Limits of failed logins (#51)

> Status: approved by the owner, 2026-12-25.

## Behavior

- One device with one name: 5 failed logins, then a pause of 5 minutes. One name over all devices: 20, then a pause of
  5 minutes for unknown devices; devices that logged in with the name in the last 24 hours still get in.
- Counted: wrong passwords and real rejects. ct-radius marks those with `Ct-Rejected`; technical failures carry no mark.
  Malformed usernames are real rejects and end with exit code 0 (FreeRADIUS ignores the output of other codes).
- A login during a pause is rejected without a ct-radius run and doesn't extend it, nor do failures of a known device. A success clears the device's count.
- Without a `Calling-Station-Id` only the limit per name applies.
- At most 8 requests at a time (`max_servers = 8`). Memory and process limits for `ct-radius-server` in compose.
- Counters in memory, fixed values, no setting in `config.json`.

## Structure

- `ct_login_counters`: three `rlm_cache` instances. `ct_login_limits`: the policies, called from `inner-tunnel`.
- The key of a name is `Ct-Account`, a SHA-256 of the username as ct-radius cleaned it up, part of every answer and of
  the answer cache. Before the first answer FreeRADIUS uses the hash of the lower-case name as sent, which is the same
  for a plain name. So all spellings ct-radius reads as one user count together.
- Compose limits: 1 GB and 300 processes. Measured with 24 member logins at once (8 at a time): 380 MB, 102 processes.

## Known limits

- Logins with ever new names and device IDs are only slowed down by the number of requests at a time.
- Failures at exactly the same time can be counted as one, at most 8.
- The device ID isn't authenticated: failed logins sent with a known device's ID pause that device, too.
- A username sent with a VLAN (`name#30`) starts ct-radius during a pause, too: the pause is known only once ct-radius
  has read the name. No password is checked then.
- While the ct-pass-store backend doesn't answer, each member login holds one of the 8 places for about 3 seconds; other
  logins wait.
- A pause isn't logged; `docs/setup.md` says how to recognize one.
- A device with an old stored password waits up to 5 minutes after the correction.
