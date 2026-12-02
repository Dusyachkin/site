variable "cloudflare_account_id" {
  type        = string
  description = "Cloudflare Account ID"
}

variable "project_name" {
  type        = string
  default     = "evtushenko"
  description = "Cloudflare Pages project name"
}

variable "github_repo" {
  type        = string
  default     = "Dusyachkin/site"
  description = "GitHub repository in owner/name format used by /api/deploy and /api/status"
}

variable "custom_domain" {
  type        = string
  default     = ""
  description = "Optional custom domain (e.g. evtushenko.dev). Leave empty to use *.pages.dev"
}

variable "cloudflare_zone_id" {
  type        = string
  default     = ""
  description = "Cloudflare Zone ID (required only when custom_domain is set)"
}
