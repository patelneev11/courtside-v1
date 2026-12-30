resource "aws_sqs_queue" "ai_coach_dlq" {
  name                      = "${local.name}-ai-coach-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
  depends_on                = [terraform_data.staging_only]
}

resource "aws_sqs_queue" "ai_coach" {
  name                       = "${local.name}-ai-coach"
  visibility_timeout_seconds = var.ai_coach_clip_timeout_seconds
  receive_wait_time_seconds  = 20
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.ai_coach_dlq.arn
    maxReceiveCount     = var.ai_coach_dlq_max_receive_count
  })
}

resource "aws_sqs_queue_redrive_allow_policy" "ai_coach_dlq" {
  queue_url = aws_sqs_queue.ai_coach_dlq.url
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.ai_coach.arn]
  })
}

resource "aws_s3_bucket" "uploads" {
  bucket     = "${local.name}-${data.aws_caller_identity.current.account_id}-uploads"
  depends_on = [terraform_data.staging_only]
}

resource "aws_s3_bucket_public_access_block" "uploads" {
  bucket                  = aws_s3_bucket.uploads.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "uploads" {
  bucket = aws_s3_bucket.uploads.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_versioning" "uploads" {
  bucket = aws_s3_bucket.uploads.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_policy" "uploads" {
  bucket = aws_s3_bucket.uploads.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.uploads.arn, "${aws_s3_bucket.uploads.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}

resource "aws_secretsmanager_secret" "runtime" {
  for_each   = local.deployables
  name       = "${local.name}/${each.key}/runtime"
  depends_on = [terraform_data.staging_only]
}

resource "aws_secretsmanager_secret" "api_db" {
  for_each = {
    AUTH_DATABASE_URL    = "auth"
    APP_DATABASE_URL     = "app"
    SERVICE_DATABASE_URL = "service"
  }
  name       = "${local.name}/api/database/${each.value}"
  depends_on = [terraform_data.staging_only]
}

resource "aws_iam_role" "github_deploy" {
  name       = "${local.name}-github-deploy"
  depends_on = [terraform_data.staging_only]
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = "sts:AssumeRoleWithWebIdentity"
      Principal = {
        Federated = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:oidc-provider/token.actions.githubusercontent.com"
      }
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub" = "repo:patelneev11/courtside-v1:environment:staging"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "github_deploy" {
  role = aws_iam_role.github_deploy.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["ecs:UpdateService", "ecs:DescribeServices"]
      Resource = [for service in aws_ecs_service.app : service.id]
      }, {
      Effect   = "Allow"
      Action   = ["ecs:DescribeTaskDefinition", "ecs:RegisterTaskDefinition"]
      Resource = "*"
      }, {
      Effect = "Allow"
      Action = ["ecr:DescribeImages"]
      Resource = [
        for name in keys(local.deployables) :
        "arn:${data.aws_partition.current.partition}:ecr:${var.aws_region}:${var.staging_account_id}:repository/${var.project}-${name}"
      ]
      }, {
      Effect    = "Allow"
      Action    = ["iam:PassRole"]
      Resource  = concat([for role in aws_iam_role.execution : role.arn], [for role in aws_iam_role.task : role.arn])
      Condition = { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } }
    }]
  })
}

resource "aws_budgets_budget" "staging" {
  name         = "${local.name}-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"
  depends_on   = [terraform_data.staging_only]

  dynamic "notification" {
    for_each = toset([80, 100])
    content {
      comparison_operator        = "GREATER_THAN"
      threshold                  = notification.value
      threshold_type             = "PERCENTAGE"
      notification_type          = "ACTUAL"
      subscriber_email_addresses = [var.budget_notification_email]
    }
  }
}
