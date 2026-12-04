"""Configuration and word-list loaders for Crossed Wires factory."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import yaml

from crossed_wires.safety.filters import load_word_list


def _resolve_default_config_dir() -> Path:
    env_dir = os.environ.get("CW_CONFIG_DIR")
    if env_dir:
        candidate = Path(env_dir)
        if candidate.is_dir():
            return candidate
    repo_cfg = Path(__file__).resolve().parents[2] / "config"
    if repo_cfg.is_dir():
        return repo_cfg
    return Path("/app/factory/config")


DEFAULT_CONFIG_DIR = _resolve_default_config_dir()


def load_yaml_config(path: Path) -> dict[str, Any]:
    """Load a YAML configuration mapping from disk."""
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise TypeError(f"Expected YAML mapping in {path}")
    return data


def load_garble_config(path: Path | None = None) -> dict[str, Any]:
    """Load garbling chain configuration (defaults to factory/config/garble-default.yaml)."""
    target = path or (DEFAULT_CONFIG_DIR / "garble-default.yaml")
    return load_yaml_config(target)


def load_acceptance_config(path: Path | None = None) -> dict[str, Any]:
    """Load acceptance & calibration config (defaults to factory/config/acceptance-default.yaml)."""
    target = path or (DEFAULT_CONFIG_DIR / "acceptance-default.yaml")
    return load_yaml_config(target)


def load_common_words(path: Path | None = None) -> frozenset[str]:
    """Load the normalized common English word list."""
    target = path or (DEFAULT_CONFIG_DIR / "common-words.txt")
    return load_word_list(target)


def load_blocklist(path: Path | None = None) -> frozenset[str]:
    """Load the normalized whole-word offensive blocklist."""
    target = path or (DEFAULT_CONFIG_DIR / "blocklist.txt")
    return load_word_list(target)
