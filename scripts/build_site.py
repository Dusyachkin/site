#!/usr/bin/env python3
"""Zero-dependency static site builder and state validator."""

from __future__ import annotations

import argparse
import gzip
import html
import json
import os
import re
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ALLOWED_THEMES: tuple[str, ...] = ("paper", "nord", "gruvbox", "terminal")
ALLOWED_ACTIONS: tuple[str, ...] = ("deploy", "rollback")

ROUTES_CONFIG: dict[str, Any] = {
    "version": 1,
    "include": ["/", "/api/*"],
    "exclude": ["/build-info.json", "/app.js", "/fractal.js", "/robots.txt", "/404.html"],
}

FAVICON_DATA_URI = (
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E"
    "%3Crect width='16' height='16' fill='%23161716'/%3E"
    "%3Crect x='3' y='3' width='4' height='4' fill='%23fabd2f'/%3E"
    "%3Crect x='9' y='3' width='4' height='4' fill='%23504945'/%3E"
    "%3Crect x='3' y='9' width='10' height='4' fill='%23ebdbb2'/%3E%3C/svg%3E"
)

PLACEHOLDER_RE = re.compile(r"\{\{([A-Z_]+)\}\}")
SHA_RE = re.compile(r"^[A-Za-z0-9]{4,64}$")
DIGITS_RE = re.compile(r"^[0-9]{1,20}$")
REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


def validate_state(data: Any) -> dict[str, Any]:
    if not isinstance(data, dict):
        raise ValueError("state.json must be a JSON object")

    theme = data.get("theme")
    action = data.get("action", "deploy")
    updated_at = data.get("updated_at")
    previous = data.get("previous")

    if theme not in ALLOWED_THEMES:
        raise ValueError(f"Invalid theme: {theme!r}. Allowed: {ALLOWED_THEMES}")
    if action not in ALLOWED_ACTIONS:
        raise ValueError(f"Invalid action: {action!r}. Allowed: {ALLOWED_ACTIONS}")
    if not isinstance(updated_at, str) or not updated_at.strip():
        raise ValueError("updated_at must be a non-empty ISO timestamp string")
    if not isinstance(previous, dict):
        raise ValueError("previous must be an object with theme")

    prev_theme = previous.get("theme")
    if prev_theme not in ALLOWED_THEMES:
        raise ValueError(f"Invalid previous.theme: {prev_theme!r}")

    return {
        "theme": theme,
        "action": action,
        "updated_at": updated_at.strip(),
        "previous": {
            "theme": prev_theme,
        },
    }


def validate_build_metadata(sha: str, run_id: str, run_number: str, repo: str) -> tuple[str, str, str, str]:
    clean_sha = str(sha).strip()
    clean_run_id = str(run_id).strip()
    clean_run_number = str(run_number).strip()
    clean_repo = str(repo).strip()

    if not SHA_RE.fullmatch(clean_sha):
        raise ValueError(f"Invalid commit sha: {sha!r}")
    if not DIGITS_RE.fullmatch(clean_run_id):
        raise ValueError(f"Invalid run_id: {run_id!r}")
    if not DIGITS_RE.fullmatch(clean_run_number):
        raise ValueError(f"Invalid run_number: {run_number!r}")
    if not REPO_RE.fullmatch(clean_repo) or any(part in {".", ".."} for part in clean_repo.split("/")):
        raise ValueError(f"Invalid repo slug: {repo!r}")

    return clean_sha, clean_run_id, clean_run_number, clean_repo


def _render_template(
    template: str,
    replacements: dict[str, str],
    raw_keys: frozenset[str] = frozenset({"CSS"}),
) -> str:
    def _replace(match: re.Match[str]) -> str:
        key = match.group(1)
        if key not in replacements:
            return match.group(0)
        value = str(replacements[key])
        return value if key in raw_keys else html.escape(value, quote=True)

    return PLACEHOLDER_RE.sub(_replace, template)


