variable "environment" {
  type    = string
  default = "staging"
  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "Use staging or production."
  }
}

variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "project" {
  type    = string
  default = "courtside"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,14}[a-z0-9]$", var.project))
    error_message = "Use a lowercase project name of 3–16 characters."
  }
}

variable "staging_account_id" {
  type = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.staging_account_id))
    error_message = "Provide the approved sandbox AWS account ID."
  }
}

variable "vpc_cidr" {
  type    = string
  default = "10.45.0.0/16"
}

variable "web_image" {
  type = string
  validation {
    condition     = can(regex("^[^@[:space:]]+@sha256:[a-f0-9]{64}$", var.web_image))
    error_message = "Provide the web image pinned by SHA-256 digest, not a tag."
  }
}

variable "api_image" {
  type = string
  validation {
    condition     = can(regex("^[^@[:space:]]+@sha256:[a-f0-9]{64}$", var.api_image))
    error_message = "Provide the API image pinned by SHA-256 digest, not a tag."
  }
}

variable "worker_image" {
  type = string
  validation {
    condition     = can(regex("^[^@[:space:]]+@sha256:[a-f0-9]{64}$", var.worker_image))
    error_message = "Provide the worker image pinned by SHA-256 digest, not a tag."
  }
}

variable "allowed_origins" {
  type = list(string)
}

variable "origin_hostname" {
  type = string
}

variable "origin_certificate_arn" {
  type = string
}

variable "origin_verify_secret" {
  type      = string
  sensitive = true
  validation {
    condition     = can(regex("^[A-Za-z0-9_-]{32,64}$", var.origin_verify_secret))
    error_message = "Supply 32–64 URL-safe characters with no wildcards."
  }
}

variable "viewer_hostname" {
  type = string
}

variable "viewer_certificate_arn" {
  type = string
}

variable "ai_coach_clip_timeout_seconds" {
  type    = number
  default = 90
  validation {
    condition     = var.ai_coach_clip_timeout_seconds > 0 && var.ai_coach_clip_timeout_seconds <= 90 && floor(var.ai_coach_clip_timeout_seconds) == var.ai_coach_clip_timeout_seconds
    error_message = "Clip attempts must use a whole-second timeout from 1 to 90."
  }
}

variable "ai_coach_dlq_max_receive_count" {
  type    = number
  default = 2
  validation {
    condition     = contains([1, 2], var.ai_coach_dlq_max_receive_count)
    error_message = "ADR 0006 permits at most one retry."
  }
}

variable "monthly_budget_usd" {
  type = number
  validation {
    condition     = var.monthly_budget_usd > 0
    error_message = "Set a positive sandbox monthly budget."
  }
}

variable "service_desired_count" {
  type    = number
  default = 0
  validation {
    condition     = contains([0, 1], var.service_desired_count)
    error_message = "Use zero to bootstrap or one to run each staging service."
  }
}

variable "budget_notification_email" {
  type = string
  validation {
    condition     = can(regex("^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$", var.budget_notification_email))
    error_message = "Supply the approved staging budget alert email address."
  }
}
