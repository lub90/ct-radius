#!/usr/bin/env bash
# Loads the member and guest lists from ChurchTools now, instead of waiting for the next run of the
# ct-radius-refresh service (every 15 minutes). Use it after adding a person or a guest, or after changing a
# username: logins never load ChurchTools for a name they don't know.
#
# Run it in the container's folder, with sudo like every docker compose command there (.env is not readable for you):
#   sudo ./refresh-now.sh
# It runs the same refresh as the service, as the service's user, and prints its messages here; a refresh that is
# already running is waited for. The exit code is the refresh's: 0 = every module's list was loaded.
set -euo pipefail
cd "$(dirname "$0")"
exec docker compose exec -T ct-radius-refresh node /ct-radius/dist/index.js refresh --config /ct-radius/config.json --env /ct-radius/.env
