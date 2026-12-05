import json
from pathlib import Path

import pytest

from crossed_wires import cli


class _PerfectBaseSTT:
    """`base` hears the input exactly; `tiny` slips one word."""

    def __init__(self) -> None:
        self.models: list[str] = []

    def transcribe(self, audio_path, model_name, seed, round_num=1, source_text=None):
        self.models.append(model_name)
        return source_text if model_name == "base" else "my hat stole the sandwich"


def _run_stt(tmp_path: Path, monkeypatch, round_num: int) -> tuple[_PerfectBaseSTT, dict]:
    stt = _PerfectBaseSTT()
    monkeypatch.setattr(cli, "_make_engines", lambda mode: (None, None, None, stt, None, None))
    monkeypatch.setattr(cli, "select_stt_model", lambda *a, **k: "base")
    cdir = tmp_path / "cand-00"
    cdir.mkdir()
    (tmp_path / "candidates.json").write_text(
        json.dumps([{"candidate_id": "cand-00", "seed": 7}]), encoding="utf-8"
    )
    (cdir / f"round-{round_num - 1:02d}.txt").write_text("My cat stole the sandwich.")
    argv = ["stt", "--work-dir", str(tmp_path), "--mode", "mock", "--round", str(round_num),
            "--candidate-index", "0"]
    assert cli.main(argv) == 0
    meta = json.loads((cdir / f"round-{round_num:02d}-stt.json").read_text(encoding="utf-8"))
    return stt, meta


@pytest.mark.parametrize(("round_num", "models"), [(6, ["base", "tiny"]), (3, ["base"])])
def test_unchanged_heard_round_gets_a_second_listen(tmp_path, monkeypatch, round_num, models):
    stt, meta = _run_stt(tmp_path, monkeypatch, round_num)
    assert stt.models == models  # only rounds a player hears (5-9) are retried
    assert meta["stt_model"] == models[-1]
