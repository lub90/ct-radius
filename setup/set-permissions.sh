#!/bin/bash

# GID of the container's freerad user (docker/Dockerfile)
FREERAD_GID=65998

# Files that need write access
WRITABLE_FILES=(
  "authorize.log"
  "radius.log"
)

# Files that should be read-only
READONLY_FILES=(
  "ca.pem"
  "clients.conf"
  "config.json"
  "server.key"
  "server.pem"
  ".env"
  "decryption.pem"
  "machine-client.pem"
)

# logrotate on this host and the folder it reads (other paths: for the tests). A normal user may not have /usr/sbin in
# PATH, so the program is looked for there too.
LOGROTATE="${LOGROTATE:-/usr/sbin/logrotate}"
LOGROTATE_DIR="${LOGROTATE_DIR:-/etc/logrotate.d}"

# Installs the folder's logrotate.conf on the host, as root's file (logrotate ignores others). It runs as root there, so
# it is shown first, and exactly the shown text is installed. Never overwrites a file, never installs without a "y".
install_log_rotation() {
  local conf="$TARGET_DIR/logrotate.conf"
  local target="$LOGROTATE_DIR/ct-radius"
  local command content answer=""
  command="sudo install -o root -g root -m 644 $(printf '%q %q' "$conf" "$target")"

  if [ ! -f "$conf" ]; then
    echo "⚠️ File not found: $conf. Without it the log files grow without limit: run generate-necessary-files.sh again for this folder (it keeps your files), then this script."
    return
  fi
  if [ ! -d "$LOGROTATE_DIR" ] || { [ ! -x "$LOGROTATE" ] && ! command -v logrotate > /dev/null; }; then
    echo "⚠️ This host has no logrotate (or no folder $LOGROTATE_DIR): install it (e.g. sudo apt install logrotate), then run this script again. Until then the log files grow without limit."
    return
  fi
  if cmp -s "$conf" "$target"; then
    echo "✅ Log rotation is already installed: $target"
    return
  fi
  if [ -e "$target" ] || [ -L "$target" ]; then
    echo "⚠️ $target differs from $conf and was not changed. To replace it:"
    echo "   $command"
    echo "   For a second installation on this host, use another file name there."
    return
  fi

  if [ ! -r "$conf" ]; then
    echo "⚠️ Log rotation not installed: $conf can't be read by you."
    return
  fi
  content="$(cat "$conf"; echo x)" # the x keeps empty lines at the end
  content="${content%x}"
  if [[ "${content//[$'\n\t']/}" == *[[:cntrl:]]* ]]; then # e.g. escape sequences that hide lines on the terminal
    echo "⚠️ Log rotation not installed: $conf contains control characters. Check it, or delete it and run generate-necessary-files.sh again."
    return
  fi
  echo "🔄 The log files grow without limit until logrotate rotates them. This file does it:"
  echo ""
  printf '%s' "$content"
  echo ""
  read -rp "Install it as $target? [y/N] " answer
  case "$answer" in
    y | Y | yes | Yes | YES)
      if printf '%s' "$content" | sudo install -o root -g root -m 644 /dev/stdin "$target"; then
        echo "✅ Log rotation installed: $target"
        return
      fi
      ;;
  esac
  echo "⚠️ Log rotation not installed: the log files grow without limit. To install it later:"
  echo "   $command"
}

# Ask user for target directory
read -rp "📂 Enter the path where the files are located: " TARGET_DIR
TARGET_DIR=$(eval echo "$TARGET_DIR")

# Check if path exists and is a directory
if [ ! -d "$TARGET_DIR" ]; then
  echo "❌ Error: $TARGET_DIR does not exist or is not a directory."
  exit 1
fi

# Before 2026-12: the secrets file was var.env, and the container group was 998
if [ -f "$TARGET_DIR/var.env" ]; then
  if [ -f "$TARGET_DIR/.env" ]; then
    echo "⚠️ $TARGET_DIR/var.env found next to .env: it is no longer used, but still holds secrets (and may be readable by the old group 998). Delete it once .env has all values: sudo rm $TARGET_DIR/var.env"
  else
    echo "⚠️ $TARGET_DIR/var.env found: the secrets file is now called .env. Rename it (sudo mv var.env .env), update docker-compose.yml (see docs/setup.md, Upgrading), then run this script again."
  fi
fi
# The host should have no group of its own with this id: it gets read access to the secrets
host_group="$(getent group "$FREERAD_GID" | cut -d: -f1 || true)"
if [ -n "$host_group" ]; then
  echo "⚠️ Group id $FREERAD_GID belongs to the host group '$host_group'. Its members can read the secrets in $TARGET_DIR."
fi

echo "🔧 Setting group ownership of files in $TARGET_DIR to freerad (GID $FREERAD_GID)..."
echo ""

# Writable files: chown + chmod 660
for file in "${WRITABLE_FILES[@]}"; do
  full_path="$TARGET_DIR/$file"
  if [ -f "$full_path" ]; then
    sudo chown root:$FREERAD_GID "$full_path"
    sudo chmod 660 "$full_path"
    echo "✅ Write permissions set for: $full_path"
  else
    echo "⚠️ File not found: $full_path"
  fi
done

# Read-only files: chown + chmod 640
for file in "${READONLY_FILES[@]}"; do
  full_path="$TARGET_DIR/$file"
  if [ -f "$full_path" ]; then
    sudo chown root:$FREERAD_GID "$full_path"
    sudo chmod 640 "$full_path"
    echo "✅ Read permissions set for: $full_path"
  else
    echo "⚠️ File not found: $full_path"
  fi
done

echo ""
echo "🚀 Permissions successfully updated in $TARGET_DIR."

echo ""
install_log_rotation
exit 0
