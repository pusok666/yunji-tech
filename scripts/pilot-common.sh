#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${YUNJI_ENV_FILE:-$ROOT/deploy/.env}"
COMPOSE_FILE="$ROOT/deploy/compose.yaml"
dc() { docker compose --project-name "${YUNJI_COMPOSE_PROJECT:-yunji-pilot}" --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"; }
