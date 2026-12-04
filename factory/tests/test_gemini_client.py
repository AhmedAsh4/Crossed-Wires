"""Gemini client: header-only key, no leaks, shared budget, throttling, clean degradation."""

from __future__ import annotations

import io
import json
import logging
import re
import traceback
import urllib.error
from email.message import Message
from pathlib import Path
from typing import Any

import pytest

from crossed_wires.gemini import (
    GeminiCallFailed,
    GeminiClient,
    GeminiSettings,
    GeminiUnavailable,
)
from crossed_wires.pipeline.sentence_gen import FallbackSentenceGenerator, GeminiLLMClient
from crossed_wires.solver.reconstructor import (
    FallbackReconstructor,
    GeminiReconstructor,
    TranscriptOnlyReconstructor,
)
from crossed_wires.solver.transcribers import DualTranscript

FAKE_KEY = "AIzaFAKE-test-key-0123456789"
SRC_DIR = Path(__file__).resolve().parents[1] / "src" / "crossed_wires"


class FakeClock:
    def __init__(self) -> None:
        self.now = 1_000.0
        self.slept: list[float] = []

    def time(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds


class FakeResponse(io.BytesIO):
    def __enter__(self) -> FakeResponse:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()


def _reply(value: Any) -> FakeResponse:
    body = {"candidates": [{"content": {"parts": [{"text": json.dumps(value)}]}}]}
    return FakeResponse(json.dumps(body).encode("utf-8"))


def _http_error(
    code: int, body: dict[str, Any] | None = None, retry_after: str | None = None
) -> urllib.error.HTTPError:
    headers = Message()
    if retry_after:
        headers["Retry-After"] = retry_after
    return urllib.error.HTTPError(
        url=f"https://generativelanguage.googleapis.com/v1beta/x?key={FAKE_KEY}",
        code=code,
        msg="error",
        hdrs=headers,
        fp=io.BytesIO(json.dumps(body or {"echo": FAKE_KEY}).encode("utf-8")),
    )


def _client(opener, budget: int = 10, retries: int = 2, ledger: Path | None = None):
    clock = FakeClock()
    settings = GeminiSettings(
        requests_per_minute=5, daily_budget=budget, max_retries=retries, ledger_path=ledger
    )
    client = GeminiClient(
        api_key=FAKE_KEY, settings=settings, opener=opener, clock=clock.time, sleep=clock.sleep
    )
    return client, clock


def _assert_no_leak(exc: BaseException, caplog: pytest.LogCaptureFixture) -> None:
    rendered = "".join(traceback.format_exception(exc)) + str(exc) + caplog.text
    assert FAKE_KEY not in rendered
    assert "generativelanguage.googleapis.com" not in rendered
    assert exc.__cause__ is None
    assert exc.__context__ is None or exc.__suppress_context__


def test_key_travels_only_in_the_header() -> None:
    seen: list[Any] = []

    def opener(request, timeout):
        seen.append(request)
        return _reply([{"sentence": "x", "category": "y"}])

    client, _ = _client(opener)
    assert client.generate_json("prompt", 0.5, 7) == [{"sentence": "x", "category": "y"}]
    request = seen[0]
    assert FAKE_KEY not in request.full_url
    assert "key=" not in request.full_url
    assert request.get_header("X-goog-api-key") == FAKE_KEY
    assert FAKE_KEY not in repr(client)


@pytest.mark.parametrize("code", [500, 503])
def test_server_errors_retry_then_fail_without_leaking(code, caplog) -> None:
    caplog.set_level(logging.DEBUG)
    calls = []

    def opener(request, timeout):
        calls.append(1)
        raise _http_error(code)

    client, clock = _client(opener, retries=2)
    with pytest.raises(GeminiCallFailed) as info:
        client.generate_json("secret prompt body", 0.5, 1)
    assert len(calls) == 3
    assert clock.slept  # backed off between attempts
    _assert_no_leak(info.value, caplog)
    assert "secret prompt body" not in str(info.value)


def test_network_error_does_not_leak(caplog) -> None:
    def opener(request, timeout):
        raise urllib.error.URLError(f"cannot reach {request.full_url} key={FAKE_KEY}")

    client, _ = _client(opener, retries=1)
    with pytest.raises(GeminiCallFailed) as info:
        client.generate_json("p", 0.5, 1)
    _assert_no_leak(info.value, caplog)


def test_rejected_key_degrades_without_leaking(caplog) -> None:
    def opener(request, timeout):
        raise _http_error(403)

    client, _ = _client(opener)
    with pytest.raises(GeminiUnavailable) as info:
        client.generate_json("p", 0.5, 1)
    assert "HTTP 403" in str(info.value)
    _assert_no_leak(info.value, caplog)


def test_daily_quota_marks_ledger_exhausted(caplog) -> None:
    calls = []

    def opener(request, timeout):
        calls.append(1)
        raise _http_error(429, {"error": {"details": [{"quotaId": "GenerateRequestsPerDay"}]}})

    client, _ = _client(opener)
    with pytest.raises(GeminiUnavailable) as info:
        client.generate_json("p", 0.5, 1)
    _assert_no_leak(info.value, caplog)
    with pytest.raises(GeminiUnavailable):
        client.generate_json("p", 0.5, 1)
    assert len(calls) == 1  # no second request once exhausted


def test_per_minute_429_waits_and_retries() -> None:
    replies: list[Any] = [_http_error(429, retry_after="15"), _reply({"ok": True})]

    def opener(request, timeout):
        item = replies.pop(0)
        if isinstance(item, Exception):
            raise item
        return item

    client, clock = _client(opener)
    assert client.generate_json("p", 0.5, 1) == {"ok": True}
    assert 15.0 in clock.slept


def test_budget_and_spacing() -> None:
    client, clock = _client(lambda request, timeout: _reply({"n": 1}), budget=2)
    client.generate_json("a", 0.5, 1)
    client.generate_json("b", 0.5, 1)
    assert any(s >= 12.0 for s in clock.slept)  # 5 RPM -> 12.5 s between calls
    with pytest.raises(GeminiUnavailable, match="budget"):
        client.generate_json("c", 0.5, 1)


def test_file_ledger_is_shared_between_processes(tmp_path) -> None:
    ledger = tmp_path / "ledger.json"
    first, _ = _client(lambda r, timeout: _reply({}), budget=1, ledger=ledger)
    second, _ = _client(lambda r, timeout: _reply({}), budget=1, ledger=ledger)
    first.generate_json("a", 0.5, 1)
    with pytest.raises(GeminiUnavailable):
        second.generate_json("b", 0.5, 1)
    assert json.loads(ledger.read_text())["calls"] == 1


def test_missing_key_never_calls_out(monkeypatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    calls = []
    client = GeminiClient(settings=GeminiSettings(), opener=lambda r, timeout: calls.append(1))
    with pytest.raises(GeminiUnavailable, match="not set"):
        client.generate_json("p", 0.5, 1)
    assert calls == []


def test_settings_from_env() -> None:
    env = {
        "CW_GEMINI_MODEL": "gemini-x",
        "CW_GEMINI_RPM": "2",
        "CW_GEMINI_DAILY_BUDGET": "7",
        "CW_GEMINI_LEDGER": "/work/l.json",
    }
    settings = GeminiSettings.from_env(env)
    assert settings.model == "gemini-x" and settings.daily_budget == 7
    assert settings.min_interval_seconds == pytest.approx(30.5)
    assert settings.ledger_path == Path("/work/l.json")


def test_sentence_generation_falls_back_to_offline_bank(monkeypatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    gen = FallbackSentenceGenerator(GeminiLLMClient(GeminiClient(settings=GeminiSettings())))
    pairs = gen.generate_sentences(4, seed=1)
    assert len(pairs) == 4
    assert gen.source == "offline"
    assert "not set" in gen.fallback_reason


def _transcripts() -> dict[int, DualTranscript]:
    rounds = (10, 9, 8, 7, 6, 5)
    return {r: DualTranscript(round_num=r, whisper_small=f"w{r}", vosk=f"v{r}") for r in rounds}


def test_reconstructor_degrades_to_transcripts_never_the_answer(monkeypatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    recon = FallbackReconstructor(GeminiReconstructor(GeminiClient(settings=GeminiSettings())))
    whisper, vosk = recon.reconstruct_all(
        6, "Animals", _transcripts(), seed=1, trial_index=0, original_sentence="the answer"
    )
    assert whisper[10] == "w10" and vosk[5] == "v5"
    assert recon.mode == "transcript"
    assert recon.mode == "transcript"  # reading the mode must not change it
    only = TranscriptOnlyReconstructor().reconstruct_all(6, "x", _transcripts(), 1, 0, "answer")
    assert only[0][7] == "w7"


def test_no_source_puts_the_key_in_a_url_or_message() -> None:
    """Static guard: nothing builds `?key=` URLs or formats the key into output."""
    key_readers = set()
    for path in SRC_DIR.rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        assert "?key=" not in text, path
        assert not re.search(r"(print|raise|log\w*)\(.*api_key", text), path
        if "GEMINI_API_KEY" in text.replace('"GEMINI_API_KEY is not set"', ""):
            key_readers.add(path.name)
    assert key_readers == {"gemini.py"}
