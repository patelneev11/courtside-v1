output "alb_dns_name" {
  value = aws_lb.app.dns_name
}

output "cloudfront_domain_name" {
  value = aws_cloudfront_distribution.app.domain_name
}

output "waf_web_acl_arn" {
  value = aws_wafv2_web_acl.cloudfront.arn
}

output "ecs_cluster_name" {
  value = aws_ecs_cluster.app.name
}

output "ecs_service_names" {
  value = { for name, service in aws_ecs_service.app : name => service.name }
}

output "ecs_service_arns" {
  value = { for name, service in aws_ecs_service.app : name => service.id }
}

output "ai_coach_queue_url" {
  value = aws_sqs_queue.ai_coach.url
}

output "ai_coach_dlq_url" {
  value = aws_sqs_queue.ai_coach_dlq.url
}

output "uploads_bucket_name" {
  value = aws_s3_bucket.uploads.bucket
}

output "github_deploy_role_arn" {
  value = aws_iam_role.github_deploy.arn
}
