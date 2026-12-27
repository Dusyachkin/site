resource "cloudflare_workers_kv_namespace" "cooldown" {
  account_id = var.cloudflare_account_id
  title      = "${var.project_name}-cooldown"
}

resource "cloudflare_pages_project" "site" {
  account_id        = var.cloudflare_account_id
  name              = var.project_name
  production_branch = "main"

  deployment_configs {
    production {
      compatibility_date = "2025-10-01"
      kv_namespaces = {
        COOLDOWN_KV = cloudflare_workers_kv_namespace.cooldown.id
      }
      environment_variables = {
        GITHUB_REPO   = var.github_repo
        GITHUB_BRANCH = "main"
      }
    }

    preview {
      compatibility_date = "2025-10-01"
      kv_namespaces = {
        COOLDOWN_KV = cloudflare_workers_kv_namespace.cooldown.id
      }
    }
  }

  lifecycle {
    ignore_changes = [
      deployment_configs[0].production[0].secrets,
      deployment_configs[0].preview[0].secrets,
    ]
  }
}

resource "cloudflare_pages_domain" "custom" {
  count        = var.custom_domain != "" ? 1 : 0
  account_id   = var.cloudflare_account_id
  project_name = cloudflare_pages_project.site.name
  domain       = var.custom_domain
}

resource "cloudflare_record" "custom_cname" {
  count   = var.custom_domain != "" && var.cloudflare_zone_id != "" ? 1 : 0
  zone_id = var.cloudflare_zone_id
  name    = var.custom_domain
  content = cloudflare_pages_project.site.subdomain
  type    = "CNAME"
  proxied = true
}
