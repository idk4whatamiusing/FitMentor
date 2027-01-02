terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  backend "s3" {
    bucket         = "fitmentor-tfstate-836090573337"
    key            = "fitmentor/inference.tfstate"
    region         = "ap-south-1"
    encrypt        = true
    dynamodb_table = "fitmentor-tfstate-lock"
  }
}

provider "aws" {
  region = var.aws_region
}

variable "aws_region" {
  type    = string
  default = "ap-south-1"
}

variable "function_name" {
  type    = string
  default = "fitmentor-inference"
}

variable "ecr_repository_name" {
  type    = string
  default = "fitmentor-inference"
}

variable "image_tag" {
  type        = string
  description = "Container image tag in the inference ECR repository to deploy."
  default     = "latest"
}

variable "usage_table_name" {
  type    = string
  default = "inference-usage"
}

# Main function currently runs the 1.5B text model at 3,008 MB (the account
# memory cap). To switch it to Qwen2.5-Omni after AWS lifts the cap, set:
# memory_size=6144, context_size=4096, threads=4, model_alias=qwen2.5-omni-3b,
# model_path=/opt/models/Qwen2.5-Omni-3B-Q4_K_M.gguf,
# mmproj_path=/opt/models/mmproj-Qwen2.5-Omni-3B-Q8_0.gguf,
# max_output_tokens=2048 — and matching build-args in deploy-inference.yml.
variable "memory_size" {
  type    = number
  default = 3008
}

variable "timeout" {
  type    = number
  default = 900
}

variable "reserved_concurrency" {
  type    = number
  default = -1
}

variable "log_retention_days" {
  type    = number
  default = 14
}

variable "global_monthly_limit" {
  type    = number
  default = 10000
}

variable "key_monthly_limit" {
  type    = number
  default = 10000
}

variable "model_alias" {
  type    = string
  default = "qwen2.5-1.5b-instruct"
}

variable "model_path" {
  type    = string
  default = "/opt/models/qwen2.5-1.5b-instruct-q4_k_m.gguf"
}

variable "mmproj_path" {
  type    = string
  default = ""
}

variable "context_size" {
  type    = number
  default = 2048
}

variable "threads" {
  type    = number
  default = 2
}

variable "max_output_tokens" {
  type    = number
  default = 1024
}

variable "load_mode" {
  type    = string
  default = "none"
}

variable "additional_api_keys" {
  type        = map(string)
  description = "Additional project name -> API key entries for non-FitMentor clients."
  sensitive   = true
  default     = {}
}

# The FitMentor project key is generated once and kept in Terraform state.
resource "random_password" "fitmentor_api_key" {
  length  = 48
  special = false
}

locals {
  api_keys = merge(
    { fitmentor = random_password.fitmentor_api_key.result },
    var.additional_api_keys,
  )
}

resource "aws_ecr_repository" "inference" {
  name                 = var.ecr_repository_name
  image_tag_mutability = "MUTABLE"
  force_delete         = true

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "inference" {
  repository = aws_ecr_repository.inference.name

  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Expire untagged images after 7 days"
      selection = {
        tagStatus   = "untagged"
        countType   = "sinceImagePushed"
        countUnit   = "days"
        countNumber = 7
      }
      action = { type = "expire" }
    }]
  })
}

resource "aws_dynamodb_table" "usage" {
  name         = var.usage_table_name
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  range_key    = "sk"

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  server_side_encryption {
    enabled = true
  }

  ttl {
    attribute_name = "ttl"
    enabled        = true
  }

  tags = {
    Name = var.usage_table_name
  }
}

data "aws_iam_policy_document" "lambda_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "inference" {
  name               = "fitmentor-inference-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "lambda_basic" {
  role       = aws_iam_role.inference.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy" "usage" {
  name = "fitmentor-inference-usage"
  role = aws_iam_role.inference.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "dynamodb:GetItem",
        "dynamodb:UpdateItem",
      ]
      Resource = aws_dynamodb_table.usage.arn
    }]
  })
}

