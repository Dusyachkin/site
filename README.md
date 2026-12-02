# site

Personal card (`/`) and a live GitOps demo (`/deploy/`).

Triggering Deploy or Rollback on `/deploy/` commits an updated `site/state.json` to `main` through a Cloudflare Pages Function. That triggers GitHub Actions (`verify` -> `build` -> `deploy`), and the page applies the new state once the live commit SHA updates on Cloudflare Pages.

## Stack

- Plain HTML/CSS/JS built with `scripts/build_site.py` (no frontend frameworks)
- Cloudflare Pages + Pages Functions (`functions/api/`) + KV rate limiting
- GitHub Actions (`.github/workflows/deploy.yml`) with Gitleaks and unit tests
- Terraform (`infra/terraform/`) for Cloudflare Pages, KV, and optional DNS

## Checks

```bash
python3 scripts/build_site.py
python3 -m unittest discover -s tests -v
node --test tests/api.test.mjs tests/deploy_ui.test.mjs
```
