# Ship the log rotation (#90)

Status: built. Decided in an autonomous run with the defaults told to the owner beforehand.

## Why

`radius.log` and `authorize.log` hold usernames, devices and login times and grow without limit. `docs/setup.md` only
showed an example for logrotate, so nothing rotated unless the operator wrote the file. The example also had gaps
(checked with logrotate 3.21 on Ubuntu 24.04):

- Without `su`, logrotate skips a log whose folder is writable by a group other than root, which is how Ubuntu
  creates a user's folders. (Ubuntu's own `/etc/logrotate.conf` sets a global `su`, other systems don't.)
- With `notifempty`, rotated files only age when new lines arrive: without logins, old ones stay longer than intended.
- With a global `dateext`, a second rotation on the same day (`maxsize`) fails.

## Approaches

1. **A logrotate file for the host, installed by `set-permissions.sh` after a question (chosen).** The issue asks for a
   file from `generate-necessary-files.sh`. logrotate only reads it when it belongs to root in `/etc/logrotate.d`, and
   `set-permissions.sh` already calls `sudo` on the same folder, so the step can't be overlooked.
2. The same file, with only a documented command to install it: smaller, but nothing rotates if the step is missed.
3. Rotation inside the container: no step on the host, but the logs are bind-mounted single files (a rotated file would
   stay in the container and vanish with it), and the image would need a scheduler.

## Design

- **`setup/logrotate.conf`**: the template, for the folder `/path/to/your/folder`. `daily`, `maxsize 50M`, `rotate 30`,
  `ifempty`, `nodateext`, `su root root`, `copytruncate`, `compress`, `delaycompress`, `missingok`.
- **Retention: 30 days**, the value of the old example. The operator changes the number in `rotate`.
- **`generate-necessary-files.sh`** writes `logrotate.conf` into the folder, with the folder's absolute path (quoted, so
  a space works). Like the other files it is never overwritten. A path with a character that has a meaning in a
  logrotate file (quotes, backslash, `* ? [ ] { }`, control characters) gets a warning and no file.
- **`set-permissions.sh`**, last step: shows the file and asks whether to install it as `/etc/logrotate.d/ct-radius`
  (root, 644). Only `y`/`yes` installs; no answer (a script) means no. It installs exactly the text it showed.
  - Already installed with the same content: says so, asks nothing.
  - Another file there (own settings, or a second installation): never overwritten; prints the command.
  - No `logrotate.conf` in the folder, or no logrotate on the host: says what is missing.
  - `LOGROTATE_DIR` and `LOGROTATE` name another target folder and program, for the tests.
  - A file with control characters is refused: they could hide lines from the operator who confirms it.
  - A failed installation is reported and doesn't undo or hide the permissions set before.

## Limits

- After `rotate` is lowered, logrotate leaves the copies with higher numbers; docs/setup.md has the command to delete them.
- `maxsize` works only as often as logrotate runs (daily by default).
- Lines written between the copy and the truncation are lost.
- Whoever can write into the folder controls `docker-compose.yml`, which runs as root anyway. `su root root` gives them
  nothing new; logrotate also refuses a log that is a symlink.
- The host's logrotate service can't write below `/etc`, `/usr` and `/boot` and doesn't see `/tmp` and `/var/tmp`; docs/setup.md says so.
- The accepted risk `server/log-retention` keeps its text; the owner decides about a new wording.
