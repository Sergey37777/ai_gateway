"""Каталог моделей: разбор источников, поиск, варианты, ошибки (этап 12)."""

import pytest

from ai_gateway.errors import GatewayError
from ai_gateway.gpu import Gpu, parse_smi
from ai_gateway.hub import PUBLISHERS, ModelHub, parse_source, quant_tag
from tests.fakes import FakeHub


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M", "hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M"),
        (" https://huggingface.co/a/b/tree/main ", "hf.co/a/b"),
        ("gemma4:12b", "gemma4:12b"),
        ("qwen3", "qwen3"),
        ("https://ollama.com/library/gemma4:12b", "gemma4:12b"),
        ("user/model:1", "user/model:1"),
    ],
)
def test_parse_source(text, expected):
    assert str(parse_source(text)) == expected


@pytest.mark.parametrize(
    "text",
    [
        "",
        "../../etc",
        "http://10.0.0.1:80/x",
        "evil.com/a/b",
        "evil.com/x:1",
        "hf.co/a/b/../../c",
        "hf.co/a/b:x/y",
        "gemma4:12b?x=1",
        "модель",
    ],
)
def test_parse_source_rejects(text):
    with pytest.raises(GatewayError) as info:
        parse_source(text)
    assert info.value.status_code == 400


def test_quant_tag():
    assert quant_tag("Qwen3-8B-Q4_K_M.gguf") == "Q4_K_M"
    assert quant_tag("Qwen3.8-27B-UD-Q4_K_XL.gguf") == "UD-Q4_K_XL"
    assert quant_tag("m-UD-IQ2_XXS.gguf") == "UD-IQ2_XXS"
    assert quant_tag("m-BF16.gguf") == "BF16"
    assert quant_tag("model.gguf") is None


def test_parse_smi():
    assert parse_smi("NVIDIA GeForce RTX 5070 Ti, 16303, 2366\n") == Gpu(
        "NVIDIA GeForce RTX 5070 Ti", 16303, 2366
    )
    assert parse_smi("[N/A]\n") is None


async def test_search_only_chat_models_from_publishers_and_cached():
    fake = FakeHub()
    hub = ModelHub(transport=fake.transport)
    items = await hub.search("qwen")
    # картинки и эмбеддинги отброшены, порядок — по загрузкам
    assert {i.title for i in items} == {f"{p}/Qwen3-8B-GGUF" for p in PUBLISHERS}
    assert [i.downloads for i in items] == sorted((len(p) for p in PUBLISHERS), reverse=True)
    assert all(u.params["search"] == "qwen" for u in fake.requests)
    asked = len(fake.requests)
    await hub.search("qwen")
    assert len(fake.requests) == asked
    [found] = await hub.search("qwen", everyone=True)
    assert found.source == "hf.co/someone/Qwen3-8B-GGUF"
    await hub.aclose()


async def test_inspect_hf_variants():
    hub = ModelHub(transport=FakeHub().transport)
    info = await hub.inspect(parse_source("hf.co/unsloth/Qwen3-8B-GGUF"))
    # без частей, черновых моделей и проектора; к размеру прибавлен проектор F16
    assert [(v.tag, v.size) for v in info.variants] == [
        ("UD-Q2_K_XL", 3_000_000_300),
        ("Q4_K_M", 5_000_000_300),
    ]
    assert info.variants[1].source == "hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M"
    assert info.vision
    assert not info.sharded
    assert info.shape is not None
    assert info.shape.context_bytes(1000) == 147_456_000
    await hub.aclose()


async def test_inspect_only_sharded():
    fake = FakeHub()
    fake.files = [("Q8_0/m-Q8_0-00001-of-00002.gguf", 9), ("Q8_0/m-Q8_0-00002-of-00002.gguf", 9)]
    hub = ModelHub(transport=fake.transport)
    info = await hub.inspect(parse_source("hf.co/unsloth/Qwen3-8B-GGUF"))
    assert info.sharded
    assert info.variants == ()
    await hub.aclose()


async def test_inspect_ollama_library_and_errors():
    fake = FakeHub()
    hub = ModelHub(transport=fake.transport)
    info = await hub.inspect(parse_source("qwen3:8b"))
    assert [(v.source, v.size) for v in info.variants] == [("qwen3:8b", 5200)]
    assert info.shape is not None
    for source, status in (("cloudy", 400), ("nope:1b", 404), ("hf.co/a/b", 404)):
        with pytest.raises(GatewayError) as error:
            await hub.inspect(parse_source(source))
        assert error.value.status_code == status
    fake.up = False
    with pytest.raises(GatewayError) as error:
        await hub.search("новое")
    assert error.value.status_code == 502
    await hub.aclose()