resource "aws_iam_role_policy" "ecr_pull" {
  name = "fitmentor-inference-ecr-pull"
  role = aws_iam_role.inference.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "ecr:BatchCheckLayerAvailability",
          "ecr:BatchGetImage",
          "ecr:GetDownloadUrlForLayer",
        ]
        Resource = [
          aws_ecr_repository.inference.arn,
          aws_ecr_repository.vision.arn,
          aws_ecr_repository.asr.arn,
        ]
      },
      {
        Effect   = "Allow"
        Action   = ["ecr:GetAuthorizationToken"]
        Resource = "*"
      },
    ]
  })
}

resource "aws_cloudwatch_log_group" "inference" {
  name              = "/aws/lambda/${var.function_name}"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "inference" {
  function_name                  = var.function_name
  role                           = aws_iam_role.inference.arn
  package_type                   = "Image"
  image_uri                      = "${aws_ecr_repository.inference.repository_url}:${var.image_tag}"
  architectures                  = ["x86_64"]
  memory_size                    = var.memory_size
  timeout                        = var.timeout
  reserved_concurrent_executions = var.reserved_concurrency

  environment {
    variables = {
      RUST_LOG                       = "info"
      INFERENCE_USAGE_TABLE          = aws_dynamodb_table.usage.name
      INFERENCE_API_KEYS             = jsonencode(local.api_keys)
      INFERENCE_GLOBAL_MONTHLY_LIMIT = tostring(var.global_monthly_limit)
      INFERENCE_KEY_MONTHLY_LIMIT    = tostring(var.key_monthly_limit)
      INFERENCE_MODEL_PATH           = var.model_path
      INFERENCE_MMPROJ_PATH          = var.mmproj_path
      INFERENCE_MODEL_ALIAS          = var.model_alias
      INFERENCE_STARTUP_TIMEOUT_SECS = "300"
      INFERENCE_CTX_SIZE             = tostring(var.context_size)
      INFERENCE_THREADS              = tostring(var.threads)
      INFERENCE_MAX_OUTPUT_TOKENS    = tostring(var.max_output_tokens)
      INFERENCE_LOAD_MODE            = var.load_mode
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.inference,
    aws_iam_role_policy.usage,
    aws_iam_role_policy.ecr_pull,
  ]
}

resource "aws_lambda_function_url" "inference" {
  function_name      = aws_lambda_function.inference.function_name
  authorization_type = "NONE"
  invoke_mode        = "RESPONSE_STREAM"
}

resource "aws_ecr_repository" "vision" {
  name                 = "fitmentor-inference-vision"
  image_tag_mutability = "MUTABLE"
  force_delete         = true

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "vision" {
  repository = aws_ecr_repository.vision.name

  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Expire untagged images after 7 days"
      selection = {
        tagStatus   = "untagged"
        countType   = "sinceImagePushed"
        countUnit   = "days"
        countNumber = 7
      }
      action = { type = "expire" }
    }]
  })
}

resource "aws_ecr_repository" "asr" {
  name                 = "fitmentor-inference-asr"
  image_tag_mutability = "MUTABLE"
  force_delete         = true

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "asr" {
  repository = aws_ecr_repository.asr.name

  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Expire untagged images after 7 days"
      selection = {
        tagStatus   = "untagged"
        countType   = "sinceImagePushed"
        countUnit   = "days"
        countNumber = 7
      }
      action = { type = "expire" }
    }]
  })
}

