#!/usr/bin/env python3
"""Zero-dependency static site builder and state validator."""

from __future__ import annotations

import argparse
import gzip
import json
import os
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ALLOWED_THEMES: tuple[str, ...] = ("paper", "nord", "gruvbox", "terminal")
ALLOWED_STATUSES: tuple[str, ...] = ("stack", "talos", "gitops", "tools")
ALLOWED_ACTIONS: tuple[str, ...] = ("deploy", "rollback")

STATUS_LABELS: dict[str, str] = {
    "stack": "Kubernetes / GitOps / Terraform",
    "talos": "On-prem K8s on Talos + Cilium",
    "gitops": "Declarative infra, zero manual apply",
    "tools": "Infra tooling in Rust & Python",
}


def validate_state(data: Any) -> dict[str, Any]:
    if not isinstance(data, dict):
        raise ValueError("state.json must be a JSON object")

    theme = data.get("theme")
    status = data.get("status")
    action = data.get("action", "deploy")
    updated_at = data.get("updated_at")
    previous = data.get("previous")

    if theme not in ALLOWED_THEMES:
        raise ValueError(f"Invalid theme: {theme!r}. Allowed: {ALLOWED_THEMES}")
    if status not in ALLOWED_STATUSES:
        raise ValueError(f"Invalid status: {status!r}. Allowed: {ALLOWED_STATUSES}")
    if action not in ALLOWED_ACTIONS:
        raise ValueError(f"Invalid action: {action!r}. Allowed: {ALLOWED_ACTIONS}")
    if not isinstance(updated_at, str) or not updated_at.strip():
        raise ValueError("updated_at must be a non-empty ISO timestamp string")
    if not isinstance(previous, dict):
        raise ValueError("previous must be an object with theme and status")

    prev_theme = previous.get("theme")
    prev_status = previous.get("status")
    if prev_theme not in ALLOWED_THEMES:
        raise ValueError(f"Invalid previous.theme: {prev_theme!r}")
    if prev_status not in ALLOWED_STATUSES:
        raise ValueError(f"Invalid previous.status: {prev_status!r}")

    return {
        "theme": theme,
        "status": status,
        "action": action,
        "updated_at": updated_at.strip(),
        "previous": {
            "theme": prev_theme,
            "status": prev_status,
        },
    }


def _render_template(template: str, replacements: dict[str, str]) -> str:
    rendered = template
    for key, value in replacements.items():
        rendered = rendered.replace(f"{{{{{key}}}}}", value)
    return rendered


def build_site(
    root: Path,
    dist: Path,
    sha: str = "localdev",
    run_id: str = "0",
    run_number: str = "0",
    repo: str = "Dusyachkin/site",
) -> dict[str, Any]:
    state_path = root / "site" / "state.json"
    raw_state = json.loads(state_path.read_text(encoding="utf-8"))
    state = validate_state(raw_state)

    templates_dir = root / "site" / "templates"
    css = (templates_dir / "style.css").read_text(encoding="utf-8").strip()
    index_tpl = (templates_dir / "index.html").read_text(encoding="utf-8")
    deploy_tpl = (templates_dir / "deploy.html").read_text(encoding="utf-8")
    deploy_js_src = templates_dir / "deploy.js"

    if dist.exists():
        shutil.rmtree(dist)
    (dist / "deploy").mkdir(parents=True, exist_ok=True)

    short_sha = sha[:7] if sha else "local"
    deployed_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    base_replacements = {
        "CSS": css,
        "THEME": state["theme"],
        "STATUS_KEY": state["status"],
        "STATUS_TEXT": STATUS_LABELS[state["status"]],
        "PREV_THEME": state["previous"]["theme"],
        "PREV_STATUS": state["previous"]["status"],
        "ACTION": state["action"],
        "COMMIT_SHA": sha,
        "SHORT_SHA": short_sha,
        "RUN_ID": str(run_id),
        "RUN_NUMBER": str(run_number),
        "REPO": repo,
        "DEPLOYED_AT": deployed_at,
    }

    # First pass to measure actual gzipped homepage weight cleanly.
    draft_index = _render_template(index_tpl, {**base_replacements, "GZIP_KB": "0.0"})
    gzip_bytes = len(gzip.compress(draft_index.encode("utf-8"), compresslevel=9))
    gzip_kb = f"{gzip_bytes / 1024:.1f}"

    final_replacements = {**base_replacements, "GZIP_KB": gzip_kb}
    index_html = _render_template(index_tpl, final_replacements)
    gzip_bytes = len(gzip.compress(index_html.encode("utf-8"), compresslevel=9))
    gzip_kb = f"{gzip_bytes / 1024:.1f}"
    index_html = _render_template(index_tpl, {**base_replacements, "GZIP_KB": gzip_kb})
    deploy_html = _render_template(deploy_tpl, {**base_replacements, "GZIP_KB": gzip_kb})

    (dist / "index.html").write_text(index_html, encoding="utf-8")
    (dist / "deploy" / "index.html").write_text(deploy_html, encoding="utf-8")
    (dist / "404.html").write_text(
        f'<!DOCTYPE html><html lang="en" data-theme="{state["theme"]}"><head>'
        f'<meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>'
        f"<title>404 | ivan.evtushenko</title><style>{css}</style></head>"
        f'<body><main class="wrap"><section><p class="status-line mono">HTTP 404</p>'
        f'<h1>Page not found</h1><p class="bio">Nothing lives at this path.</p>'
        f'<div class="links mono"><a href="/">Home</a>'
        f'<a href="/deploy/">Deploy</a></div></section></main></body></html>\n',
        encoding="utf-8",
    )
    shutil.copy2(deploy_js_src, dist / "deploy.js")

    headers_src = root / "site" / "_headers"
    if headers_src.exists():
        shutil.copy2(headers_src, dist / "_headers")

    (dist / "robots.txt").write_text("User-agent: *\nAllow: /\n", encoding="utf-8")

    build_info: dict[str, Any] = {
        "commit_sha": sha,
        "short_sha": short_sha,
        "run_id": str(run_id),
        "run_number": str(run_number),
        "repo": repo,
        "deployed_at": deployed_at,
        "homepage_gzip_bytes": gzip_bytes,
        "state": state,
    }
    (dist / "build-info.json").write_text(
        json.dumps(build_info, indent=2) + "\n",
        encoding="utf-8",
    )
    return build_info


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate state and build static site.")
    parser.add_argument(
        "--validate-only",
        action="store_true",
        help="Validate site/state.json and exit without writing dist/.",
    )
    args = parser.parse_args(argv)

    root = Path(__file__).resolve().parent.parent
    state_path = root / "site" / "state.json"

    try:
        raw_state = json.loads(state_path.read_text(encoding="utf-8"))
        validated = validate_state(raw_state)
    except Exception as exc:
        print(f"ERROR: invalid {state_path}: {exc}", file=sys.stderr)
        return 1

    if args.validate_only:
        print(
            f"OK: state.json valid (theme={validated['theme']}, "
            f"status={validated['status']}, prev={validated['previous']['theme']})"
        )
        return 0

    info = build_site(
        root=root,
        dist=root / "dist",
        sha=os.environ.get("GITHUB_SHA", "localdev"),
        run_id=os.environ.get("GITHUB_RUN_ID", "0"),
        run_number=os.environ.get("GITHUB_RUN_NUMBER", "0"),
        repo=os.environ.get("GITHUB_REPOSITORY", "Dusyachkin/site"),
    )
    print(
        f"Built dist/ (theme={info['state']['theme']}, sha={info['short_sha']}, "
        f"index.html={info['homepage_gzip_bytes']} bytes gzipped)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
