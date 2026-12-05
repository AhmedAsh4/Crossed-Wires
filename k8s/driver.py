"""Kubernetes (k3s/k3d/kind) nightly factory driver script.

Chains the 6 containerized stages across an isolated per-run Namespace:
  sentence-gen -> 10 x (tts -> degrade -> stt Indexed Jobs) -> solver Indexed Job -> select-publish

A small `io` pod mounts the shared work volume so the driver can seed the run's publish
dir (live queue + already-used sentences) before the stages run, and copy the results out
afterwards. `--dry-run` renders every manifest offline; it never includes the Secret.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import os
import subprocess
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml

K8S_DIR = Path(__file__).resolve().parent
FACTORY_CONFIG_DIR = K8S_DIR.parent / "factory" / "config"
BASE_SEED = 20261204
IO_POD = "io"
SECRET_NAME = "factory-secrets"
SENTENCE_GEN_CALLS = 1
MAX_SOLVER_TRIALS = 3
CHECK_LABEL = "crossed-wires/check"
# Days per run that may go to the best near-miss when no candidate passes every check
FALLBACK_MAX = 1


class StageFailed(RuntimeError):
    """A stage Job failed or timed out; `stage` names it for the alert."""

    def __init__(self, stage: str, message: str) -> None:
        super().__init__(message)
        self.stage = stage


def _load_manifest(filename: str) -> dict[str, Any]:
    data = yaml.safe_load((K8S_DIR / filename).read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise TypeError(f"Expected YAML mapping in {filename}")
    return data


def _load_multi_manifests(filename: str) -> list[dict[str, Any]]:
    docs = yaml.safe_load_all((K8S_DIR / filename).read_text(encoding="utf-8"))
    return [doc for doc in docs if isinstance(doc, dict)]


def date_seed(base_seed: int, date_utc: str) -> int:
    """Same as crossed_wires.determinism.date_seed (a test pins the two together)."""
    payload = "|".join([str(base_seed), "nightly", date_utc])
    return int.from_bytes(hashlib.sha256(payload.encode("utf-8")).digest()[:8], "big")


def solver_plan(mode: str, candidates: int, gemini_budget: int) -> tuple[str, int]:
    """Reconstructor mode and trials so a run never needs more LLM calls than its budget.

    The free tier allows about 20 calls a day, so with ~20 candidates the solver drops to
    one LLM trial each; when even that does not fit it scores raw transcripts only.
    """
    if mode == "hybrid":
        return "none", 1  # no Gemini: transcript-only scoring is deterministic, one trial
    if mode != "real":
        return "auto", MAX_SOLVER_TRIALS
    per_candidate = (gemini_budget - SENTENCE_GEN_CALLS) // max(1, candidates)
    if per_candidate < 1:
        return "none", 1
    return "auto", min(MAX_SOLVER_TRIALS, per_candidate)


def _rewrite_job_image(
    job: dict[str, Any],
    stage: str,
    image_prefix: str,
    image_tag: str,
    image_pull_policy: str | None = None,
) -> None:
    for container in job["spec"]["template"]["spec"]["containers"]:
        if container.get("name") == stage or stage in str(container.get("image", "")):
            container["image"] = f"{image_prefix}/{stage}:{image_tag}"
            if image_pull_policy:
                container["imagePullPolicy"] = image_pull_policy


def _append_args(job: dict[str, Any], extra: list[str]) -> None:
    job["spec"]["template"]["spec"]["containers"][0].setdefault("args", []).extend(extra)


def _io_pod(namespace: str, image: str, image_pull_policy: str | None) -> dict[str, Any]:
    container: dict[str, Any] = {
        "name": IO_POD,
        "image": image,
        "command": ["sleep", "infinity"],
        "resources": {
            "requests": {"cpu": "20m", "memory": "32Mi"},
            "limits": {"cpu": "100m", "memory": "128Mi"},
        },
        "volumeMounts": [{"name": "work", "mountPath": "/work"}],
    }
    if image_pull_policy:
        container["imagePullPolicy"] = image_pull_policy
    return {
        "apiVersion": "v1",
        "kind": "Pod",
        "metadata": {
            "name": IO_POD,
            "namespace": namespace,
            "labels": {"app.kubernetes.io/part-of": "crossed-wires"},
        },
        "spec": {
            "restartPolicy": "Never",
            "securityContext": {"runAsNonRoot": True, "runAsUser": 1000, "fsGroup": 1000},
            "containers": [container],
            "volumes": [
                {"name": "work", "persistentVolumeClaim": {"claimName": "factory-work-pvc"}}
            ],
        },
    }


def _factory_config(name: str) -> str:
    return (FACTORY_CONFIG_DIR / name).read_text(encoding="utf-8")


def render_nightly_manifests(
    run_id: str,
    candidates: int = 20,
    rounds: int = 10,
    parallelism: int = 4,
    mode: str = "real",
    seed: int = BASE_SEED,
    image_prefix: str = "ghcr.io/crossed-wires",
    image_tag: str = "latest",
    image_pull_policy: str | None = None,
    storage_class: str = "local-path",
    publish_date: str | None = None,
    publish_count: int = 1,
    yesterday_solve_rate: float | None = None,
    yesterday_plays: int = 0,
    gemini_budget: int = 19,
    gemini_rpm: int = 5,
    gemini_model: str = "",
    exclude_used: bool = False,
) -> list[dict[str, Any]]:
    """Render all Kubernetes objects for a complete nightly run in execution order."""
    namespace = f"crossed-wires-{run_id}"
    image_prefix = image_prefix.lower()  # GHCR rejects upper-case repository owners
    docs: list[dict[str, Any]] = []

    ns_doc = _load_manifest("namespace.yaml")
    ns_doc["metadata"]["name"] = namespace
    docs.append(ns_doc)

    for quota_doc in _load_multi_manifests("resource-quota.yaml"):
        quota_doc["metadata"]["namespace"] = namespace
        docs.append(quota_doc)

    reconstructor, trials = solver_plan(mode, candidates, gemini_budget)
    cfg_doc = _load_manifest("configmap.yaml")
    cfg_doc["metadata"]["namespace"] = namespace
    cfg_doc["data"].update(
        {
            "CW_CANDIDATES": str(candidates),
            "CW_ROUNDS": str(rounds),
            "CW_MODE": mode,
            "CW_SEED": str(seed),
            "CW_GEMINI_LEDGER": "/work/.gemini-ledger.json",
            "CW_GEMINI_DAILY_BUDGET": str(gemini_budget),
            "CW_GEMINI_RPM": str(gemini_rpm),
            "CW_GEMINI_MODEL": gemini_model,
            # The full configs every stage reads, straight from factory/config
            "garble-default.yaml": _factory_config("garble-default.yaml"),
            "acceptance-default.yaml": _factory_config("acceptance-default.yaml"),
        }
    )
    docs.append(cfg_doc)

    pvc_doc = _load_manifest("pvc.yaml")
    pvc_doc["metadata"]["namespace"] = namespace
    pvc_doc["spec"]["storageClassName"] = storage_class
    docs.append(pvc_doc)

    io_image = f"{image_prefix}/select-publish:{image_tag}"
    docs.append(_io_pod(namespace, io_image, image_pull_policy))

    sg_job = _load_manifest("job-sentence-gen.yaml")
    sg_job["metadata"]["namespace"] = namespace
    _rewrite_job_image(sg_job, "sentence-gen", image_prefix, image_tag, image_pull_policy)
    _append_args(sg_job, ["--acceptance-config", "/etc/crossed-wires/acceptance-default.yaml"])
    if exclude_used:
        _append_args(sg_job, ["--exclude-file", "/work/publish/used-sentences.txt"])
    docs.append(sg_job)

    round_templates = (
        ("tts", _load_manifest("job-tts.yaml")),
        ("degrade", _load_manifest("job-degrade.yaml")),
        ("stt", _load_manifest("job-stt.yaml")),
    )
    for round_num in range(1, rounds + 1):
        for stage, template in round_templates:
            job = copy.deepcopy(template)
            job["metadata"]["name"] = f"stage-{stage}-round-{round_num}"
            job["metadata"]["namespace"] = namespace
            job["metadata"]["labels"]["crossed-wires/round"] = str(round_num)
            job["spec"]["completions"] = candidates
            job["spec"]["parallelism"] = min(parallelism, max(1, candidates))
            for container in job["spec"]["template"]["spec"]["containers"]:
                for env_var in container.get("env", []):
                    if env_var.get("name") == "CW_ROUND":
                        env_var["value"] = str(round_num)
            _rewrite_job_image(job, stage, image_prefix, image_tag, image_pull_policy)
            docs.append(job)

    # Audio is free, so every candidate's chain runs above in parallel. Scoring spends Gemini
    # calls, so it goes one candidate at a time, each followed by a read-only check; the driver
    # stops scoring once enough candidates pass (see _execute)
    solver_template = _load_manifest("job-solver.yaml")
    check_template = _load_manifest("job-select-publish.yaml")
    for index in range(candidates):
        solver_job = copy.deepcopy(solver_template)
        solver_job["metadata"]["name"] = f"stage-solver-{index}"
        solver_job["metadata"]["namespace"] = namespace
        solver_job["spec"]["completions"] = 1
        solver_job["spec"]["parallelism"] = 1
        solver_args = solver_job["spec"]["template"]["spec"]["containers"][0]["args"]
        solver_args[solver_args.index("--trials") + 1] = str(trials)
        _append_args(solver_job, ["--reconstructor", reconstructor,
                                  "--candidate-index", str(index)])
        _rewrite_job_image(solver_job, "solver", image_prefix, image_tag, image_pull_policy)
        docs.append(solver_job)

        check_job = copy.deepcopy(check_template)
        check_job["metadata"]["name"] = f"stage-check-{index}"
        check_job["metadata"]["namespace"] = namespace
        check_job["metadata"]["labels"][CHECK_LABEL] = "true"
        _append_args(check_job, ["--mode", mode, "--acceptance-config",
                                 "/etc/crossed-wires/acceptance-default.yaml", "--check-only"])
        _rewrite_job_image(check_job, "select-publish", image_prefix, image_tag,
                           image_pull_policy)
        docs.append(check_job)

    pub_job = _load_manifest("job-select-publish.yaml")
    pub_job["metadata"]["namespace"] = namespace
    pub_args = [
        "--fallback-max",
        str(FALLBACK_MAX),
        "--mode",
        mode,
        "--acceptance-config",
        "/etc/crossed-wires/acceptance-default.yaml",
        "--count",
        str(publish_count),
    ]
    if publish_date:
        pub_args += ["--date", publish_date]
    if yesterday_solve_rate is not None:
        pub_args += [
            "--yesterday-solve-rate",
            str(yesterday_solve_rate),
            "--yesterday-plays",
            str(yesterday_plays),
        ]
    _append_args(pub_job, pub_args)
    _rewrite_job_image(pub_job, "select-publish", image_prefix, image_tag, image_pull_policy)
    docs.append(pub_job)

    return docs


def _kubectl(args: list[str], stdin: str | None = None, check: bool = True) -> str:
    result = subprocess.run(
        ["kubectl", *args], input=stdin, text=True, capture_output=True, check=False
    )
    if check and result.returncode != 0:
        # kubectl's stderr names objects, never secret values (those only travel on stdin)
        raise RuntimeError(f"kubectl {args[0]} failed: {result.stderr.strip()[:400]}")
    return result.stdout


def _kubectl_apply(doc: dict[str, Any]) -> None:
    _kubectl(["apply", "-f", "-"], stdin=yaml.safe_dump(doc, sort_keys=False))
    print(f"applied {doc['kind']}/{doc['metadata']['name']}", flush=True)


def _create_secret_from_env(namespace: str) -> bool:
    """Create the Gemini Secret from the environment; the key only travels on stdin."""
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not key:
        print("GEMINI_API_KEY not set: stages use their offline fallbacks", flush=True)
        return False
    secret = {
        "apiVersion": "v1",
        "kind": "Secret",
        "metadata": {"name": SECRET_NAME, "namespace": namespace},
        "type": "Opaque",
        "stringData": {"GEMINI_API_KEY": key},
    }
    # `create`, not `apply`: no last-applied annotation copies the key into metadata
    _kubectl(["create", "-f", "-"], stdin=json.dumps(secret))
    print(f"created Secret/{SECRET_NAME}", flush=True)
    return True


def _stage_label(job: dict[str, Any]) -> str:
    labels = job["metadata"].get("labels", {})
    stage = labels.get("crossed-wires/stage", job["metadata"]["name"])
    round_num = labels.get("crossed-wires/round")
    return f"{stage}-round-{round_num}" if round_num else str(stage)


def _job_condition(namespace: str, name: str) -> str | None:
    raw = _kubectl(["get", "job", name, "--namespace", namespace, "-o", "json"])
    for cond in json.loads(raw).get("status", {}).get("conditions", []) or []:
        if cond.get("status") == "True" and cond.get("type") in ("Complete", "Failed"):
            return str(cond["type"])
    return None


def _print_failed_logs(namespace: str, job_name: str) -> None:
    """Every pod of the Job, not just one: an Indexed Job's failure is often in another index."""
    selector = f"job-name={job_name}"
    columns = (
        "custom-columns=POD:.metadata.name,PHASE:.status.phase,"
        "REASON:.status.containerStatuses[0].state.terminated.reason,"
        "EXIT:.status.containerStatuses[0].state.terminated.exitCode"
    )
    pods = _kubectl(
        ["get", "pods", "--namespace", namespace, "-l", selector, "-o", columns], check=False
    )
    logs = _kubectl(
        ["logs", "--namespace", namespace, "-l", selector, "--prefix", "--all-containers",
         "--tail=120", "--max-log-requests=32"],
        check=False,
    )
    print(f"--- pods of {job_name} ---\n{pods}", flush=True)
    print(f"--- last log lines of {job_name} ---\n{logs[-12000:]}", flush=True)


