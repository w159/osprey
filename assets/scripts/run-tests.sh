#!/usr/bin/env bash
# Run the agent-assets test suite via uv (ephemeral pytest, no venv pollution).
# Usage: scripts/run-tests.sh [extra pytest args]
set -euo pipefail
cd "$(dirname "$0")/.."
exec uv run --no-project --with pytest python -m pytest "$@"