def build_site(
    root: Path,
    dist: Path,
    sha: str = "localdev",
    run_id: str = "0",
    run_number: str = "0",
    repo: str = "Dusyachkin/site",
) -> dict[str, Any]:
    clean_sha, clean_run_id, clean_run_number, clean_repo = validate_build_metadata(
        sha=sha,
        run_id=run_id,
        run_number=run_number,
        repo=repo,
    )

    state_path = root / "site" / "state.json"
    raw_state = json.loads(state_path.read_text(encoding="utf-8"))
    state = validate_state(raw_state)

    templates_dir = root / "site" / "templates"
    css = (templates_dir / "style.css").read_text(encoding="utf-8").strip()
    index_tpl = (templates_dir / "index.html").read_text(encoding="utf-8")
    app_js_src = templates_dir / "app.js"
    app_js_bytes = app_js_src.read_bytes()
    app_js_gzip_bytes = len(gzip.compress(app_js_bytes, compresslevel=9))

    if dist.exists():
        shutil.rmtree(dist)
    dist.mkdir(parents=True, exist_ok=True)

    short_sha = clean_sha[:7]
    deployed_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    base_replacements = {
        "CSS": css,
        "THEME": state["theme"],
        "PREV_THEME": state["previous"]["theme"],
        "ACTION": state["action"],
        "COMMIT_SHA": clean_sha,
        "SHORT_SHA": short_sha,
        "RUN_ID": clean_run_id,
        "RUN_NUMBER": clean_run_number,
        "REPO": clean_repo,
        "DEPLOYED_AT": deployed_at,
    }

    # Compute combined gzip size of index.html and app.js.
    draft_index = _render_template(index_tpl, {**base_replacements, "GZIP_KB": "0.0"})
    gzip_bytes = len(gzip.compress(draft_index.encode("utf-8"), compresslevel=9)) + app_js_gzip_bytes
    gzip_kb = f"{gzip_bytes / 1024:.1f}"

    index_html = _render_template(index_tpl, {**base_replacements, "GZIP_KB": gzip_kb})
    gzip_bytes = len(gzip.compress(index_html.encode("utf-8"), compresslevel=9)) + app_js_gzip_bytes
    gzip_kb = f"{gzip_bytes / 1024:.1f}"
    index_html = _render_template(index_tpl, {**base_replacements, "GZIP_KB": gzip_kb})
    gzip_bytes = len(gzip.compress(index_html.encode("utf-8"), compresslevel=9)) + app_js_gzip_bytes

    escaped_theme = html.escape(state["theme"], quote=True)
    (dist / "index.html").write_text(index_html, encoding="utf-8")
    shutil.copy2(app_js_src, dist / "app.js")
    shutil.copy2(templates_dir / "fractal.js", dist / "fractal.js")
    (dist / "404.html").write_text(
        f'<!DOCTYPE html><html lang="en" data-theme="{escaped_theme}"><head>'
        f'<meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>'
        f'<title>404 // ivan.evtushenko</title><link rel="icon" href="{FAVICON_DATA_URI}"/>'
        f"<style>{css}</style></head>"
        f'<body><main style="width:calc(100% - 32px);max-width:640px;margin:12vh auto;padding:28px 24px;'
        f'border:1px solid var(--border,#2e2e2b);background:var(--surface,#1f201f)">'
        f'<p class="mono" style="margin:0 0 8px;color:var(--accent,#fabd2f);'
        f'font-size:12px;letter-spacing:0.06em">HTTP 404 // ROUTE NOT FOUND</p>'
        f'<h1 style="margin:0 0 10px;font-size:24px;line-height:1.25">Page not found</h1>'
        f'<p style="margin:0 0 20px;color:var(--muted,#9c9282)">Nothing lives at this edge path.</p>'
        f'<p class="mono" style="margin:0;font-size:12.5px">'
        f'<a href="/" style="display:inline-block;padding:8px 14px;'
        f'border:1px solid var(--border-strong,#48453f);color:var(--text,#ece0c6)">Return to /</a>'
        f"</p></main></body></html>\n",
        encoding="utf-8",
    )

    headers_src = root / "site" / "_headers"
    if headers_src.exists():
        shutil.copy2(headers_src, dist / "_headers")

    (dist / "_routes.json").write_text(
        json.dumps(ROUTES_CONFIG, indent=2) + "\n",
        encoding="utf-8",
    )
    (dist / "robots.txt").write_text("User-agent: *\nAllow: /\n", encoding="utf-8")

    build_info: dict[str, Any] = {
        "commit_sha": clean_sha,
        "short_sha": short_sha,
        "run_id": clean_run_id,
        "run_number": clean_run_number,
        "repo": clean_repo,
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
            f"prev={validated['previous']['theme']})"
        )
        return 0

    info = build_site(
        root=root,
        dist=root / "dist",
        sha=os.environ.get("GITHUB_SHA") or "localdev",
        run_id=os.environ.get("GITHUB_RUN_ID") or "0",
        run_number=os.environ.get("GITHUB_RUN_NUMBER") or "0",
        repo=os.environ.get("GITHUB_REPOSITORY") or "Dusyachkin/site",
    )
    print(
        f"Built dist/ (theme={info['state']['theme']}, sha={info['short_sha']}, "
        f"bundle={info['homepage_gzip_bytes']} bytes gzipped)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
