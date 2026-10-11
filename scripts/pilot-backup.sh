#!/usr/bin/env bash
# Encrypted whole-database backup. Requires age and an independent copy afterwards.
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/pilot-common.sh"
: "${AGE_RECIPIENT:?Set AGE_RECIPIENT to a public age recipient}"
command -v age >/dev/null
umask 077
BACKUP_DIR="${BACKUP_DIR:-$ROOT/backups}"
mkdir -p -- "$BACKUP_DIR"
dest="$BACKUP_DIR/yunji-$(date -u +%Y%m%dT%H%M%SZ)-$$.dump.age"
tmp="$(mktemp "$BACKUP_DIR/.partial.XXXXXX")"
trap 'rm -f -- "$tmp"' EXIT
dc exec -T db pg_dump -U postgres -d yunji --format=custom --no-owner | age -r "$AGE_RECIPIENT" > "$tmp"
test -s "$tmp"
mv -- "$tmp" "$dest"
sha256sum "$dest" > "$dest.sha256"
printf 'Encrypted backup: %s\n' "$dest"
# No automatic deletion: retention and independent upload must be configured and verified.
