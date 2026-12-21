#!/usr/bin/env bash
# Команда в контейнере прототипа на Windows с GPU, например:
#   scripts/win-run.sh python -m diar.fetch voxconverse
# Каталоги на D: code → /app, work → /app/work, cache/hf → /cache/hf; .env (HF_TOKEN) —
# через --env-file, если файл есть (его содержимое сюда не читается).
set -euo pipefail
REMOTE="${DIAR_REMOTE:-D:/Developer/my_projects/diarization-prototype}"
ENV_FILE=""
if ssh "${DIAR_HOST:-aigw-win}" "if exist \"$REMOTE/.env\" (exit 0) else (exit 1)"; then
    ENV_FILE="--env-file $REMOTE/.env"
fi
exec "$(dirname "$0")/win-docker.sh" run --rm --gpus all --shm-size 2g $ENV_FILE \
    -v "$REMOTE/code:/app" -v "$REMOTE/work:/app/work" -v "$REMOTE/cache/hf:/cache/hf" \
    diar-proto "$@"
