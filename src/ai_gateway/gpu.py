"""Видеокарта по данным `nvidia-smi`: объём, занятая память и фон без моделей (этап 12)."""

import subprocess
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from loguru import logger

from ai_gateway.lifecycle import run_blocking

_COMMAND = (
    "nvidia-smi",
    "--query-gpu=name,memory.total,memory.used",
    "--format=csv,noheader,nounits",
)


@dataclass(frozen=True, slots=True)
class Gpu:
    name: str
    total_mb: int
    used_mb: int


def parse_smi(output: str) -> Gpu | None:
    """Первая видеокарта из вывода `nvidia-smi`; непонятный вывод — `None`."""
    for line in output.splitlines():
        # имя карты может содержать запятую, числа — всегда последние
        parts = [p.strip() for p in line.rsplit(",", 2)]
        if len(parts) == 3 and parts[1].isdigit() and parts[2].isdigit():
            return Gpu(parts[0], int(parts[1]), int(parts[2]))
    return None


def _run_smi() -> Gpu | None:
    try:
        done = subprocess.run(_COMMAND, capture_output=True, text=True, timeout=10, check=False)
    except (OSError, subprocess.SubprocessError):
        return None  # нет драйвера NVIDIA (Mac, CPU)
    if done.returncode != 0:
        logger.warning("nvidia-smi завершилась с кодом {}", done.returncode)
        return None
    return parse_smi(done.stdout)


async def query_gpu() -> Gpu | None:
    return await run_blocking(_run_smi)


GpuQuery = Callable[[], Awaitable[Gpu | None]]


class GpuMonitor:
    """Помнит, сколько памяти занимает система, когда моделей в памяти нет."""

    def __init__(self, query: GpuQuery = query_gpu) -> None:
        self._query = query
        self._baseline_mb: int | None = None

    @property
    def baseline_mb(self) -> int | None:
        return self._baseline_mb

    async def read(self, *, idle: bool = False) -> Gpu | None:
        """Состояние карты; `idle` — ни шлюз, ни Ollama сейчас не держат моделей."""
        gpu = await self._query()
        if gpu is not None and idle:
            self._baseline_mb = gpu.used_mb
        return gpu