def _print_setup_diagnostics(namespace: str) -> None:
    """Show why setup stalled (pending PVC, image pull, quota): object names, never values."""
    for args in (
        ["get", "pods,pvc", "--namespace", namespace, "-o", "wide"],
        ["get", "events", "--namespace", namespace, "--sort-by=.lastTimestamp"],
    ):
        out = _kubectl(args, check=False)
        print(f"--- kubectl {' '.join(args[:2])} ---\n{out[-4000:]}", flush=True)


def _wait_job(namespace: str, job: dict[str, Any], timeout_seconds: int, poll: float) -> None:
    """Wait for Complete, failing fast on Failed instead of sitting out the timeout."""
    name = job["metadata"]["name"]
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        state = _job_condition(namespace, name)
        if state == "Complete":
            print(f"completed {name}", flush=True)
            return
        if state == "Failed":
            _print_failed_logs(namespace, name)
            raise StageFailed(_stage_label(job), f"job {name} failed")
        time.sleep(poll)
    _print_failed_logs(namespace, name)
    raise StageFailed(_stage_label(job), f"job {name} timed out after {timeout_seconds}s")


def _write_status(path: str | None, payload: dict[str, Any]) -> None:
    if path:
        Path(path).write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def _export(namespace: str, export_dir: str, subpath: str) -> None:
    sub = subpath.strip("/") or "."
    src = "/work" if sub == "." else f"/work/{sub}"
    dest = Path(export_dir) / ("work" if sub == "." else sub)
    dest.parent.mkdir(parents=True, exist_ok=True)
    _kubectl(["cp", f"{namespace}/{IO_POD}:{src}", str(dest)])


