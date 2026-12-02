output "pages_subdomain" {
  value       = cloudflare_pages_project.site.subdomain
  description = "Default Cloudflare Pages URL"
}

output "cooldown_kv_id" {
  value       = cloudflare_workers_kv_namespace.cooldown.id
  description = "KV namespace ID bound as COOLDOWN_KV"
}
