from __future__ import annotations

import gzip
import json
import re
import tempfile
import unittest
from pathlib import Path


class BuildSiteTests(unittest.TestCase):
    def test_validate_state_accepts_valid_payload(self) -> None:
        from scripts.build_site import validate_state

        payload = {
            "theme": "nord",
            "action": "deploy",
            "updated_at": "2026-12-27T07:55:00Z",
            "previous": {"theme": "paper"},
        }
        validated = validate_state(payload)
        self.assertEqual(validated["theme"], "nord")
        self.assertEqual(validated["previous"]["theme"], "paper")
        self.assertNotIn("status", validated)

    def test_validate_state_rejects_unknown_theme_or_missing_previous(self) -> None:
        from scripts.build_site import validate_state

        base = {
            "theme": "nord",
            "action": "deploy",
            "updated_at": "2026-12-27T07:55:00Z",
            "previous": {"theme": "paper"},
        }

        with self.assertRaises(ValueError):
            validate_state(dict(base, theme="neon"))

        with self.assertRaises(ValueError):
            validate_state(dict(base, action="destroy"))

        with self.assertRaises(ValueError):
            validate_state({k: v for k, v in base.items() if k != "previous"})

        with self.assertRaises(ValueError):
            validate_state(dict(base, previous={"theme": "invalid"}))

    def test_validate_build_metadata_and_single_pass_html_escaping(self) -> None:
        from scripts.build_site import _render_template, validate_build_metadata

        for bad_kwargs in (
            {"sha": 'abc"onload=1', "run_id": "1", "run_number": "1", "repo": "Dusyachkin/site"},
            {"sha": "abcdef1234", "run_id": "12;rm", "run_number": "1", "repo": "Dusyachkin/site"},
            {"sha": "abcdef1234", "run_id": "1", "run_number": "-5", "repo": "Dusyachkin/site"},
            {"sha": "abcdef1234", "run_id": "1", "run_number": "1", "repo": "Dusyachkin/../evil"},
            {"sha": "abcdef1234", "run_id": "1", "run_number": "1", "repo": 'Dusyachkin/site"bad'},
        ):
            with self.assertRaises(ValueError):
                validate_build_metadata(**bad_kwargs)

        rendered = _render_template(
            '<html data-repo="{{REPO}}"><style>{{CSS}}</style></html>',
            {
                "CSS": 'body > main { content: "raw"; }',
                "REPO": '{{CSS}}"<script>',
            },
        )
        self.assertIn('body > main { content: "raw"; }', rendered)
        self.assertIn('data-repo="{{CSS}}&quot;&lt;script&gt;"', rendered)

    def test_build_site_renders_single_page_bundle_routes_and_build_info(self) -> None:
        from scripts.build_site import build_site

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            templates = root / "site" / "templates"
            templates.mkdir(parents=True)
            (root / "site" / "state.json").write_text(
                json.dumps(
                    {
                        "theme": "gruvbox",
                        "action": "deploy",
                        "updated_at": "2026-12-27T07:55:00Z",
                        "previous": {"theme": "nord"},
                    }
                ),
                encoding="utf-8",
            )
            (root / "site" / "_headers").write_text(
                "/build-info.json\n  Cache-Control: no-store\n",
                encoding="utf-8",
            )
            (templates / "style.css").write_text("body { color: #ece0c6; }\n", encoding="utf-8")
            (templates / "index.html").write_text(
                "<html lang='en' data-theme='{{THEME}}' data-prev-theme='{{PREV_THEME}}' "
                "data-sha='{{COMMIT_SHA}}' data-short-sha='{{SHORT_SHA}}' "
                "data-run='{{RUN_NUMBER}}' data-repo='{{REPO}}' data-gzip='{{GZIP_KB}}'>"
                "<head><style>{{CSS}}</style><script src='/app.js' defer></script></head>"
                "<body><span>{{SHORT_SHA}}</span><span>{{GZIP_KB}}</span></body></html>",
                encoding="utf-8",
            )
            (templates / "app.js").write_text("console.log('ready');\n", encoding="utf-8")
            (templates / "fractal.js").write_text("window.siteFractal = {};\n", encoding="utf-8")

            dist = root / "dist"
            info = build_site(
                root=root,
                dist=dist,
                sha="abcdef1234567890",
                run_id="999",
                run_number="12",
                repo="Dusyachkin/site",
            )

            self.assertEqual(
                {p.name for p in dist.iterdir()},
                {"index.html", "app.js", "fractal.js", "404.html", "_routes.json", "build-info.json", "_headers", "robots.txt"},
            )

            index_html = (dist / "index.html").read_text(encoding="utf-8")
            self.assertIn("data-theme='gruvbox'", index_html)
            self.assertIn("body { color: #ece0c6; }", index_html)
            self.assertIn("abcdef1", index_html)
            self.assertNotIn("{{GZIP_KB}}", index_html)

            not_found_html = (dist / "404.html").read_text(encoding="utf-8")
            self.assertIn('href="/"', not_found_html)
            self.assertIn('rel="icon" href="data:image/svg+xml,', not_found_html)
            self.assertIn("width:calc(100% - 32px)", not_found_html)

            routes = json.loads((dist / "_routes.json").read_text(encoding="utf-8"))
            self.assertEqual(routes["version"], 1)
            self.assertEqual(routes["include"], ["/", "/api/*"])
            for excluded in ("/build-info.json", "/app.js", "/fractal.js", "/robots.txt", "/404.html"):
                self.assertIn(excluded, routes["exclude"])

            expected_gzip = len(gzip.compress((dist / "index.html").read_bytes(), compresslevel=9)) + len(
                gzip.compress((dist / "app.js").read_bytes(), compresslevel=9)
            )
            build_info = json.loads((dist / "build-info.json").read_text(encoding="utf-8"))
            self.assertEqual(build_info["commit_sha"], "abcdef1234567890")
            self.assertEqual(build_info["short_sha"], "abcdef1")
            self.assertEqual(build_info["run_number"], "12")
            self.assertEqual(build_info["state"]["theme"], "gruvbox")
            self.assertEqual(build_info["homepage_gzip_bytes"], expected_gzip)
            self.assertIn(f"{expected_gzip / 1024:.1f}", index_html)
            self.assertEqual(info["commit_sha"], "abcdef1234567890")

    def test_real_site_build_contains_required_tech_csp_and_no_leaks(self) -> None:
        from scripts.build_site import build_site

        repo_root = Path(__file__).resolve().parent.parent
        cyrillic_re = re.compile(r"[\u0400-\u04FF]")

        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp) / "dist"
            info = build_site(
                root=repo_root,
                dist=dist,
                sha="1234567890abcdef",
                run_id="501",
                run_number="7",
                repo="Dusyachkin/site",
            )

            self.assertEqual(
                {p.name for p in dist.iterdir()},
                {"index.html", "app.js", "fractal.js", "404.html", "_routes.json", "build-info.json", "_headers", "robots.txt"},
            )

            index_html = (dist / "index.html").read_text(encoding="utf-8")
            app_js = (dist / "app.js").read_text(encoding="utf-8")
            fractal_js = (dist / "fractal.js").read_text(encoding="utf-8")
            not_found_html = (dist / "404.html").read_text(encoding="utf-8")
            headers = (dist / "_headers").read_text(encoding="utf-8")

            self.assertNotIn("{{", index_html, "Unexpanded template placeholder left in dist/index.html")
            self.assertNotIn("{{", not_found_html, "Unexpanded template placeholder left in dist/404.html")
            self.assertIn('rel="icon" href="data:image/svg+xml,', not_found_html)

            for token in (
                "Kubernetes",
                "Cilium",
                "ArgoCD",
                "FluxCD",
                "Terraform",
                "CloudNativePG",
                "gVisor",
                "cnpg-mint",
                "https://github.com/Dusyachkin/cnpg-mint",
                "data:image/svg+xml",
                "/app.js",
            ):
                self.assertIn(token, index_html)

            for external in ("fonts.googleapis.com", "fonts.gstatic.com"):
                self.assertNotIn(external, index_html)
                self.assertNotIn(external, app_js)
                self.assertNotIn(external, fractal_js)

            self.assertIn("/\n  Vary: User-Agent", headers)
            self.assertIn("/build-info.json", headers)
            self.assertIn("Cache-Control: no-store, no-cache, must-revalidate", headers)
            self.assertIn("Content-Security-Policy:", headers)
            self.assertIn("default-src 'none'", headers)
            self.assertIn("script-src 'self'", headers)
            self.assertNotIn("'unsafe-eval'", headers)
            self.assertIn("Strict-Transport-Security: max-age=31536000; includeSubDomains", headers)
            self.assertIn("Cross-Origin-Opener-Policy: same-origin", headers)
            self.assertIn("Cross-Origin-Resource-Policy: same-origin", headers)
            self.assertIn("Permissions-Policy: camera=(), microphone=(), geolocation=()", headers)
            self.assertIn("X-Content-Type-Options: nosniff", headers)
            self.assertIn("X-Frame-Options: DENY", headers)
            self.assertIn("Referrer-Policy: strict-origin-when-cross-origin", headers)

            for label, content in (("index.html", index_html), ("app.js", app_js), ("fractal.js", fractal_js), ("404.html", not_found_html)):
                self.assertIsNone(cyrillic_re.search(content), f"Cyrillic character leaked into {label}")

            for path in dist.rglob("*"):
                if path.is_file():
                    text = path.read_text(encoding="utf-8")
                    for word in ("NDA", ".pdf", "UTC+7", "Open to Relocation"):
                        self.assertNotIn(
                            word,
                            text,
                            f"Forbidden token {word!r} leaked into {path.relative_to(dist)}",
                        )

            self.assertGreater(info["homepage_gzip_bytes"], 1024)
            self.assertLess(info["homepage_gzip_bytes"], 30720)


if __name__ == "__main__":
    unittest.main()
