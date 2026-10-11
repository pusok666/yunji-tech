#!/usr/bin/env bash
set -euo pipefail
# PostgreSQL 17 psql reads the password from environment, not command arguments.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv app_password APP_DB_PASSWORD
CREATE ROLE yunji LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'app_password';
ALTER DATABASE yunji OWNER TO yunji;
ALTER SCHEMA public OWNER TO yunji;
SQL
