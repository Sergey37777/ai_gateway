"""Векторы фрагментов: упаковка для БД и точный перебор в памяти (этап 11)."""

from collections.abc import Collection, Mapping, Sequence
from datetime import datetime

import numpy as np
import numpy.typing as npt

from ai_gateway.search.ranking import ChunkKey

Matrix = npt.NDArray[np.float32]


def _normalized(vector: Sequence[float]) -> Matrix:
    values = np.asarray(vector, dtype=np.float32)
    norm = float(np.linalg.norm(values))
    return values / norm if norm > 0 else values


def pack(vector: Sequence[float]) -> bytes:
    """float32, нормированный: близость равна скалярному произведению."""
    return _normalized(vector).astype("<f4").tobytes()


class VectorIndex:
    """Все векторы одной матрицей; источники заменяются по отдельности.

    Сам за изменениями не следит: `versions` сравнивает вызывающий, поэтому правка, удаление и
    повторная индексация обрабатываются одинаково.
    """

    def __init__(self) -> None:
        self.versions: dict[int, datetime] = {}
        self._kinds: dict[int, str] = {}
        self._parts: dict[int, tuple[list[int], Matrix]] = {}
        self._keys: list[ChunkKey] = []
        self._matrix: Matrix = np.empty((0, 0), dtype=np.float32)
        self._row_kinds: npt.NDArray[np.str_] = np.empty(0, dtype=np.str_)
        self._row_sources: npt.NDArray[np.int64] = np.empty(0, dtype=np.int64)

    def __len__(self) -> int:
        return len(self._keys)

    def update(
        self,
        versions: Mapping[int, datetime],
        kinds: Mapping[int, str],
        changed: Mapping[int, Sequence[tuple[int, bytes]]],
        size: int,
    ) -> None:
        """Состояние индекса — `versions`; `changed` — строки новых и изменённых источников.

        Векторы не того размера (`size` — у вопроса) отбрасываются: модель под тем же именем
        подменили, и сравнивать их нельзя.
        """
        parts = {sid: part for sid, part in self._parts.items() if sid in versions}
        for sid, rows in changed.items():
            good = [(position, raw) for position, raw in rows if len(raw) == size * 4]
            if good:
                joined = np.frombuffer(b"".join(raw for _, raw in good), dtype="<f4")
                parts[sid] = (
                    [position for position, _ in good],
                    joined.reshape(len(good), size).astype(np.float32),
                )
            else:
                parts.pop(sid, None)
        parts = {sid: part for sid, part in parts.items() if part[1].shape[1] == size}
        self._matrix = (
            np.concatenate([matrix for _, matrix in parts.values()])
            if parts
            else np.empty((0, size), dtype=np.float32)
        )
        self._keys = [(sid, p) for sid, (positions, _) in parts.items() for p in positions]
        self._row_kinds = np.array([kinds[sid] for sid, _ in self._keys], dtype=np.str_)
        self._row_sources = np.array([sid for sid, _ in self._keys], dtype=np.int64)
        # части — окна общей матрицы, а не вторая копия всех векторов
        self._parts, start = {}, 0
        for sid, (positions, _) in parts.items():
            end = start + len(positions)
            self._parts[sid] = (positions, self._matrix[start:end])
            start = end
        self.versions = dict(versions)

    def nearest(
        self,
        query: Sequence[float],
        *,
        min_score: float,
        kinds: Collection[str] | None,
        limit: int,
        sources: Collection[int] | None = None,
    ) -> list[ChunkKey]:
        """Ближайшие фрагменты не ниже `min_score`, от самого близкого."""
        if not self._keys:
            return []
        scores = self._matrix @ _normalized(query)
        allowed = scores >= min_score
        if kinds is not None:
            allowed &= np.isin(self._row_kinds, list(kinds))
        if sources is not None:
            allowed &= np.isin(self._row_sources, list(sources))
        rows = np.flatnonzero(allowed)
        if len(rows) > limit:
            rows = rows[np.argpartition(-scores[rows], limit - 1)[:limit]]
        ordered = rows[np.argsort(-scores[rows], kind="stable")]
        return [self._keys[row] for row in ordered.tolist()]
