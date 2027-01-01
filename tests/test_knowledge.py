"""База знаний: страницы, версии и предложения (этап 18)."""

import pytest

from ai_gateway.errors import GatewayError
from ai_gateway.knowledge import Sections, clean_changes, clean_title, merge, render
from ai_gateway.secrets_check import find_secrets

BASE: Sections = {"problem": "Docker не видит вход", "solution": "1. Задать DOCKER_CONFIG"}


# --- поля страницы --------------------------------------------------------------------------


def test_render_keeps_order_and_skips_empty():
    changes = clean_changes({"solution": " Шаг\n", "problem": "Беда", "symptoms": ""})
    page = merge("Docker из SSH", {}, changes)
    assert list(page) == ["problem", "solution"]
    assert render("Docker из SSH", page) == (
        "# Docker из SSH\n\n## Проблема\n\nБеда\n\n## Решение\n\nШаг\n"
    )


def test_merge_replaces_and_clears():
    assert merge("t", BASE | {"cause": "x"}, {"cause": "", "solution": "2"}) == {
        "problem": "Docker не видит вход",
        "solution": "2",
    }


@pytest.mark.parametrize("field", ["problem", "solution"])
def test_required_cannot_be_cleared(field):
    with pytest.raises(GatewayError) as caught:
        merge("t", BASE, clean_changes({field: "  "}))
    assert (caught.value.status_code, caught.value.param) == (400, field)


@pytest.mark.parametrize("bad", ["a\x00b", "a\ud800b"])
def test_text_postgres_cannot_store(bad):
    for call in (lambda: clean_title(bad), lambda: clean_changes({"cause": bad})):
        with pytest.raises(GatewayError) as caught:
            call()
        assert caught.value.status_code == 400


def test_limits():
    assert clean_title(" я ") == "я"
    clean_changes({"solution": "я" * 8000})
    with pytest.raises(GatewayError) as caught:
        clean_changes({"solution": "я" * 8001})
    assert caught.value.param == "solution"
    assert "яя" not in caught.value.message
    for title in ("", "  ", "я" * 201):
        with pytest.raises(GatewayError):
            clean_title(title)
    big: Sections = {
        "problem": "я" * 2000,
        "symptoms": "я" * 3000,
        "cause": "я" * 2000,
        "solution": "я" * 5000,
    }
    merge("t", {}, big)
    # само дополнение в пределах, вместе со страницей — нет
    with pytest.raises(GatewayError):
        merge("t", big, {"failed_attempts": "я" * 3000})


# --- похожее на секреты ---------------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "-----BEGIN OPENSSH PRIVATE KEY-----",
        "sk-ant-api03-" + "a1B2" * 8,
        "ghp_" + "a1B2" * 9,
        "AKIAABCDEFGHIJKLMNOP",
        "Authorization: Bearer " + "a1B2" * 6,
        "password=Qwerty123!",
        'POSTGRES_PASSWORD: "Qwerty123"',
        "postgres://user:Qwerty123@host/db",
    ],
)
def test_secrets_are_noticed(text):
    assert find_secrets({"problem": "текст", "solution": f"до {text} после"}) == ["solution"]


@pytest.mark.parametrize(
    "text",
    [
        "password=$POSTGRES_PASSWORD",
        "password=<ваш пароль>",
        "Bearer ${AIGW_API_KEY}",
        "{env:AIGW_API_KEY}",
        "postgres://user:$PASS@host/db",
        "http://localhost:8000/health",
        "Поменяйте пароль: он хранится в secrets",
        "password=***",
        "risk-assessment-of-the-long-hyphenated-name",
    ],
)
def test_ordinary_text_is_not_a_secret(text):
    assert find_secrets({"solution": text}) == []
