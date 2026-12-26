"""API правки расшифровки: `PATCH …/result` и `POST …/result/reset` (этап 8)."""

import threading
import uuid
from dataclasses import replace

import pytest

from ai_gateway.backends.base import TranscriptionResult, Word
from tests.conftest import GatewayClient, MakeClient
from tests.fakes import FakeTranscriptionBackend, make_result
from tests.test_api_transcriptions import URL, create, wait_status

RESULT = replace(
    make_result("привет ляпин"),
    words=[Word(" привет", 0.0, 0.5), Word(" ляпин", 0.5, 1.0)],
)


async def ready(
    make_client: MakeClient, result: TranscriptionResult = RESULT
) -> tuple[GatewayClient, str]:
    client = await make_client(backend=FakeTranscriptionBackend(result))
    tid = (await create(client))["id"]
    await wait_status(client, tid, "done")
    return client, f"{URL}/{tid}/result"


async def test_edit_and_reset(make_client):
    client, url = await ready(make_client)
    before = (await client.get(url)).json()
    assert (before["revision"], before["edited"]) == (0, False)
    r = await client.patch(url, json={"revision": 0, "words": [1, 2], "text": "Ляпин"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["revision"], body["edited"], body["text"]) == (1, True, "привет Ляпин")
    assert body["words"][1] == {"word": " Ляпин", "start": 0.5, "end": 1.0}
    assert (await client.get(url)).json() == body
    assert "привет Ляпин" in (await client.get(url, params={"format": "srt"})).text
    assert (await client.get(url, params={"format": "text"})).text == "привет Ляпин"

    r = await client.post(f"{url}/reset", json={"revision": 1})
    assert r.status_code == 200
    assert r.json() == {**before, "revision": 2}


async def test_edit_segment_without_words(make_client):
    client, url = await ready(make_client, make_result("привет ляпин"))
    r = await client.patch(url, json={"revision": 0, "segment": 0, "text": "Привет, Ляпин"})
    assert r.json()["text"] == "Привет, Ляпин"
    assert "words" not in r.json()


async def test_edit_conflicts(make_client):
    client, url = await ready(make_client)
    r = await client.post(f"{url}/reset", json={"revision": 0})
    assert (r.status_code, r.json()["error"]["code"]) == (409, "invalid_state")
    await client.patch(url, json={"revision": 0, "words": [0, 1], "text": "Привет"})
    for path, body in (
        (url, {"revision": 0, "words": [0, 1], "text": "x"}),
        (f"{url}/reset", {"revision": 0}),
    ):
        r = await client.request("PATCH" if path == url else "POST", path, json=body)
        assert (r.status_code, r.json()["error"]["code"]) == (409, "transcription_conflict")


@pytest.mark.parametrize(
    ("body", "param"),
    [
        ({"words": [0, 9], "text": "x"}, "words"),
        ({"words": [1, 1], "text": "x"}, "words"),
        ({"segment": 0, "text": "x"}, "segment"),
        ({"text": "x"}, "words"),
        ({"words": [0, 1], "segment": 0, "text": "x"}, "words"),
        ({"words": [0, 1], "text": "а\x00"}, "text"),
        ({"words": [0, 1], "text": "а" * 10_001}, "text"),
        ({"words": [0, 1]}, "text"),
    ],
)
async def test_edit_validation(make_client, body, param):
    client, url = await ready(make_client)
    r = await client.patch(url, json={"revision": 0, **body})
    assert (r.status_code, r.json()["error"]["param"]) == (400, param)
    assert (await client.get(url)).json()["revision"] == 0


async def test_edit_not_found_and_not_ready(make_client):
    gate = threading.Event()
    client = await make_client(backend=FakeTranscriptionBackend(transcribe_gate=gate))
    body = {"revision": 0, "words": [0, 1], "text": "x"}
    r = await client.patch(f"{URL}/{uuid.uuid4()}/result", json=body)
    assert (r.status_code, r.json()["error"]["code"]) == (404, "transcription_not_found")
    tid = (await create(client))["id"]
    r = await client.patch(f"{URL}/{tid}/result", json=body)
    assert (r.status_code, r.json()["error"]["code"]) == (409, "transcription_not_ready")
    r = await client.post(f"{URL}/{tid}/result/reset", json={"revision": 0})
    assert r.json()["error"]["code"] == "transcription_not_ready"
    gate.set()
    await wait_status(client, tid, "done")
