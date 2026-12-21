#!/usr/bin/env bash
# docker на Windows по SSH. Хранилище учётных данных Windows из SSH-сессии недоступно,
# поэтому — отдельный конфиг без него (%USERPROFILE%\.docker-ssh, создаётся один раз).
set -euo pipefail
HOST="${DIAR_HOST:-aigw-win}"
ssh "$HOST" "set \"DOCKER_CONFIG=%USERPROFILE%\\.docker-ssh\" & set \"DOCKER_HOST=npipe:////./pipe/dockerDesktopLinuxEngine\" & docker $*"
