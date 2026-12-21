# syntax=docker/dockerfile:1
# Прогоны прототипа на Windows (Docker Desktop + WSL2, GPU). База — та же, что у шлюза:
# образ уже скачан. torch приходит со своими библиотеками CUDA 12.8 (колёса cu128) —
# RTX 5070 Ti (Blackwell) их требует; база с CUDA 12.6 этому не мешает.
FROM nvidia/cuda:12.6.3-cudnn-runtime-ubuntu24.04

# ffmpeg — для torchcodec внутри pyannote.audio (сами мы подаём звук в памяти)
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3.12 ca-certificates ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:0.13.5 /uv /bin/uv

ENV UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_PYTHON_DOWNLOADS=never \
    UV_PYTHON=python3.12 \
    UV_LINK_MODE=copy \
    PATH=/opt/venv/bin:$PATH \
    PYTHONPATH=/app/src \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/cache/hf

WORKDIR /app
COPY pyproject.toml uv.lock .python-version /app/
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --group pyannote --no-install-project

# код монтируется в /app при запуске (scripts/win-run.sh), данные — в /app/work
