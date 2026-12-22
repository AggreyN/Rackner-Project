#!/usr/bin/env bash
# Run the real website against the real backend, with a throwaway database,
# sample data, the mock AI model and no SAM key.
#   scripts/live.sh          start both, Ctrl-C to stop and delete the data
#   scripts/live.sh --check  start both, run the live browser test, stop
# Login: see EMAIL and PASSWORD in rackner-backend-starter/scripts/seed_live.py
set -euo pipefail
cd "$(dirname "$0")/.."
API=8200 WEB=3200
command -v npx >/dev/null || export PATH="$HOME/.nvm/versions/node/v20.20.2/bin:$PATH"

for port in $API $WEB; do
  if lsof -nP -iTCP:$port -sTCP:LISTEN >/dev/null; then
    echo "Port $port is already in use. Is live.sh already running?" >&2; exit 1
  fi
done

DATA=$(mktemp -d)
PIDS=()
cleanup() {
  for pid in ${PIDS[@]+"${PIDS[@]}"}; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$DATA"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# Set here, these win over any .env file, so no real key or database is used.
export APP_ENV=dev AUTH_MODE=local LLM_MODE=mock OCR_MODE=off STORAGE_BACKEND=local
export SAM_GOV_API_KEY= DATABASE_URL="sqlite:///$DATA/live.db" UPLOAD_DIR="$DATA/uploads"
export ALLOWED_ORIGINS="http://localhost:$WEB" JWT_SECRET="$(openssl rand -hex 32)"
export NEXT_PUBLIC_API_URL="http://localhost:$API" NEXT_DIST_DIR=.next/live

cd rackner-backend-starter
venv/bin/python -m alembic upgrade head >"$DATA/migrate.log" 2>&1 || { cat "$DATA/migrate.log"; exit 1; }
venv/bin/python scripts/seed_live.py
# In the check the API reaches no outside service: a dead proxy fails every call.
if [ "${1:-}" = "--check" ]; then export HTTPS_PROXY=http://127.0.0.1:9; fi
venv/bin/python -m uvicorn app.main:app --port $API >"$DATA/api.log" 2>&1 & PIDS+=($!)
unset HTTPS_PROXY
cd ../frontend
# next directly, not through npm: killing npm would leave the server running.
node node_modules/next/dist/bin/next dev --port $WEB >"$DATA/web.log" 2>&1 & PIDS+=($!)

for url in "http://localhost:$API/docs" "http://localhost:$WEB/login"; do
  for _ in $(seq 120); do curl -sf -o /dev/null "$url" && continue 2; sleep 0.5; done
  echo "$url did not start:" >&2; tail -n 30 "$DATA"/*.log >&2; exit 1
done

if [ "${1:-}" = "--check" ]; then
  npx playwright test -c playwright.live.config.ts || { tail -n 30 "$DATA/api.log" >&2; exit 1; }
else
  echo "Website: http://localhost:$WEB   API: http://localhost:$API   Ctrl-C to stop"
  wait
fi
