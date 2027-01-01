"""Разметка спикеров (этап 7): реплики с метками `S1…Sn`, имена спикеров и их JSON.

Движок отдаёт номера кластеров (`SpeakerTurn.speaker`), они ничего не значат и меняются от
запуска к запуску; наружу выходят метки по порядку первого появления в записи.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal, TypeGuard, get_args

from ai_gateway.backends.base import SpeakerTurn

DiarizationStatus = Literal["queued", "running", "done", "failed"]
DIARIZATION_STATUSES: tuple[DiarizationStatus, ...] = get_args(DiarizationStatus)
DIARIZATION_ACTIVE: tuple[DiarizationStatus, ...] = ("queued", "running")
MAX_SPEAKERS = 20
MAX_NAME = 60


def is_diarization_status(value: object) -> TypeGuard[DiarizationStatus]:
    return value in DIARIZATION_STATUSES


@dataclass(frozen=True, slots=True)
class LabeledTurn:
    start: float
    end: float
    speaker: str


@dataclass(frozen=True, slots=True)
class Speakers:
    """Результат разметки: модель, реплики и имена, которые дал пользователь."""

    model: str
    turns: list[LabeledTurn]
    names: dict[str, str] = field(default_factory=dict)

    @property
    def labels(self) -> list[str]:
        """Метки по порядку первого появления."""
        return list(dict.fromkeys(t.speaker for t in self.turns))


@dataclass(frozen=True, slots=True)
class Diarization:
    """Состояние разметки записи: `num_speakers` — запрошено, `speakers` — найдено."""

    status: DiarizationStatus
    error: str | None
    num_speakers: int | None
    speakers: int | None


def label_turns(turns: Sequence[SpeakerTurn]) -> list[LabeledTurn]:
    """Номера кластеров → `S1…Sn` по первому появлению; пустые реплики отбрасываются."""
    labels: dict[int, str] = {}
    result = []
    for turn in sorted(turns, key=lambda t: (t.start, t.end)):
        if turn.end <= turn.start:
            continue
        label = labels.setdefault(turn.speaker, f"S{len(labels) + 1}")
        result.append(LabeledTurn(round(turn.start, 3), round(turn.end, 3), label))
    return result


def speakers_json(speakers: Speakers) -> dict[str, object]:
    return {
        "model": speakers.model,
        "turns": [{"start": t.start, "end": t.end, "speaker": t.speaker} for t in speakers.turns],
        "names": dict(speakers.names),
    }


def _number(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise ValueError("ожидалось число")
    return float(value)


def speakers_from_json(data: Mapping[str, object]) -> Speakers:
    turns = data.get("turns")
    names = data.get("names")
    return Speakers(
        model=str(data.get("model", "")),
        turns=[
            LabeledTurn(_number(t.get("start")), _number(t.get("end")), str(t.get("speaker")))
            for t in (turns if isinstance(turns, list) else [])
            if isinstance(t, dict)
        ],
        names=(
            {str(k): str(v) for k, v in names.items() if isinstance(v, str)}
            if isinstance(names, dict)
            else {}
        ),
    )


def speaker_name(label: str, names: Mapping[str, str]) -> str:
    """Имя для показа: данное пользователем, иначе «Спикер N» (как в UI)."""
    if names.get(label):
        return names[label]
    number = label.removeprefix("S")
    known = label != number and number.isascii() and number.isdigit()
    return f"Спикер {number}" if known else label


def renamed(old: Speakers, new: Speakers) -> dict[str, str]:
    """Прежнее имя для показа → новое. Имя, которым подписан ещё один спикер, не меняется: чьё
    оно — неизвестно."""
    before = {label: speaker_name(label, old.names) for label in old.labels}
    shown = list(before.values())
    after = {name: speaker_name(label, new.names) for label, name in before.items()}
    return {
        name: other for name, other in after.items() if name != other and shown.count(name) == 1
    }


def apply_names(speakers: Speakers, changes: Mapping[str, str]) -> Speakers:
    """Новые имена (пустое — сброс к «Спикер N»); неизвестная метка — `KeyError`."""
    known = set(speakers.labels)
    names = dict(speakers.names)
    for label, raw in changes.items():
        if label not in known:
            raise KeyError(label)
        name = raw.strip()
        if name:
            names[label] = name[:MAX_NAME]
        else:
            names.pop(label, None)
    return Speakers(speakers.model, speakers.turns, names)
