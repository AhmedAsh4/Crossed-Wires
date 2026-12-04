"""Shared Gemini REST client: header auth, shared call budget, throttling and leak-safe errors.

Security contract (tested in tests/test_gemini_client.py):
- the API key travels only in the ``x-goog-api-key`` header, never in the URL;
- no exception message, log line or job output ever contains the key, the request URL,
  the request body or the response body: errors carry only an HTTP status or an
  exception class name, and are raised ``from None`` so tracebacks drop the urllib chain.

Free-tier reality (checked Dec 2026): Google sets limits per project and shows them in
AI Studio; recent free projects show about 5 requests/minute and 20 requests/day for
Flash models. Every limit here is therefore configurable through the environment, and a
spent budget or exhausted quota raises :class:`GeminiUnavailable` so callers degrade to
their offline paths instead of retrying into a bill.
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
DEFAULT_MODEL = "gemini-2.5-flash"
# A server-requested wait longer than this means the minute window is not the problem
MAX_HONOURED_RETRY_SECONDS = 90.0
_LOCK_STALE_SECONDS = 120.0
_ERROR_BODY_LIMIT = 65_536
_EMPTY_STATE: dict[str, Any] = {"calls": 0, "lastCallAt": 0.0, "exhausted": False}


class GeminiUnavailable(RuntimeError):
    """No key, budget spent, quota exhausted or request rejected: fall back offline."""


class GeminiCallFailed(RuntimeError):
    """A call kept failing (network, 5xx, malformed reply) after its retries."""


@dataclass(frozen=True)
class GeminiSettings:
    """Per-run Gemini limits, all overridable from the environment."""

    model: str = DEFAULT_MODEL
    requests_per_minute: int = 5
    daily_budget: int = 19
    max_retries: int = 3
    timeout_seconds: float = 30.0
    ledger_path: Path | None = None

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> GeminiSettings:
        source = os.environ if env is None else env
        ledger = source.get("CW_GEMINI_LEDGER", "").strip()
        return cls(
            model=source.get("CW_GEMINI_MODEL", "").strip() or DEFAULT_MODEL,
            requests_per_minute=max(1, int(source.get("CW_GEMINI_RPM", "") or 5)),
            daily_budget=max(0, int(source.get("CW_GEMINI_DAILY_BUDGET", "") or 19)),
            max_retries=max(0, int(source.get("CW_GEMINI_MAX_RETRIES", "") or 3)),
            ledger_path=Path(ledger) if ledger else None,
        )

    @property
    def min_interval_seconds(self) -> float:
        # Half-second margin so clock skew between pods never brushes the per-minute ceiling
        return 60.0 / self.requests_per_minute + 0.5


class CallLedger:
    """Call budget and spacing shared by every process that points at the same file.

    The nightly solver runs as parallel pods on one node and one local-path volume, so a
    lock file on that volume is enough to share one budget and one request spacing.
    Without a path the ledger lives in memory (single process, tests, local runs).
    """

    def __init__(
        self,
        path: Path | None,
        clock: Callable[[], float] = time.time,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.path = path
        self._clock = clock
        self._sleep = sleep
        self._memory: dict[str, Any] = dict(_EMPTY_STATE)

    def _read(self) -> dict[str, Any]:
        if self.path is None:
            return dict(self._memory)
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            return dict(_EMPTY_STATE)
        return data if isinstance(data, dict) else dict(_EMPTY_STATE)

    def _write(self, state: dict[str, Any]) -> None:
        if self.path is None:
            self._memory = dict(state)
            return
        tmp = self.path.with_name(self.path.name + ".tmp")
        tmp.write_text(json.dumps(state), encoding="utf-8")
        os.replace(tmp, self.path)

    def _acquire_lock(self, lock: Path) -> int:
        while True:
            try:
                return os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            except FileExistsError:
                try:
                    if self._clock() - lock.stat().st_mtime > _LOCK_STALE_SECONDS:
                        lock.unlink(missing_ok=True)
                        continue
                except FileNotFoundError:
                    continue
                self._sleep(0.05)

    def _locked(self, update: Callable[[dict[str, Any]], Any]) -> Any:
        if self.path is None:
            state = self._read()
            result = update(state)
            self._write(state)
            return result
        self.path.parent.mkdir(parents=True, exist_ok=True)
        lock = self.path.with_name(self.path.name + ".lock")
        fd = self._acquire_lock(lock)
        try:
            state = self._read()
            result = update(state)
            self._write(state)
            return result
        finally:
            os.close(fd)
            lock.unlink(missing_ok=True)

    def reserve(self, budget: int, min_interval: float) -> None:
        """Claim one call slot, waiting for spacing; raise once the budget is spent."""

        def claim(state: dict[str, Any]) -> float | None:
            if state.get("exhausted") or int(state.get("calls", 0)) >= budget:
                return None
            wait = float(state.get("lastCallAt", 0.0)) + min_interval - self._clock()
            if wait > 0:
                return wait
            state["calls"] = int(state.get("calls", 0)) + 1
            state["lastCallAt"] = self._clock()
            return 0.0

        while True:
            wait = self._locked(claim)
            if wait is None:
                raise GeminiUnavailable("Gemini call budget for this run is spent")
            if wait <= 0:
                return
            self._sleep(wait)

    def mark_exhausted(self) -> None:
        def flag(state: dict[str, Any]) -> None:
            state["exhausted"] = True

        self._locked(flag)

    def calls_made(self) -> int:
        return int(self._read().get("calls", 0))


def _is_daily_quota(body: bytes) -> bool:
    """True when a 429 reply names a per-day quota (retrying the same day is pointless)."""
    text = body.decode("utf-8", errors="ignore")
    return "PerDay" in text or "per day" in text.lower()


def _retry_after_seconds(headers: Any, body: bytes) -> float | None:
    raw = headers.get("Retry-After") if headers is not None else None
    if raw:
        try:
            return float(raw)
        except ValueError:
            return None
    try:
        error = json.loads(body.decode("utf-8", errors="ignore")).get("error", {})
        details = error.get("details", [])
    except (ValueError, AttributeError):
        return None
    for item in details if isinstance(details, list) else []:
        delay = item.get("retryDelay") if isinstance(item, dict) else None
        if isinstance(delay, str) and delay.endswith("s"):
            try:
                return float(delay[:-1])
            except ValueError:
                return None
    return None


@dataclass(frozen=True)
class _Reply:
    value: Any


class GeminiClient:
    """generateContent client returning the JSON value the model replied with."""

    def __init__(
        self,
        api_key: str | None = None,
        settings: GeminiSettings | None = None,
        opener: Callable[..., Any] = urllib.request.urlopen,
        clock: Callable[[], float] = time.time,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        key = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", "")
        self._api_key = key.strip()
        self.settings = settings or GeminiSettings.from_env()
        self._opener = opener
        self._sleep = sleep
        self.ledger = CallLedger(self.settings.ledger_path, clock=clock, sleep=sleep)

    def __repr__(self) -> str:  # never echo the key, even in debug output
        state = "set" if self._api_key else "unset"
        return f"GeminiClient(model={self.settings.model!r}, key={state})"

    @property
    def configured(self) -> bool:
        return bool(self._api_key)

    def generate_json(self, prompt: str, temperature: float, seed: int) -> Any:
        """Send one prompt and return the parsed JSON reply."""
        if not self._api_key:
            raise GeminiUnavailable("GEMINI_API_KEY is not set")
        body = json.dumps(
            {
                "contents": [{"parts": [{"text": prompt}]}],
                "generationConfig": {
                    "temperature": temperature,
                    "seed": int(seed % (2**31 - 1)),
                    "responseMimeType": "application/json",
                },
            }
        ).encode("utf-8")
        url = GEMINI_ENDPOINT.format(model=self.settings.model)
        headers = {"Content-Type": "application/json", "x-goog-api-key": self._api_key}

        attempt = 0
        while True:
            self.ledger.reserve(self.settings.daily_budget, self.settings.min_interval_seconds)
            outcome = self._send_once(url, body, headers, attempt)
            if isinstance(outcome, _Reply):
                return outcome.value
            attempt += 1
            if attempt > self.settings.max_retries:
                raise GeminiCallFailed(
                    f"Gemini request still failing after {self.settings.max_retries} retries"
                )
            self._sleep(outcome)

    def _send_once(
        self, url: str, body: bytes, headers: dict[str, str], attempt: int
    ) -> _Reply | float:
        """One HTTP round trip: the parsed reply, or the seconds to wait before a retry."""
        backoff = float(2 ** (attempt + 1))
        request = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with self._opener(request, timeout=self.settings.timeout_seconds) as resp:
                raw = resp.read()
        except urllib.error.HTTPError as exc:
            return self._handle_http_error(int(exc.code), exc, backoff)
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            if attempt >= self.settings.max_retries:
                raise GeminiCallFailed(f"Gemini request failed ({type(exc).__name__})") from None
            return backoff

        try:
            data = json.loads(raw.decode("utf-8"))
            text = data["candidates"][0]["content"]["parts"][0]["text"]
            return _Reply(json.loads(text))
        except (ValueError, KeyError, IndexError, TypeError):
            raise GeminiCallFailed("Gemini returned an unparseable reply") from None

    def _handle_http_error(
        self, code: int, exc: urllib.error.HTTPError, backoff: float
    ) -> float:
        try:
            err_body = exc.read(_ERROR_BODY_LIMIT) or b""
        except Exception:  # noqa: BLE001 - a broken error body must neither leak nor raise
            err_body = b""
        if code == 429:
            delay = _retry_after_seconds(exc.headers, err_body)
            if _is_daily_quota(err_body) or (delay or 0.0) > MAX_HONOURED_RETRY_SECONDS:
                self.ledger.mark_exhausted()
                raise GeminiUnavailable("Gemini quota exhausted (HTTP 429)") from None
            return max(delay or backoff, backoff)
        if code in (408, 500, 502, 503, 504):
            return backoff
        raise GeminiUnavailable(f"Gemini request rejected (HTTP {code})") from None
