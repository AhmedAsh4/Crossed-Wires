"""Structural checks: the Argo DAG and the driver's Jobs describe the same nightly run."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
K8S = REPO_ROOT / "k8s"
ARGO = K8S / "argo"
sys.path.insert(0, str(K8S))
import driver  # noqa: E402

STAGES = ("sentence-gen", "tts", "degrade", "stt", "solver", "select-publish")


def _load(path: Path) -> dict[str, Any]:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def _templates() -> dict[str, dict[str, Any]]:
    spec = _load(ARGO / "workflow-template.yaml")["spec"]
    return {t["name"]: t for t in spec["templates"]}


def _job_container(stage: str) -> dict[str, Any]:
    job = _load(K8S / f"job-{stage}.yaml")
    return job["spec"]["template"]["spec"]["containers"][0]


def _quantities(resources: dict[str, Any]) -> dict[str, dict[str, str]]:
    return {kind: {k: str(v) for k, v in vals.items()} for kind, vals in resources.items()}


def test_template_is_a_bounded_acyclic_dag() -> None:
    doc = _load(ARGO / "workflow-template.yaml")
    assert doc["apiVersion"] == "argoproj.io/v1alpha1" and doc["kind"] == "WorkflowTemplate"
    spec = doc["spec"]
    assert spec["parallelism"] == 4
    assert spec["activeDeadlineSeconds"] < 55 * 60
    assert spec["volumeClaimTemplates"][0]["metadata"]["name"] == "work"

    templates = _templates()
    tasks = {t["name"]: t for t in templates[spec["entrypoint"]]["dag"]["tasks"]}
    for task in tasks.values():
        assert task["template"] in templates
        assert task.get("depends", "plan") in tasks

    # Topological walk: every task reachable from `plan`, no cycles
    order: list[str] = []
    remaining = dict(tasks)
    while remaining:
        ready = [n for n, t in remaining.items() if t.get("depends") in (None, *order)]
        assert ready, f"cycle among {sorted(remaining)}"
        for name in ready:
            order.append(name)
            del remaining[name]
    assert order == ["plan", "sentence-gen", "chains", "solver", "select-publish"]

    # The seed comes from the per-date plan step, not a constant
    seed_arg = tasks["sentence-gen"]["arguments"]["parameters"][0]["value"]
    assert seed_arg == "{{tasks.plan.outputs.result}}"
    assert "date-seed" in templates["plan"]["container"]["args"]

    # Fan-out: one chain and one solver per candidate; each chain runs rounds 1..10 in order
    assert tasks["chains"]["withSequence"]["count"] == "{{workflow.parameters.candidates}}"
    assert tasks["solver"]["withSequence"]["count"] == "{{workflow.parameters.candidates}}"
    chain = templates["candidate-chain"]
    assert chain["parallelism"] == 1
    assert chain["steps"][0][0]["withSequence"] == {"start": "1", "end": "10"}
    round_steps = [group[0]["template"] for group in templates["round"]["steps"]]
    assert round_steps == ["tts", "degrade", "stt"]


def test_stage_containers_match_the_job_manifests() -> None:
    templates = _templates()
    for stage in STAGES:
        argo = templates[stage]["container"]
        job = _job_container(stage)
        assert _quantities(argo["resources"]) == _quantities(job["resources"]), stage
        assert argo["image"].endswith(f"/{stage}:{{{{workflow.parameters.image-tag}}}}")
        argo_mounts = {m["mountPath"] for m in argo["volumeMounts"]}
        assert argo_mounts == {m["mountPath"] for m in job["volumeMounts"]}, stage
        uses_secret = any("secretRef" in e for e in argo.get("envFrom", []))
        assert uses_secret == any("secretRef" in e for e in job.get("envFrom", [])), stage
        assert "/etc/crossed-wires/garble-default.yaml" in argo["args"], stage


def test_cron_runs_real_mode_nightly_without_overlap() -> None:
    doc = _load(ARGO / "workflow-nightly.yaml")
    assert doc["kind"] == "CronWorkflow"
    spec = doc["spec"]
    assert spec["concurrencyPolicy"] == "Forbid" and spec["timezone"] == "UTC"
    assert spec["workflowSpec"]["workflowTemplateRef"]["name"] == "crossed-wires-nightly"
    params = {p["name"]: p["value"] for p in spec["workflowSpec"]["arguments"]["parameters"]}
    assert params["mode"] == "real"
    # Free-tier budget: the configured LLM trials fit the 19-call Gemini budget
    assert driver.solver_plan("real", int(params["candidates"]), 19) == ("auto", 1)
    assert params["trials"] == "1"


def test_driver_dry_run_shape() -> None:
    docs = driver.render_nightly_manifests(
        "t1",
        candidates=18,
        mode="real",
        image_prefix="ghcr.io/Owner/crossed-wires",
        storage_class="standard",
        publish_date="2026-12-05",
        publish_count=2,
    )
    assert "Secret" not in [d["kind"] for d in docs]
    cfg = next(d for d in docs if d["kind"] == "ConfigMap")["data"]
    for name in ("garble-default.yaml", "acceptance-default.yaml"):
        assert cfg[name] == (REPO_ROOT / "factory" / "config" / name).read_text(encoding="utf-8")
    pvc = next(d for d in docs if d["kind"] == "PersistentVolumeClaim")
    assert pvc["spec"]["storageClassName"] == "standard"
    jobs = [d for d in docs if d["kind"] == "Job"]
    # sentence-gen, 10 rounds x 3 stages, then a solver + read-only check per candidate, publish
    assert len(jobs) == 1 + 3 * 10 + 2 * 18 + 1
    assert jobs[-1]["metadata"]["name"] == "stage-select-publish"
    final_args = jobs[-1]["spec"]["template"]["spec"]["containers"][0]["args"]
    assert "--check-only" not in final_args and "--fallback-max" in final_args
    checks = [j for j in jobs if j["metadata"]["name"].startswith("stage-check-")]
    check_args = [j["spec"]["template"]["spec"]["containers"][0]["args"] for j in checks]
    assert len(checks) == 18 and all("--check-only" in a for a in check_args)
    for job in jobs:
        image = job["spec"]["template"]["spec"]["containers"][0]["image"]
        assert image == image.lower()
        assert job["spec"].get("parallelism", 1) <= 4
    solver = next(j for j in jobs if "solver" in j["metadata"]["name"])
    solver_args = solver["spec"]["template"]["spec"]["containers"][0]["args"]
    assert solver_args[solver_args.index("--trials") + 1] == "1"
    assert driver.solver_plan("real", 20, 19) == ("none", 1)
    assert driver.solver_plan("mock", 20, 19)[0] == "auto"
