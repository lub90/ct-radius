#!/usr/bin/env bash
# Builds the ct-radius image (ct-radius-server:latest) from docker/Dockerfile.
# Extra arguments go to "docker build", e.g. --platform linux/arm64 --load or --no-cache.
# Run it as a member of the docker group, or with sudo.
# Every build brings the current Ubuntu and FreeRADIUS updates: --pull fetches the newest Ubuntu image, and
# PACKAGES_DATE (today, UTC) makes Docker install the packages again instead of taking them from its cache. Within a day
# the cache is used; --no-cache installs them again at once.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

image="ct-radius-server:latest"
echo "Building image $image"
docker build --pull --build-arg "PACKAGES_DATE=$(date -u +%F)" -f docker/Dockerfile -t "$image" "$@" .
