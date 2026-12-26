"""Правка строки расшифровки (этап 8): новый текст сливается со словами и сегментами.

Совпавшие слова сохраняют время, новые занимают время заменённых — перемотка, спикеры и экспорт,
построенные на словах, продолжают работать. Чистые функции: хранилище вызывает их в транзакции.
"""

from collections.abc import Sequence
from dataclasses import dataclass, replace
from difflib import SequenceMatcher

from ai_gateway.backends.base import Segment, TranscriptionResult, Word


@dataclass(frozen=True, slots=True)
class WordRange:
    """Строка записи со словами: полуинтервал индексов в общем массиве слов."""

    start: int
    end: int


@dataclass(frozen=True, slots=True)
class SegmentRef:
    """Строка записи без слов (вызовы SDK): сегмент по `id`."""

    id: int


EditTarget = WordRange | SegmentRef


def normalize_text(raw: str) -> str:
    """Переводы строк и повторы пробелов → один пробел."""
    return " ".join(raw.split())


# слово и индекс старого слова, чьё место оно занимает: по нему слово находит свой сегмент
_Placed = tuple[Word, int]


def _units(words: Sequence[Word]) -> list[list[_Placed]]:
    """Слова в том виде, как их видно: часть без ведущего пробела («-гресс») — с предыдущей."""
    units: list[list[_Placed]] = []
    for index, word in enumerate(words):
        if units and not word.word[:1].isspace():
            units[-1].append((word, index))
        else:
            units.append([(word, index)])
    return units


def _token(unit: Sequence[_Placed]) -> str:
    return "".join(word.word for word, _ in unit).strip()


def _spread(tokens: Sequence[str], hosts: Sequence[_Placed]) -> list[list[_Placed]]:
    """Новые слова делят время старых (`hosts`) пропорционально длине."""
    start, end = hosts[0][0].start, hosts[-1][0].end
    total = sum(len(t) for t in tokens)
    units: list[list[_Placed]] = []
    done = 0
    left = start
    for number, token in enumerate(tokens, start=1):
        done += len(token)
        right = end if number == len(tokens) else round(start + (end - start) * done / total, 3)
        place = max((i for word, i in hosts if word.start <= left), default=hosts[0][1])
        units.append([(Word(word=f" {token}", start=left, end=right), place)])
        left = right
    return units


def _merge(old: Sequence[Word], text: str) -> list[_Placed]:
    new = normalize_text(text).split(" ") if text.strip() else []
    units = _units(old)
    tokens = [_token(u) for u in units]
    merged: list[list[_Placed]] = []
    skip = 0  # слово, отдавшее часть времени вставке перед ним, уже учтено
    for tag, a, b, c, d in SequenceMatcher(None, tokens, new, autojunk=False).get_opcodes():
        if tag == "equal":
            merged.extend(units[a + skip : b])
            skip = 0
        elif tag == "replace" and b - a == d - c:
            # слово на слово (регистр, опечатка) — время у каждого своё
            for unit, token in zip(units[a:b], new[c:d], strict=True):
                merged.extend(_spread([token], unit))
        elif tag == "replace":
            merged.extend(_spread(new[c:d], [placed for unit in units[a:b] for placed in unit]))
        elif tag == "insert" and merged:
            host = merged.pop()
            merged.extend(_spread([_token(host), *new[c:d]], host))
        elif tag == "insert" and units:
            merged.extend(_spread([*new[c:d], tokens[0]], units[0]))
            skip = 1
    return [placed for unit in merged for placed in unit]


def merge_words(old: Sequence[Word], text: str) -> list[Word]:
    """Слова строки после правки; время не выходит за границы `old`."""
    return [word for word, _ in _merge(old, text)]


def _owners_by_text(segments: Sequence[Segment], words: Sequence[Word]) -> list[int] | None:
    """Индекс сегмента каждого слова по тексту сегментов; тексты разошлись — `None`."""
    owners: list[int] = []
    for index, segment in enumerate(segments):
        collected = ""
        while len(owners) < len(words):
            candidate = collected + words[len(owners)].word
            if not segment.text.strip().startswith(candidate.strip()):
                break
            collected = candidate
            owners.append(index)
        # у сегмента может не быть слов вовсе, но не часть слов
        if collected.strip() not in ("", segment.text.strip()):
            return None
    return owners if len(owners) == len(words) else None


def _owners_by_time(segments: Sequence[Segment], words: Sequence[Word]) -> list[int]:
    """То же по времени: последний сегмент, начавшийся не позже слова (как `groupWords` в UI)."""
    owners: list[int] = []
    index = 0
    for word in words:
        while index + 1 < len(segments) and segments[index + 1].start <= word.start:
            index += 1
        owners.append(index)
    return owners


def join_segments(segments: Sequence[Segment]) -> str:
    """Полный текст записи — так же, как его собирает бэкенд распознавания."""
    return " ".join(s.text.strip() for s in segments).strip()


def _with_segments(result: TranscriptionResult, segments: list[Segment]) -> TranscriptionResult:
    return replace(result, segments=segments, text=join_segments(segments))


def _edit_segment(
    result: TranscriptionResult, target: SegmentRef, text: str
) -> TranscriptionResult:
    if result.words:
        raise ValueError("У записи есть слова — правка по диапазону слов")
    if all(s.id != target.id for s in result.segments):
        raise ValueError(f"Нет сегмента {target.id}")
    segments = [replace(s, text=f" {text}") if s.id == target.id else s for s in result.segments]
    return _with_segments(result, [s for s in segments if s.id != target.id or text])


def apply_edit(result: TranscriptionResult, target: EditTarget, text: str) -> TranscriptionResult:
    """Результат с исправленной строкой; пустой текст удаляет её. Негодная цель → `ValueError`."""
    text = normalize_text(text)
    if isinstance(target, SegmentRef):
        return _edit_segment(result, target, text)
    words = result.words or []
    start, end = target.start, target.end
    if not 0 <= start < end <= len(words):
        raise ValueError(f"Диапазон слов {start}–{end} вне записи")
    merged = _merge(words[start:end], text)
    after = [*words[:start], *(word for word, _ in merged), *words[end:]]
    if not result.segments:
        return replace(result, words=after)

    owners = _owners_by_text(result.segments, words) or _owners_by_time(result.segments, words)
    line = owners[start:end]
    owners = [*owners[:start], *(line[place] for _, place in merged), *owners[end:]]
    segments: list[Segment] = []
    for index, segment in enumerate(result.segments):
        # сегмент, которому Whisper не дал слов, правкой соседних слов не затронут
        if index not in line:
            segments.append(segment)
            continue
        joined = "".join(w.word for w, owner in zip(after, owners, strict=True) if owner == index)
        if joined.strip():
            segments.append(segment if joined == segment.text else replace(segment, text=joined))
    return _with_segments(replace(result, words=after), segments)
