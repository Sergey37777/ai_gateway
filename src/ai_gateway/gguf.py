"""Разбор начала GGUF-файла: метаданные архитектуры без скачивания весов (этап 12)."""

import struct
from collections.abc import Mapping

MAGIC = b"GGUF"
_STRING, _ARRAY = 8, 9
# тип значения GGUF → формат struct
_SCALARS: Mapping[int, str] = {
    0: "B",
    1: "b",
    2: "H",
    3: "h",
    4: "I",
    5: "i",
    6: "f",
    7: "?",
    10: "Q",
    11: "q",
    12: "d",
}


class GgufError(ValueError):
    """Это не GGUF или заголовок повреждён."""


class _Cut(Exception):
    """Прочитанный кусок файла закончился раньше метаданных."""


class _Reader:
    def __init__(self, data: bytes) -> None:
        self._data = data
        self._at = 0

    def take(self, size: int) -> bytes:
        end = self._at + size
        if end > len(self._data):
            raise _Cut
        chunk = self._data[self._at : end]
        self._at = end
        return chunk

    def scalar(self, kind: int) -> int | float | bool:
        fmt = _SCALARS.get(kind)
        if fmt is None:
            raise GgufError(f"Неизвестный тип значения GGUF: {kind}")
        value: int | float | bool = struct.unpack("<" + fmt, self.take(struct.calcsize(fmt)))[0]
        return value

    def uint(self, kind: int) -> int:
        return int(self.scalar(kind))

    def string(self) -> str:
        return self.take(self.uint(10)).decode("utf-8", errors="replace")

    def value(self, kind: int) -> object:
        if kind == _STRING:
            return self.string()
        if kind == _ARRAY:
            item, count = self.uint(4), self.uint(10)
            return [self.value(item) for _ in range(count)]
        return self.scalar(kind)


def parse_metadata(data: bytes) -> dict[str, object]:
    """Метаданные из начала файла; обрезанный хвост (обычно словарь токенов) отбрасывается."""
    if data[:4] != MAGIC:
        raise GgufError("Файл не похож на GGUF")
    reader = _Reader(data[4:])
    result: dict[str, object] = {}
    try:
        reader.uint(4)  # версия
        reader.uint(10)  # число тензоров
        for _ in range(reader.uint(10)):
            key = reader.string()
            result[key] = reader.value(reader.uint(4))
    except _Cut:
        pass
    return result
