# Attributes of the Access-Accept (#54)

> Status: approved by the owner, 2026-12-25.

## Behavior

- Every accept carries `Session-Timeout` and `Termination-Action = RADIUS-Request`: the access point lets the device
  log in again in the background when the time is up.
- New optional top-level setting `sessionTimeoutSeconds`. Default 14400 (4 hours), at least 900. `0` sends no
  `Session-Timeout`, except for a guest with an end date.
- A guest gets at most the time until the end date. FreeRADIUS' cached answer ends with it, and a cached answer is
  given out with the time that is left then.
- With `0`, a guest with an end date gets the time left, at most 30 days (some devices read the value as signed).
- With the default a person removed in ChurchTools is off the WiFi after about 4.5 hours (15 minutes refresh, 15 minutes
  answer cache, 4 hours session), if the refresh job runs and the access point follows `Session-Timeout`. While the ct-pass-store backend is down, a connected member can't
  log in again once their session ends.

## Structure

ct-radius prints `Ct-Session-Timeout` (seconds) and, for a guest with an end date, `Ct-Valid-Until` (epoch seconds).
`CtAuthProvider` puts the setting into the `ChallengeResponse`, `ct-guests` the end date. `inner-tunnel` takes the
smaller of the two, sets both reply attributes and shortens the answer cache entry (`ct_answer_cache` stores both).

## Tests

The printed lines, the schema, and the EAP runs: normal session, guest close to the end (fresh, cached, ended), `0`,
the real build. Real access points: by the owner before the release.
