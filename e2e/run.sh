#!/usr/bin/env bash
# Сквозной тест: собирает бинарь, поднимает сервер на временном конфиге и прогоняет e2e.js в headless Chrome.
set -euo pipefail

cd "$(dirname "$0")"
ROOT="$(cd .. && pwd)"
PORT="${E2E_PORT:-1299}"
WORK="$(mktemp -d)"
SERVER_PID=""

cleanup() {
	if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null || true; fi
	rm -rf "$WORK"
}
trap cleanup EXIT

if curl -s -o /dev/null "http://127.0.0.1:$PORT/"; then
	echo "port $PORT is already in use, set E2E_PORT" >&2
	exit 1
fi

[ -d node_modules ] || npm install --silent

(cd "$ROOT" && go build -o "$WORK/start-page" .)
cp config.template.toml "$WORK/config.toml"
"$WORK/start-page" --config "$WORK/config.toml" --port "$PORT" > "$WORK/server.log" 2>&1 &
SERVER_PID=$!

for _ in $(seq 50); do
	curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break
	sleep 0.1
done

BASE_URL="http://localhost:$PORT" node e2e.js || { echo "--- server log:"; cat "$WORK/server.log"; exit 1; }
