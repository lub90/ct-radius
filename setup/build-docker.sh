#!/usr/bin/env bash
# Builds the ct-radius image (ct-radius-server:latest) from docker/Dockerfile.
# Extra arguments go to "docker build", e.g. --platform linux/arm64 --load or --no-cache.
# Run it as a member of the docker group, or with sudo.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

image="ct-radius-server:latest"
echo "Building image $image"
docker build -f docker/Dockerfile -t "$image" "$@" .
