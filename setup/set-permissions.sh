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
