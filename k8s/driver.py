"""Kubernetes (k3s/kind) nightly factory driver script.

Chains the 6 containerized stages across an isolated per-run Namespace:
  sentence-gen -> 10 x (tts -> degrade -> stt Indexed Jobs) -> solver Indexed Job -> select-publish

Supports `--dry-run` to render and validate all multi-document YAML manifests offline.
"""

from __future__ import annotations

import argparse
import subprocess
from pathlib import Path
from typing import Any

import yaml

K8S_DIR = Path(__file__).resolve().parent


def _load_manifest(filename: str) -> dict[str, Any]:
    data = yaml.safe_load((K8S_DIR / filename).read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise TypeError(f"Expected YAML mapping in {filename}")
    return data


def _load_multi_manifests(filename: str) -> list[dict[str, Any]]:
    docs = [
        doc
        for doc in yaml.safe_load_all((K8S_DIR / filename).read_text(encoding="utf-8"))
        if isinstance(doc, dict)
    ]
    return docs


def _rewrite_job_image(
    job: dict[str, Any],
    stage: str,
    image_prefix: str,
    image_tag: str,
    image_pull_policy: str | None = None,
) -> None:
    containers = job["spec"]["template"]["spec"]["containers"]
    for container in containers:
        if container.get("name") == stage or stage in str(container.get("image", "")):
            container["image"] = f"{image_prefix}/{stage}:{image_tag}"
            if image_pull_policy:
                container["imagePullPolicy"] = image_pull_policy


def render_nightly_manifests(
    run_id: str,
    candidates: int = 20,
    rounds: int = 10,
    parallelism: int = 4,
    mode: str = "real",
    seed: int = 20261204,
    image_prefix: str = "ghcr.io/crossed-wires",
    image_tag: str = "latest",
    image_pull_policy: str | None = None,
) -> list[dict[str, Any]]:
    """Render all Kubernetes objects for a complete nightly run in execution order."""
    namespace = f"crossed-wires-{run_id}"
    docs: list[dict[str, Any]] = []

    ns_doc = _load_manifest("namespace.yaml")
    ns_doc["metadata"]["name"] = namespace
    docs.append(ns_doc)

    for quota_doc in _load_multi_manifests("resource-quota.yaml"):
        quota_doc["metadata"]["namespace"] = namespace
        docs.append(quota_doc)

    cfg_doc = _load_manifest("configmap.yaml")
    cfg_doc["metadata"]["namespace"] = namespace
    cfg_doc["data"]["CW_CANDIDATES"] = str(candidates)
    cfg_doc["data"]["CW_ROUNDS"] = str(rounds)
    cfg_doc["data"]["CW_MODE"] = mode
    cfg_doc["data"]["CW_SEED"] = str(seed)
    docs.append(cfg_doc)

    pvc_doc = _load_manifest("pvc.yaml")
    pvc_doc["metadata"]["namespace"] = namespace
    docs.append(pvc_doc)

    # Stage 1: sentence-gen
    sg_job = _load_manifest("job-sentence-gen.yaml")
    sg_job["metadata"]["namespace"] = namespace
    _rewrite_job_image(sg_job, "sentence-gen", image_prefix, image_tag, image_pull_policy)
    docs.append(sg_job)

    # Stages 2-4: 10 rounds of tts -> degrade -> stt Indexed Jobs
    for round_num in range(1, rounds + 1):
        for stage, template_file in (
            ("tts", "job-tts.yaml"),
            ("degrade", "job-degrade.yaml"),
            ("stt", "job-stt.yaml"),
        ):
            job = _load_manifest(template_file)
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

    # Stage 5: solver Indexed Job
    solver_job = _load_manifest("job-solver.yaml")
    solver_job["metadata"]["namespace"] = namespace
    solver_job["spec"]["completions"] = candidates
    solver_job["spec"]["parallelism"] = min(parallelism, max(1, candidates))
    _rewrite_job_image(solver_job, "solver", image_prefix, image_tag, image_pull_policy)
    docs.append(solver_job)

    # Stage 6: select-publish Job
    pub_job = _load_manifest("job-select-publish.yaml")
    pub_job["metadata"]["namespace"] = namespace
    _rewrite_job_image(pub_job, "select-publish", image_prefix, image_tag, image_pull_policy)
    docs.append(pub_job)

    return docs


def _kubectl_apply(doc: dict[str, Any]) -> None:
    payload = yaml.safe_dump(doc, sort_keys=False)
    subprocess.run(
        ["kubectl", "apply", "-f", "-"],
        input=payload,
        text=True,
        check=True,
    )


def _kubectl_wait_job(namespace: str, job_name: str, timeout_seconds: int = 900) -> None:
    subprocess.run(
        [
            "kubectl",
            "wait",
            "--namespace",
            namespace,
            f"job/{job_name}",
            "--for=condition=complete",
            f"--timeout={timeout_seconds}s",
        ],
        check=True,
    )


def run_driver(args: argparse.Namespace) -> int:
    """Render and either emit (--dry-run) or execute the Kubernetes factory pipeline."""
    docs = render_nightly_manifests(
        run_id=args.run_id,
        candidates=args.candidates,
        rounds=args.rounds,
        parallelism=args.parallelism,
        mode=args.mode,
        seed=args.seed,
        image_prefix=args.image_prefix,
        image_tag=args.image_tag,
        image_pull_policy=args.image_pull_policy,
    )

    if args.dry_run:
        rendered = yaml.safe_dump_all(docs, sort_keys=False)
        if args.out_yaml:
            Path(args.out_yaml).write_text(rendered, encoding="utf-8")
        else:
            print(rendered)
        return 0

    namespace = f"crossed-wires-{args.run_id}"
    try:
        for doc in docs:
            _kubectl_apply(doc)
            if doc.get("kind") == "Job":
                _kubectl_wait_job(
                    namespace=namespace,
                    job_name=doc["metadata"]["name"],
                    timeout_seconds=args.job_timeout,
                )
    finally:
        if args.cleanup:
            subprocess.run(
                ["kubectl", "delete", "namespace", namespace, "--ignore-not-found"],
                check=False,
            )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="k8s-driver")
    parser.add_argument("--run-id", default="nightly")
    parser.add_argument("--candidates", type=int, default=20)
    parser.add_argument("--rounds", type=int, default=10)
    parser.add_argument("--parallelism", type=int, default=4)
    parser.add_argument("--mode", choices=["mock", "hybrid", "real"], default="real")
    parser.add_argument("--seed", type=int, default=20261204)
    parser.add_argument("--image-prefix", default="ghcr.io/crossed-wires")
    parser.add_argument("--image-tag", default="latest")
    parser.add_argument("--image-pull-policy", default=None)
    parser.add_argument("--job-timeout", type=int, default=900)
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
