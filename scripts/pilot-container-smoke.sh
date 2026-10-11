#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ ]] || { echo "CI-only smoke; refuses local production execution" >&2; exit 2; }
export YUNJI_COMPOSE_PROJECT="yunji-ci-$GITHUB_RUN_ID"
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
export YUNJI_ENV_FILE="$ROOT/deploy/.env.example"
source "$ROOT/scripts/pilot-common.sh"
finish() { dc logs --tail 40 app db; dc down; }
trap finish EXIT
dc config --quiet
dc build app
dc up -d --wait --wait-timeout 180 db app
dc exec -T app node -e "fetch('http://127.0.0.1:4100/api/health').then(async r=>{if(!r.ok)process.exit(1);const d=await r.json();if(d.database!=='postgres'&&d.engine!=='postgres'){console.log(d);} })"
role="$(dc exec -T db psql -U postgres -d yunji -Atc "SELECT rolsuper::text||','||rolcreatedb::text||','||rolcreaterole::text FROM pg_roles WHERE rolname='yunji'")"
test "$role" = 'false,false,false'
# No proxy: no DNS, certificates or external mail in this smoke test.
dc exec -T db psql -U yunji -d yunji -v ON_ERROR_STOP=1 -c "CREATE TABLE deploy_smoke(value text); INSERT INTO deploy_smoke VALUES ('restore-check');"
umask 077
tmp="$(mktemp -d)"
age-keygen -o "$tmp/identity" 2>/dev/null
export AGE_RECIPIENT="$(age-keygen -y "$tmp/identity")"
export AGE_IDENTITY_FILE="$tmp/identity" BACKUP_DIR="$tmp/backups"
bash "$ROOT/scripts/pilot-backup.sh"
backup="$(find "$BACKUP_DIR" -name '*.dump.age' -print -quit)"
bash "$ROOT/scripts/pilot-restore-test.sh" "$backup" yunji_restore_test_ci
test "$(dc exec -T db psql -U postgres -d yunji_restore_test_ci -Atc 'SELECT value FROM deploy_smoke')" = restore-check
if bash "$ROOT/scripts/pilot-restore-test.sh" "$backup" yunji; then echo 'Unsafe target accepted' >&2; exit 1; fi
if bash "$ROOT/scripts/pilot-restore-test.sh" "$backup" yunji_restore_test_ci; then echo 'Existing target accepted' >&2; exit 1; fi
rm -r -- "$tmp"
echo 'PASS container initialization, restricted app role, health, encrypted dump and new-database restore'
