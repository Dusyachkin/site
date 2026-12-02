from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path


class BuildSiteTests(unittest.TestCase):
    def test_validate_state_accepts_valid_payload(self) -> None:
        from scripts.build_site import validate_state

        payload = {
            "theme": "nord",
            "status": "stack",
            "action": "deploy",
            "updated_at": "2026-11-30T11:30:00Z",
            "previous": {"theme": "paper", "status": "stack"},
        }
        validated = validate_state(payload)
        self.assertEqual(validated["theme"], "nord")
        self.assertEqual(validated["status"], "stack")
        self.assertEqual(validated["previous"]["theme"], "paper")

    def test_validate_state_rejects_unknown_theme_and_status(self) -> None:
        from scripts.build_site import validate_state

        base = {
            "theme": "nord",
            "status": "stack",
            "action": "deploy",
            "updated_at": "2026-11-30T11:30:00Z",
            "previous": {"theme": "paper", "status": "stack"},
        }

        bad_theme = dict(base, theme="neon")
        with self.assertRaises(ValueError):
            validate_state(bad_theme)

        bad_status = dict(base, status="hacked")
        with self.assertRaises(ValueError):
            validate_state(bad_status)

        missing_prev = {k: v for k, v in base.items() if k != "previous"}
        with self.assertRaises(ValueError):
            validate_state(missing_prev)

        bad_prev = dict(base, previous={"theme": "invalid", "status": "stack"})
        with self.assertRaises(ValueError):
            validate_state(bad_prev)

    def test_build_site_renders_pages_and_build_info(self) -> None:
        from scripts.build_site import build_site

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            templates = root / "site" / "templates"
            templates.mkdir(parents=True)
            (root / "site" / "state.json").write_text(
                json.dumps(
                    {
                        "theme": "gruvbox",
                        "status": "talos",
                        "action": "deploy",
                        "updated_at": "2026-11-30T11:30:00Z",
                        "previous": {"theme": "nord", "status": "stack"},
                    }
                ),
                encoding="utf-8",
            )
            (root / "site" / "_headers").write_text(
                "/build-info.json\n  Cache-Control: no-store\n",
                encoding="utf-8",
            )
            (templates / "style.css").write_text("body { color: red; }\n", encoding="utf-8")
            (templates / "index.html").write_text(
                "<html data-theme='{{THEME}}'><style>{{CSS}}</style>"
                "<p>{{STATUS_TEXT}}</p><span>{{SHORT_SHA}}</span><span>{{GZIP_KB}}</span></html>",
                encoding="utf-8",
            )
            (templates / "deploy.html").write_text(
                "<html data-theme='{{THEME}}'><style>{{CSS}}</style>"
                "<span>{{PREV_THEME}}</span><span>{{RUN_NUMBER}}</span></html>",
                encoding="utf-8",
            )
            (templates / "deploy.js").write_text("console.log('ok');\n", encoding="utf-8")

            dist = root / "dist"
            info = build_site(
                root=root,
                dist=dist,
                sha="abcdef1234567890",
                run_id="999",
                run_number="12",
                repo="Dusyachkin/site",
            )

            self.assertTrue((dist / "index.html").exists())
            self.assertTrue((dist / "deploy" / "index.html").exists())
            self.assertTrue((dist / "404.html").exists())
            self.assertTrue((dist / "deploy.js").exists())
            self.assertTrue((dist / "build-info.json").exists())
            self.assertTrue((dist / "_headers").exists())
            self.assertTrue((dist / "robots.txt").exists())

            index_html = (dist / "index.html").read_text(encoding="utf-8")
            self.assertIn("data-theme='gruvbox'", index_html)
            self.assertIn("body { color: red; }", index_html)
            self.assertIn("abcdef1", index_html)
            self.assertNotIn("{{GZIP_KB}}", index_html)

            build_info = json.loads((dist / "build-info.json").read_text(encoding="utf-8"))
            self.assertEqual(build_info["commit_sha"], "abcdef1234567890")
            self.assertEqual(build_info["short_sha"], "abcdef1")
            self.assertEqual(build_info["run_number"], "12")
            self.assertEqual(build_info["state"]["theme"], "gruvbox")
            self.assertGreater(build_info["homepage_gzip_bytes"], 0)
            self.assertEqual(info["commit_sha"], "abcdef1234567890")

    def test_real_site_build_contains_required_tech_and_no_leaks(self) -> None:
        from scripts.build_site import build_site

        repo_root = Path(__file__).resolve().parent.parent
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

            index_html = (dist / "index.html").read_text(encoding="utf-8")
            deploy_html = (dist / "deploy" / "index.html").read_text(encoding="utf-8")
            headers = (dist / "_headers").read_text(encoding="utf-8")

            # Required technologies, inline favicon, zero external asset requests
            for token in ("Azure", "gVisor", "Talos", "Cilium", "data:image/svg+xml", "Проекты", "Selected Work"):
                self.assertIn(token, index_html)
            for unwanted in ("UTC+7", "Новосибирск", "Open to Relocation", "Основные направления", "—", "–"):
                self.assertNotIn(unwanted, index_html)
                self.assertNotIn(unwanted, deploy_html)
            for external in ("fonts.googleapis.com", "fonts.gstatic.com"):
                self.assertNotIn(external, index_html)
                self.assertNotIn(external, deploy_html)

            # Deploy page essentials
            for token in ("Trigger GitOps Deploy", "Rollback", "/deploy.js"):
                self.assertIn(token, deploy_html)

            # Cache control on build-info.json
            self.assertIn("/build-info.json", headers)
            self.assertIn("no-cache", headers)

            for path in dist.rglob("*"):
                if path.is_file():
                    text = path.read_text(encoding="utf-8")
                    for word in ("NDA", ".pdf"):
                        self.assertNotIn(
                            word,
                            text,
                            f"Forbidden token {word!r} leaked into {path.relative_to(dist)}",
                        )

            self.assertTrue((dist / "404.html").exists())
            self.assertLess(info["homepage_gzip_bytes"], 13312)


if __name__ == "__main__":
    unittest.main()
