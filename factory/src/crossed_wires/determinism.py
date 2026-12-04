"""Deterministic seed derivation and configuration hashing helpers."""

from __future__ import annotations

import hashlib
import json
import random
from typing import Any


def derive_seed(base_seed: int, *parts: str | int) -> int:
    """Derive a deterministic 64-bit integer seed using SHA-256."""
    payload = "|".join([str(base_seed), *(str(part) for part in parts)])
    digest = hashlib.sha256(payload.encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big", signed=False)


def date_seed(base_seed: int, date_utc: str) -> int:
    """Per-day nightly seed: reproducible for one UTC date, never repeated across dates."""
    return derive_seed(base_seed, "nightly", date_utc)


def make_rng(base_seed: int, *parts: str | int) -> random.Random:
    """Return an isolated PRNG seeded deterministically from base_seed and parts."""
    return random.Random(derive_seed(base_seed, *parts))


def config_hash(obj: Any) -> str:
    """Return a short deterministic SHA-256 hex digest of a JSON-serializable object."""
    canonical = json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]