def _wait_default_service_account(namespace: str, timeout_seconds: float = 60.0) -> None:
    """A new Namespace gets its `default` ServiceAccount a moment later; Pods wait for it."""
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        args = ["get", "serviceaccount", "default", "--namespace", namespace, "-o", "name"]
        if _kubectl(args, check=False).strip():
            return
        time.sleep(1.0)
    raise RuntimeError(f"serviceaccount/default not created in {namespace}")


def _check_passing(namespace: str) -> int:
    """How many scored candidates pass so far, from the last read-only check's result file."""
    raw = _kubectl(["exec", "--namespace", namespace, IO_POD, "--", "cat",
                    "/work/select-result.json"])
    result = json.loads(raw)
    print(f"scored {result.get('scored')}, passing {result.get('passing')}", flush=True)
    return int(result.get("passing", 0))


def _execute(args: argparse.Namespace, docs: list[dict[str, Any]], namespace: str) -> str:
    """Apply everything in order; returns the stage reached (for failure reports)."""
    for doc in docs:
        if doc["kind"] == "Job":
            break
        _kubectl_apply(doc)
        if doc["kind"] == "Namespace":
            _wait_default_service_account(namespace)
    if args.mode == "real":
        _create_secret_from_env(namespace)
    _kubectl(
        ["wait", "--namespace", namespace, f"pod/{IO_POD}", "--for=condition=Ready",
         "--timeout=300s"]
    )
    if args.seed_dir:
        _kubectl(["cp", args.seed_dir, f"{namespace}/{IO_POD}:/work/publish"])
    enough = False
    for doc in docs:
        if doc["kind"] != "Job":
            continue
        name = doc["metadata"]["name"]
        is_check = doc["metadata"].get("labels", {}).get(CHECK_LABEL) == "true"
        if enough and (is_check or name.startswith("stage-solver-")):
            continue  # enough candidates already pass: spend no more Gemini calls
        _kubectl_apply(doc)
        _wait_job(namespace, doc, args.job_timeout, args.poll_seconds)
        if is_check:
            enough = _check_passing(namespace) >= max(1, args.publish_count)
    if args.export_dir:
        _export(namespace, args.export_dir, args.export_subpath)
    return "done"


