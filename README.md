# site

Single-column engineering site and live GitOps console (`/`), plus a CLI ANSI card (`curl -sL <domain>`).

There is no local theme switcher: the active site theme lives declaratively in `site/state.json` on `main`. Running `deploy <theme>` or `rollback` in the console commits an updated `site/state.json` via Cloudflare Pages Functions, triggers GitHub Actions (`Gitleaks scan` -> `Run tests` -> `Build static site` -> `Deploy to Cloudflare Pages`), and verifies `/build-info.json` SHA propagation before switching the live theme.

## Stack

- Plain HTML/CSS/JS built with `scripts/build_site.py` (zero frontend frameworks, external `/app.js` and lazy `/fractal.js` under strict `script-src 'self'` CSP, selective `dist/_routes.json`)
- Cloudflare Pages + Pages Functions (`functions/_middleware.js` for `curl`/`httpie` ANSI card, `functions/api/{edge,deploy,status}.js`) + KV rate limiting
- GitHub Actions (`.github/workflows/deploy.yml`) with Gitleaks, Python unit tests, and Node test runner
- Terraform (`infra/terraform/`) for Cloudflare Pages, KV, and optional DNS

## Checks

```bash
python3 scripts/build_site.py
python3 -m unittest discover -s tests -v
node --test tests/api.test.mjs tests/site_ui.test.mjs
```
