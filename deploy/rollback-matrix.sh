#!/usr/bin/env bash
# Proves generation/floor decisions and that an incompatible build refuses to migrate.
# Automatic database restore is not performed.
set -euo pipefail
cd "$(dirname "$0")/.."
node --import tsx apps/pi/src/cli/rollback-matrix.ts