def run_driver(args: argparse.Namespace) -> int:
    """Render and either emit (--dry-run) or execute the Kubernetes factory pipeline."""
    seed = args.seed if args.seed is not None else date_seed(args.base_seed, args.date)
    docs = render_nightly_manifests(
        run_id=args.run_id,
        candidates=args.candidates,
        rounds=args.rounds,
        parallelism=args.parallelism,
        mode=args.mode,
        seed=seed,
        image_prefix=args.image_prefix,
        image_tag=args.image_tag,
        image_pull_policy=args.image_pull_policy,
        storage_class=args.storage_class,
        publish_date=args.date,
        publish_count=args.publish_count,
        yesterday_solve_rate=args.yesterday_solve_rate,
        yesterday_plays=args.yesterday_plays,
        gemini_budget=args.gemini_budget,
        gemini_rpm=args.gemini_rpm,
        gemini_model=args.gemini_model,
        exclude_used=bool(args.seed_dir),
    )

    if args.dry_run:
        rendered = yaml.safe_dump_all(docs, sort_keys=False)
        if args.out_yaml:
            Path(args.out_yaml).write_text(rendered, encoding="utf-8")
        else:
            print(rendered)
        return 0

    namespace = f"crossed-wires-{args.run_id}"
    print(json.dumps({"namespace": namespace, "date": args.date, "seed": seed}), flush=True)
    try:
        _execute(args, docs, namespace)
        _write_status(args.status_file, {"ok": True, "seed": seed, "date": args.date})
        return 0
    except (StageFailed, RuntimeError) as exc:
        failed = exc.stage if isinstance(exc, StageFailed) else "setup"
        if failed == "setup":
            _print_setup_diagnostics(namespace)
        print(f"::error::factory stage {failed} failed: {exc}", file=sys.stderr, flush=True)
        _write_status(args.status_file, {"ok": False, "failedStage": failed, "message": str(exc)})
        return 1
    finally:
        if args.cleanup:
            _kubectl(
                ["delete", "namespace", namespace, "--ignore-not-found", "--wait=false"],
                check=False,
            )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="k8s-driver")
    parser.add_argument("--run-id", default="nightly")
    parser.add_argument("--candidates", type=int, default=20)
    parser.add_argument("--rounds", type=int, default=10)
    parser.add_argument("--parallelism", type=int, default=4)
    parser.add_argument("--mode", choices=["mock", "hybrid", "real"], default="real")
    parser.add_argument(
        "--date",
        default=datetime.now(UTC).date().isoformat(),
        help="first UTC date this run may publish; also the date the seed derives from",
    )
    parser.add_argument("--base-seed", type=int, default=BASE_SEED)
    parser.add_argument("--seed", type=int, default=None, help="override the per-date seed")
    parser.add_argument("--publish-count", type=int, default=1)
    parser.add_argument("--yesterday-solve-rate", type=float, default=None)
    parser.add_argument("--yesterday-plays", type=int, default=0)
    parser.add_argument("--gemini-budget", type=int, default=19)
    parser.add_argument("--gemini-rpm", type=int, default=5)
    parser.add_argument("--gemini-model", default="")
    parser.add_argument("--image-prefix", default="ghcr.io/crossed-wires")
    parser.add_argument("--image-tag", default="latest")
    parser.add_argument("--image-pull-policy", default=None)
    parser.add_argument("--storage-class", default="local-path", help="kind uses 'standard'")
    parser.add_argument("--seed-dir", default=None, help="queue.json + used-sentences.txt")
    parser.add_argument("--export-dir", default=None)
    parser.add_argument("--export-subpath", default="publish", help="'.' exports all of /work")
    parser.add_argument("--status-file", default=None)
    parser.add_argument("--job-timeout", type=int, default=900)
    parser.add_argument("--poll-seconds", type=float, default=3.0)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--out-yaml", default=None)
    parser.add_argument("--cleanup", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return run_driver(args)


if __name__ == "__main__":
    raise SystemExit(main())
