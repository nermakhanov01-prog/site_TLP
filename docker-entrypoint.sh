#!/bin/sh
set -e

# Применяем миграции БД (идемпотентно) перед стартом приложения
echo "[entrypoint] applying DB migrations..."
node scripts/migrate-sqlite.mjs
node scripts/migrate-security.mjs --apply
node scripts/migrate-invoices.mjs --apply
node scripts/migrate-integrations.mjs --apply

# exec — чтобы Next.js получал SIGTERM (graceful shutdown)
exec "$@"
