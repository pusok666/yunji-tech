#!/usr/bin/env bash
# Restore only into a NEW test database; never replaces the production database.
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/pilot-common.sh"
: "${AGE_IDENTITY_FILE:?Set private age identity file path}"
backup="${1:?Usage: pilot-restore-test.sh backup.dump.age yunji_restore_test_NAME}"
target="${2:?Provide a new test database name}"
[[ "$target" =~ ^yunji_restore_test_[a-z0-9_]+$ ]] || { echo "Only yunji_restore_test_* names allowed" >&2; exit 1; }
command -v age >/dev/null
test -f "$backup"; test -f "$AGE_IDENTITY_FILE"
sha256sum -c "$backup.sha256"
# createdb fails if target already exists. No drop/overwrite command.
dc exec -T db createdb -U postgres "$target"
age -d -i "$AGE_IDENTITY_FILE" "$backup" | dc exec -T db pg_restore -U postgres -d "$target" --exit-on-error --no-owner --no-privileges
dc exec -T db psql -U postgres -d "$target" -v ON_ERROR_STOP=1 -c "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename;"
printf 'Restore completed into %s; inspect business balances and account state. Test database retained.\n' "$target"
