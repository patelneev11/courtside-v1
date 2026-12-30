locals {
  http_ports = {
    web = 3000
    api = 3001
  }
  deployables = {
    web = {
      image   = var.web_image
      secrets = ["API_URL", "SENTRY_DSN_WEB"]
    }
    api = {
      image = var.api_image
      secrets = [
        "AUTH_URL", "SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY",
        "AUTH_SECRET", "SENTRY_DSN_API", "STRIPE_SECRET_KEY", "STRIPE_PUBLISHABLE_KEY", "STRIPE_WEBHOOK_SECRET",
        "STRIPE_CONNECT_CLIENT_ID", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER",
        "RESEND_API_KEY", "ONESIGNAL_APP_ID", "ONESIGNAL_API_KEY", "GOOGLE_MAPS_API_KEY",
        "CLOUDFLARE_STREAM_ACCOUNT_ID", "CLOUDFLARE_STREAM_API_TOKEN"
      ]
    }
    ai-coach-worker = {
      image   = var.worker_image
      secrets = ["DATABASE_URL", "SENTRY_DSN_API", "ANTHROPIC_API_KEY", "CLOUDFLARE_STREAM_ACCOUNT_ID", "CLOUDFLARE_STREAM_API_TOKEN"]
    }
  }
  task_environment = {
    web = {
      PORT = tostring(local.http_ports.web)
    }
    api = {
      PORT                   = tostring(local.http_ports.api)
      ALLOWED_ORIGINS        = join(",", var.allowed_origins)
      WEB_URL                = "https://${var.viewer_hostname}"
      SQS_AI_COACH_QUEUE_URL = aws_sqs_queue.ai_coach.url
      S3_UPLOADS_BUCKET      = aws_s3_bucket.uploads.bucket
    }
    ai-coach-worker = {
      SQS_AI_COACH_QUEUE_URL        = aws_sqs_queue.ai_coach.url
      S3_UPLOADS_BUCKET             = aws_s3_bucket.uploads.bucket
      AI_COACH_CLIP_TIMEOUT_SECONDS = tostring(var.ai_coach_clip_timeout_seconds)
    }
  }
  common_environment = {
    NODE_ENV           = "production"
    APP_ENV            = var.environment
    SENTRY_ENVIRONMENT = var.environment
    AWS_REGION         = var.aws_region
  }
  ecs_trust_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Condition = { StringEquals = { "aws:SourceAccount" = var.staging_account_id } }
    }]
  })
  job_permissions = {
    api = [
      { Effect = "Allow", Action = ["sqs:SendMessage"], Resource = aws_sqs_queue.ai_coach.arn },
      { Effect = "Allow", Action = ["s3:PutObject", "s3:GetObject"], Resource = "${aws_s3_bucket.uploads.arn}/*" }
    ]
    ai-coach-worker = [
      { Effect = "Allow", Action = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:ChangeMessageVisibility"], Resource = aws_sqs_queue.ai_coach.arn },
      { Effect = "Allow", Action = ["s3:GetObject"], Resource = "${aws_s3_bucket.uploads.arn}/*" }
    ]
  }
}

resource "aws_ecs_cluster" "app" {
  name       = local.name
  depends_on = [terraform_data.staging_only]
}

resource "aws_cloudwatch_log_group" "app" {
  for_each          = local.deployables
  name              = "/ecs/${local.name}/${each.key}"
  retention_in_days = 30
  depends_on        = [terraform_data.staging_only]
}

resource "aws_iam_role" "execution" {
  for_each           = local.deployables
  name               = "${local.name}-${each.key}-execution"
  assume_role_policy = local.ecs_trust_policy
  depends_on         = [terraform_data.staging_only]
}

resource "aws_iam_role_policy" "execution" {
  for_each = local.deployables
  role     = aws_iam_role.execution[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["ecr:GetAuthorizationToken"], Resource = "*" },
      {
        Effect   = "Allow"
        Action   = ["ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage"]
        Resource = "arn:${data.aws_partition.current.partition}:ecr:${var.aws_region}:${var.staging_account_id}:repository/${var.project}-${each.key}"
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.app[each.key].arn}:log-stream:*"
      },
      {
        Effect = "Allow"
        Action = ["secretsmanager:GetSecretValue"]
        Resource = concat(
          [aws_secretsmanager_secret.runtime[each.key].arn],
          each.key == "api" ? values(aws_secretsmanager_secret.api_db)[*].arn : []
        )
      }
    ]
  })
}

resource "aws_iam_role" "task" {
  for_each           = local.deployables
  name               = "${local.name}-${each.key}-task"
  assume_role_policy = local.ecs_trust_policy
  depends_on         = [terraform_data.staging_only]
}

resource "aws_iam_role_policy" "task" {
  for_each = local.job_permissions
  role     = aws_iam_role.task[each.key].id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = each.value
  })
}

resource "aws_ecs_task_definition" "app" {
  for_each                 = local.deployables
  family                   = "${local.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution[each.key].arn
  task_role_arn            = aws_iam_role.task[each.key].arn
  skip_destroy             = true

  container_definitions = jsonencode([{
    name         = each.key
    image        = each.value.image
    essential    = true
    portMappings = [for name, port in local.http_ports : { containerPort = port, protocol = "tcp" } if name == each.key]
    environment = [
      for name, value in merge(local.common_environment, local.task_environment[each.key]) : { name = name, value = value }
    ]
    secrets = concat([
      for name in each.value.secrets : { name = name, valueFrom = "${aws_secretsmanager_secret.runtime[each.key].arn}:${name}::" }
      ], each.key == "api" ? [
      for name, secret in aws_secretsmanager_secret.api_db : { name = name, valueFrom = secret.arn }
    ] : [])
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.app[each.key].name
        awslogs-region        = var.aws_region
        awslogs-stream-prefix = "ecs"
      }
    }
  }])
}

resource "aws_ecs_service" "app" {
  for_each         = local.deployables
  name             = "${local.name}-${each.key}"
  cluster          = aws_ecs_cluster.app.arn
  task_definition  = aws_ecs_task_definition.app[each.key].arn
  launch_type      = "FARGATE"
  platform_version = "1.4.0"
  desired_count    = var.service_desired_count

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets         = [for subnet in aws_subnet.private : subnet.id]
    security_groups = [aws_security_group.tasks.id]
  }

  dynamic "load_balancer" {
    for_each = contains(keys(local.http_ports), each.key) ? [local.http_ports[each.key]] : []
    content {
      target_group_arn = aws_lb_target_group.http[each.key].arn
      container_name   = each.key
      container_port   = load_balancer.value
    }
  }

  lifecycle {
    ignore_changes = [task_definition]
  }

  depends_on = [
    aws_lb_listener_rule.api,
    aws_lb_listener_rule.web,
    aws_iam_role_policy.execution,
    aws_iam_role_policy.task,
    aws_route_table_association.private,
    aws_route.nat
  ]
}