resource "aws_lambda_permission" "inference_url" {
  statement_id           = "AllowPublicFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.inference.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

data "aws_caller_identity" "current" {}

data "aws_region" "current" {}

resource "aws_ecr_repository_policy" "vision" {
  repository = aws_ecr_repository.vision.name

  policy = jsonencode({
    Version = "2008-10-17"
    Statement = [{
      Sid    = "LambdaECRImageRetrievalPolicy"
      Effect = "Allow"
      Principal = {
        Service = "lambda.amazonaws.com"
      }
      Action = [
        "ecr:BatchGetImage",
        "ecr:GetDownloadUrlForLayer",
        "ecr:SetRepositoryPolicy",
        "ecr:DeleteRepositoryPolicy",
        "ecr:GetRepositoryPolicy",
      ]
      Condition = {
        StringLike = {
          "aws:sourceArn" = "arn:aws:lambda:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:function:*"
        }
      }
    }]
  })
}

resource "aws_ecr_repository_policy" "asr" {
  repository = aws_ecr_repository.asr.name

  policy = jsonencode({
    Version = "2008-10-17"
    Statement = [{
      Sid    = "LambdaECRImageRetrievalPolicy"
      Effect = "Allow"
      Principal = {
        Service = "lambda.amazonaws.com"
      }
      Action = [
        "ecr:BatchGetImage",
        "ecr:GetDownloadUrlForLayer",
        "ecr:SetRepositoryPolicy",
        "ecr:DeleteRepositoryPolicy",
        "ecr:GetRepositoryPolicy",
      ]
      Condition = {
        StringLike = {
          "aws:sourceArn" = "arn:aws:lambda:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:function:*"
        }
      }
    }]
  })
}

resource "aws_cloudwatch_log_group" "vision" {
  name              = "/aws/lambda/fitmentor-inference-vision"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "vision" {
  function_name                  = "fitmentor-inference-vision"
  role                           = aws_iam_role.inference.arn
  package_type                   = "Image"
  image_uri                      = "${aws_ecr_repository.vision.repository_url}:${var.image_tag}"
  architectures                  = ["x86_64"]
  memory_size                    = 3008
  timeout                        = 900
  reserved_concurrent_executions = var.reserved_concurrency

  environment {
    variables = {
      RUST_LOG                       = "info"
      INFERENCE_USAGE_TABLE          = aws_dynamodb_table.usage.name
      INFERENCE_API_KEYS             = jsonencode(local.api_keys)
      INFERENCE_GLOBAL_MONTHLY_LIMIT = tostring(var.global_monthly_limit)
      INFERENCE_KEY_MONTHLY_LIMIT    = tostring(var.key_monthly_limit)
      INFERENCE_MODEL_PATH           = "/opt/models/SmolVLM2-500M-Video-Instruct-Q8_0.gguf"
      INFERENCE_MMPROJ_PATH          = "/opt/models/mmproj-SmolVLM2-500M-Video-Instruct-Q8_0.gguf"
      INFERENCE_MODEL_ALIAS          = "smolvlm2-500m-video"
      INFERENCE_STARTUP_TIMEOUT_SECS = "300"
      INFERENCE_CTX_SIZE             = "4096"
      INFERENCE_THREADS              = "2"
      INFERENCE_MAX_OUTPUT_TOKENS    = "512"
      INFERENCE_LOAD_MODE            = var.load_mode
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.vision,
    aws_ecr_repository_policy.vision,
    aws_iam_role_policy.usage,
    aws_iam_role_policy.ecr_pull,
  ]
}

resource "aws_lambda_function_url" "vision" {
  function_name      = aws_lambda_function.vision.function_name
  authorization_type = "NONE"
  invoke_mode        = "RESPONSE_STREAM"
}

resource "aws_lambda_permission" "vision_url" {
  statement_id           = "AllowPublicFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.vision.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_cloudwatch_log_group" "asr" {
  name              = "/aws/lambda/fitmentor-inference-asr"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "asr" {
  function_name                  = "fitmentor-inference-asr"
  role                           = aws_iam_role.inference.arn
  package_type                   = "Image"
  image_uri                      = "${aws_ecr_repository.asr.repository_url}:${var.image_tag}"
  architectures                  = ["x86_64"]
  memory_size                    = 3008
  timeout                        = 600
  reserved_concurrent_executions = var.reserved_concurrency

  environment {
    variables = {
      RUST_LOG                       = "info"
      INFERENCE_USAGE_TABLE          = aws_dynamodb_table.usage.name
      INFERENCE_API_KEYS             = jsonencode(local.api_keys)
      INFERENCE_GLOBAL_MONTHLY_LIMIT = tostring(var.global_monthly_limit)
      INFERENCE_KEY_MONTHLY_LIMIT    = tostring(var.key_monthly_limit)
      INFERENCE_MODEL_PATH           = "/opt/models/Qwen3-ASR-0.6B-Q8_0.gguf"
      INFERENCE_MMPROJ_PATH          = "/opt/models/mmproj-Qwen3-ASR-0.6B-Q8_0.gguf"
      INFERENCE_MODEL_ALIAS          = "qwen3-asr-0.6b"
      INFERENCE_STARTUP_TIMEOUT_SECS = "300"
      INFERENCE_CTX_SIZE             = "2048"
      INFERENCE_THREADS              = "2"
      INFERENCE_MAX_OUTPUT_TOKENS    = "512"
      INFERENCE_LOAD_MODE            = var.load_mode
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.asr,
    aws_ecr_repository_policy.asr,
    aws_iam_role_policy.usage,
    aws_iam_role_policy.ecr_pull,
  ]
}

resource "aws_lambda_function_url" "asr" {
  function_name      = aws_lambda_function.asr.function_name
  authorization_type = "NONE"
  invoke_mode        = "RESPONSE_STREAM"
}

resource "aws_lambda_permission" "asr_url" {
  statement_id           = "AllowPublicFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.asr.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

output "function_url" {
  value = aws_lambda_function_url.inference.function_url
}

output "fitmentor_api_key" {
  value     = random_password.fitmentor_api_key.result
  sensitive = true
}

output "vision_function_url" {
  value = aws_lambda_function_url.vision.function_url
}

output "asr_function_url" {
  value = aws_lambda_function_url.asr.function_url
}

output "function_name" {
  value = aws_lambda_function.inference.function_name
}

output "ecr_repository_url" {
  value = aws_ecr_repository.inference.repository_url
}

output "usage_table_name" {
  value = aws_dynamodb_table.usage.name
}

# Monitoring: error/throttle alarms for every inference Lambda -> SNS.
data "aws_iam_policy_document" "alerts_topic" {
  statement {
    sid    = "AllowCloudWatchAlarms"
    effect = "Allow"

    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com"]
    }

    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.alerts.arn]

    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values = [
        "arn:aws:cloudwatch:${data.aws_region.current.name}:${data.aws_caller_identity.current.account_id}:alarm:*",
      ]
    }
  }
}

resource "aws_sns_topic" "alerts" {
  name = "fitmentor-inference-alerts"
}

resource "aws_sns_topic_policy" "alerts" {
  arn    = aws_sns_topic.alerts.arn
  policy = data.aws_iam_policy_document.alerts_topic.json
}

locals {
  inference_alarm_targets = {
    inference = aws_lambda_function.inference.function_name
    vision    = aws_lambda_function.vision.function_name
    asr       = aws_lambda_function.asr.function_name
  }
}

resource "aws_cloudwatch_metric_alarm" "lambda_errors" {
  for_each = local.inference_alarm_targets

  alarm_name          = "fitmentor-${each.key}-errors"
  alarm_description   = "${each.value} reported errors (3+ in each of two consecutive 5-minute windows)"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 2
  threshold           = 3
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"

  dimensions = {
    FunctionName = each.value
  }

  alarm_actions = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "lambda_throttles" {
  for_each = local.inference_alarm_targets

  alarm_name          = "fitmentor-${each.key}-throttles"
  alarm_description   = "${each.value} was throttled (concurrency limit reached)"
  namespace           = "AWS/Lambda"
  metric_name         = "Throttles"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"

  dimensions = {
    FunctionName = each.value
  }

  alarm_actions = [aws_sns_topic.alerts.arn]
}
