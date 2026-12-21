import numpy as np

from diar import audio as au

SR = au.SAMPLE_RATE


def tone(seconds, freq=440.0, amp=0.5):
    t = np.arange(int(seconds * SR)) / SR
    return (amp * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def test_to_mono16k_resamples_and_downmixes():
    stereo = np.stack([tone(1.0), tone(1.0)], axis=1)
    x = au.to_mono16k(np.repeat(stereo, 3, axis=0), 48_000)
    assert x.dtype == np.float32
    assert abs(x.size - SR) <= 1


def test_trim_silence():
    x = np.concatenate([np.zeros(SR), tone(0.5), np.zeros(SR)]).astype(np.float32)
    y = au.trim_silence(x)
    assert 0.5 * SR <= y.size <= 0.5 * SR + 2 * int(0.02 * SR)
    assert au.trim_silence(np.zeros(SR, dtype=np.float32)).size == 0


def test_set_rms_db():
    y = au.set_rms_db(tone(1.0), -20.0)
    assert abs(20 * np.log10(au.rms(y)) + 20.0) < 0.01


def test_phone_call_bandlimits_and_adds_noise():
    rng = np.random.default_rng(0)
    low = au.phone_call(tone(1.0, freq=100.0, amp=0.3), snr_db=60.0, rng=rng)
    mid = au.phone_call(tone(1.0, freq=1000.0, amp=0.3), snr_db=60.0, rng=rng)
    assert au.rms(low) < 0.2 * au.rms(mid)  # 100 Гц почти вырезан
    noisy = au.phone_call(tone(1.0, freq=1000.0, amp=0.3), snr_db=10.0, rng=rng)
    assert np.max(np.abs(noisy)) <= 0.99


def test_save_load_roundtrip(tmp_path):
    x = tone(0.25, amp=0.25)
    au.save(tmp_path / "a" / "x.wav", x)
    y = au.load(tmp_path / "a" / "x.wav", start=0.05, end=0.15)
    assert y.size == int(0.1 * SR)
    assert np.allclose(y, x[int(0.05 * SR) : int(0.15 * SR)], atol=1e-4)
    assert abs(au.duration(tmp_path / "a" / "x.wav") - 0.25) < 1e-6
