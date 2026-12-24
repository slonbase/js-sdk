#!/usr/bin/env bash
# Runs slonbase's PocketBase compatibility suite with this SDK in place of PocketBase's.
#
#   SLONBASE_REPO   a checkout of https://github.com/ayeshrodz/slonbase
#   SLONBASE_BIN    the server to run
#   DATABASE_URL    an empty PostgreSQL database it may use
set -euo pipefail
cd "$(dirname "$0")/.."
: "${SLONBASE_REPO:?}" "${SLONBASE_BIN:?}" "${DATABASE_URL:?}"
export NODE_OPTIONS="--import $(pwd)/scripts/pocketbase-is-slonbase.mjs"
exec "$SLONBASE_REPO/compat/run.sh" slonbase "$@"
