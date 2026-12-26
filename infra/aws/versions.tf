terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
  backend "s3" {}
}

provider "aws" {
  region              = var.aws_region
  allowed_account_ids = [var.staging_account_id]
  default_tags {
    tags = {
      Project     = var.project
      Environment = var.environment
    }
  }
}

locals {
  name = "${var.project}-${var.environment}"
}

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

resource "terraform_data" "staging_only" {
  lifecycle {
    precondition {
      condition     = var.environment == "staging"
      error_message = "This Foundation root provisions staging only. Production requires founder approval and a separate rollout."
    }
  }
}
