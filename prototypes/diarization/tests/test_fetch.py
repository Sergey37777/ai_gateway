import io
import shutil

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import soundfile as sf

from diar import audio as au
from diar import fetch
from diar.mtedx import find_talks

SR = 16_000


def flac_bytes(seconds: float, freq: float) -> bytes:
    t = np.arange(int(seconds * SR)) / SR
    buf = io.BytesIO()
    sf.write(buf, (0.3 * np.sin(2 * np.pi * freq * t)).astype(np.float32), SR, format="FLAC")
    return buf.getvalue()


def test_mtedx_parquet_to_talks(tmp_path, monkeypatch):
    rows = {"audio": [], "talk_id": [], "segment_id": [], "start": [], "end": []}
    for talk, freq in (("t1", 300), ("t2", 500)):
        for i in range(3):
            start = 1.0 + i * 3.0
            rows["audio"].append({"bytes": flac_bytes(2.0, freq), "path": None})
            rows["talk_id"].append(talk)
            rows["segment_id"].append(i)
            rows["start"].append(start)
            rows["end"].append(start + 2.0)
    source = tmp_path / "src.parquet"
    pq.write_table(pa.table(rows), source)

    def fake_download(_url, dest):
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(source, dest)
        return dest

    monkeypatch.setattr(fetch, "download", fake_download)
    fetch.fetch_mtedx(tmp_path / "work", shards=1, min_talks=1)

    talks = find_talks(tmp_path / "work" / "raw" / "mtedx")
    assert [t.talk_id for t in talks] == ["t1", "t2"]
    assert talks[0].segments == [(1.0, 3.0), (4.0, 6.0), (7.0, 9.0)]
    x = au.load(talks[0].audio)
    assert au.rms(x[int(1.2 * SR) : int(2.8 * SR)]) > 0.1  # речь на своём месте
    assert au.rms(x[int(3.2 * SR) : int(3.8 * SR)]) < 1e-3  # между сегментами тишина
    assert not (tmp_path / "work" / "raw" / "mtedx-pieces").exists() or not any(
        (tmp_path / "work" / "raw" / "mtedx-pieces").iterdir()
    )
    assert not any((tmp_path / "work" / "raw" / "mtedx-parquet").iterdir())
