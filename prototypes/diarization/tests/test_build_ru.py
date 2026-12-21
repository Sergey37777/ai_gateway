import numpy as np
import soundfile as sf

from diar import audio as au
from diar.build_ru import build
from diar.dataset import read_manifest
from diar.dialog import DialogParams, max_concurrent
from diar.rttm import read_rttm

SR = 16_000


def fake_talk(path, freq, n_segments, seg_len=4.0, gap=1.0):
    """Выступление-«синус»: сегменты тона с тишиной между ними."""
    t = np.arange(int(seg_len * SR)) / SR
    tone = 0.3 * np.sin(2 * np.pi * freq * t)
    silence = np.zeros(int(gap * SR))
    parts, segs, pos = [], [], 0.0
    for _ in range(n_segments):
        parts += [silence, tone]
        segs.append((pos + gap, pos + gap + seg_len))
        pos += gap + seg_len
    sf.write(path, np.concatenate(parts).astype(np.float32), SR)
    return segs


def make_corpus(root, n_talks=6, n_segments=40):
    wav = root / "train" / "wav"
    wav.mkdir(parents=True)
    lines = []
    for i in range(n_talks):
        talk = f"talk{i}"
        for j, (s, e) in enumerate(fake_talk(wav / f"{talk}.flac", 200 + 100 * i, n_segments)):
            lines.append(f"{talk}_{j:04d} {talk} {s:.2f} {e:.2f}")
    (root / "train" / "txt").mkdir()
    (root / "train" / "txt" / "segments").write_text("\n".join(lines) + "\n")


def test_build_two_versions_with_matching_reference(tmp_path):
    make_corpus(tmp_path / "mtedx")
    out = tmp_path / "data"
    params = DialogParams(target_duration=40.0, overlap_prob=0.3)
    uris = build(
        tmp_path / "mtedx",
        out,
        seed=1,
        per_count=1,
        params=params,
        snr_db=20.0,
        min_talk_speech=60.0,
    )

    assert uris == ["ru-2spk-01", "ru-3spk-02", "ru-4spk-03"]
    clean, call = read_manifest(out / "ru-clean"), read_manifest(out / "ru-call")
    assert [i.uri for i in clean] == uris == [i.uri for i in call]
    for item, n in zip(clean, (2, 3, 4), strict=True):
        assert item.num_speakers == n
        wav = out / "ru-clean" / item.audio
        assert abs(au.duration(wav) - item.duration) < 0.01
        assert item.duration >= 40.0
        ref = read_rttm(out / "ru-clean" / item.rttm)[item.uri]
        assert len({s.speaker for s in ref}) == n
        assert max_concurrent(ref) <= 2
        # в эталонных сегментах звук есть, в паузах между ними — почти тишина
        x = au.load(wav)
        inside = np.concatenate([x[int(s.start * SR) : int(s.end * SR)] for s in ref])
        assert au.rms(inside) > 0.03
        assert read_rttm(out / "ru-call" / item.rttm) == read_rttm(out / "ru-clean" / item.rttm)


def test_build_is_deterministic(tmp_path):
    make_corpus(tmp_path / "mtedx")
    params = DialogParams(target_duration=30.0)
    for name in ("a", "b"):
        build(
            tmp_path / "mtedx",
            tmp_path / name,
            seed=5,
            per_count=1,
            params=params,
            snr_db=20.0,
            min_talk_speech=60.0,
        )
    for ds in ("ru-clean", "ru-call"):
        a = au.load(tmp_path / "a" / ds / "audio" / "ru-3spk-02.wav")
        b = au.load(tmp_path / "b" / ds / "audio" / "ru-3spk-02.wav")
        assert np.array_equal(a, b)
