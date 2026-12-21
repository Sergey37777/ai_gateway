#!/usr/bin/env bash
# Копирует код прототипа на Windows (без данных, .venv и .env) и пересобирает образ.
# Использование: scripts/win-sync.sh [--no-build]
set -euo pipefail
HOST="${DIAR_HOST:-aigw-win}"
REMOTE="${DIAR_REMOTE:-D:/Developer/my_projects/diarization-prototype}"
cd "$(dirname "$0")/.."
# на Windows ssh открывает cmd: команды через &&, пути — с прямыми слэшами
ssh "$HOST" "if not exist \"$REMOTE/code\" mkdir \"$REMOTE/code\""
COPYFILE_DISABLE=1 tar -cf - --exclude=./work --exclude=./cache --exclude=./.venv \
    --exclude=./.env --exclude='__pycache__' --exclude='.pytest_cache' --exclude='.ruff_cache' . \
    | ssh "$HOST" "tar -xf - -C \"$REMOTE/code\""
if [[ "${1:-}" != "--no-build" ]]; then
    scripts/win-docker.sh build -q -t diar-proto "$REMOTE/code"
fi
