#!/usr/bin/env bash
# Эксперимент целиком в фоне на Windows (контейнер diar-exp живёт без SSH-сессии):
#   scripts/win-experiment.sh [аргументы diar.experiment]
# Ход: scripts/win-docker.sh logs -f diar-exp   (и work/experiment.log на D:)
set -euo pipefail
REMOTE="${DIAR_REMOTE:-D:/Developer/my_projects/diarization-prototype}"
D="$(dirname "$0")/win-docker.sh"
"$D" rm -f diar-exp >/dev/null 2>&1 || true
exec "$D" run -d --name diar-exp --gpus all --shm-size 2g --env-file "$REMOTE/.env" \
    -v "$REMOTE/code:/app" -v "$REMOTE/work:/app/work" -v "$REMOTE/cache/hf:/cache/hf" \
    diar-proto sh -c "\"python -m diar.experiment $* 2>&1 | tee work/experiment.log\""
