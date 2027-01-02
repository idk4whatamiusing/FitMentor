terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    bucket         = "fitmentor-tfstate-836090573337"
    key            = "fitmentor/lambda.tfstate"
    region         = "ap-south-1"
    encrypt        = true
    dynamodb_table = "fitmentor-tfstate-lock"
  }
}

provider "aws" {
  region = var.aws_region
}

data "terraform_remote_state" "inference" {
  backend = "s3"

  config = {
    bucket         = "fitmentor-tfstate-836090573337"
    key            = "fitmentor/inference.tfstate"
    region         = "ap-south-1"
    dynamodb_table = "fitmentor-tfstate-lock"
  }
}

variable "aws_region" {
  type    = string
  default = "ap-south-1"
}

variable "media_bucket_name" {
  type        = string
  description = "Private S3 bucket for community media."
  default     = "fitmentor-media-836090573337"
}

variable "api_shared_secret" {
  type      = string
  sensitive = true
}

variable "polar_access_token" {
  type      = string
  sensitive = true
  default   = ""
}

variable "polar_webhook_secret" {
  type      = string
  sensitive = true
  default   = ""
}

variable "polar_premium_product_id" {
  type    = string
  default = "ebe9f020-45c6-48e8-bece-c010ac11d893"
}

variable "polar_premium_price_id" {
  type    = string
  default = "ff85613e-c183-42ae-a726-d5726a8146a8"
}

variable "polar_pro_product_id" {
  type    = string
  default = "343b9340-f3eb-435b-ac90-155a8fa72c18"
}

variable "polar_pro_price_id" {
  type    = string
  default = "1a9aec0d-86f2-4dfe-bd4d-af600d344ddf"
}

variable "polar_unlimited_product_id" {
  type    = string
  default = ""
}

variable "polar_unlimited_price_id" {
  type    = string
  default = ""
}

variable "admin_emails" {
  type    = string
  default = ""
}

variable "admin_user_ids" {
  type    = string
  default = ""
}

variable "admin_username" {
  type    = string
  default = "admin"
}

variable "admin_password_hash" {
  type      = string
  sensitive = true
  default   = ""
}

variable "admin_totp_secret" {
  type      = string
  sensitive = true
  default   = ""
}

variable "admin_mod_emails" {
  type    = string
  default = ""
}

variable "admin_mod_user_ids" {
  type    = string
  default = ""
}

variable "resend_api_key" {
  type      = string
  sensitive = true
  default   = ""
}

variable "email_from" {
  type    = string
  default = "FitMentor <noreply@app.fitmentor.gt.tc>"
}

variable "polar_api_base" {
  type    = string
  default = "https://api.polar.sh"
}

variable "app_url" {
  type    = string
  default = "https://app.fitmentor.gt.tc"
}

variable "jwt_secret" {
  type      = string
  sensitive = true
  default   = ""
}

variable "jwt_ttl_days" {
  type    = number
  default = 30
}

variable "google_client_ids" {
  type    = string
  default = ""
}

variable "google_client_secret" {
  type      = string
  sensitive = true
  default   = ""
}

variable "google_web_client_id" {
  type    = string
  default = ""
}

variable "google_web_client_secret" {
  type      = string
  sensitive = true
  default   = ""
}

variable "google_web_redirect_uri" {
  type    = string
  default = "https://vfvwjpw567ghnqwknc2m74thx40jmpiw.lambda-url.ap-south-1.on.aws/v1/auth/google/callback"
}

variable "api_zip" {
  type        = string
  description = "Path to the api Lambda zip (cargo lambda build --output-format zip)"
  default     = "../../api/target/lambda/api/bootstrap.zip"
}

variable "planner_zip" {
  type        = string
  description = "Path to the planner Lambda zip"
  default     = "../../api/target/lambda/planner/bootstrap.zip"
}

variable "log_retention_days" {
  type    = number
  default = 14
}

locals {
  environment = {
    RUST_LOG          = "info"
    DYNAMODB_TABLE    = aws_dynamodb_table.app_data.name
    MEDIA_BUCKET      = aws_s3_bucket.media.id
    MEDIA_REGION      = var.aws_region
    API_SHARED_SECRET = var.api_shared_secret
    AI_WORKER_URL     = "${trimsuffix(data.terraform_remote_state.inference.outputs.function_url, "/")}/api/ai/complete"
    AI_VISION_URL     = try("${trimsuffix(data.terraform_remote_state.inference.outputs.vision_function_url, "/")}/api/ai/complete", "")
    AI_ASR_URL        = try("${trimsuffix(data.terraform_remote_state.inference.outputs.asr_function_url, "/")}/api/ai/complete", "")
    # Flip to "true" only after the main inference Lambda runs the Omni model
    # at 6,144 MB (needs the AWS memory-cap lift); until then image/audio
    # extraction uses the dedicated vision/ASR Lambdas above.
    AI_MAIN_MULTIMODAL         = "false"
    AI_SHARED_SECRET           = data.terraform_remote_state.inference.outputs.fitmentor_api_key
    POLAR_ACCESS_TOKEN         = var.polar_access_token
    POLAR_WEBHOOK_SECRET       = var.polar_webhook_secret
    POLAR_PREMIUM_PRODUCT_ID   = var.polar_premium_product_id
    POLAR_PREMIUM_PRICE_ID     = var.polar_premium_price_id
    POLAR_PRO_PRODUCT_ID       = var.polar_pro_product_id
    POLAR_PRO_PRICE_ID         = var.polar_pro_price_id
    POLAR_UNLIMITED_PRODUCT_ID = var.polar_unlimited_product_id
    POLAR_UNLIMITED_PRICE_ID   = var.polar_unlimited_price_id
    ADMIN_EMAILS               = var.admin_emails
    ADMIN_USER_IDS             = var.admin_user_ids
    ADMIN_USERNAME             = var.admin_username
    ADMIN_PASSWORD_HASH        = var.admin_password_hash
    ADMIN_TOTP_SECRET          = var.admin_totp_secret
    ADMIN_MOD_EMAILS           = var.admin_mod_emails
    ADMIN_MOD_USER_IDS         = var.admin_mod_user_ids
    RESEND_API_KEY             = var.resend_api_key
    EMAIL_FROM                 = var.email_from
    POLAR_API_BASE             = var.polar_api_base
    APP_URL                    = var.app_url
    JWT_SECRET                 = var.jwt_secret
    JWT_TTL_DAYS               = tostring(var.jwt_ttl_days)
    GOOGLE_CLIENT_IDS          = var.google_client_ids
    GOOGLE_CLIENT_SECRET       = var.google_client_secret
    GOOGLE_WEB_CLIENT_ID       = var.google_web_client_id
    GOOGLE_WEB_CLIENT_SECRET   = var.google_web_client_secret
    GOOGLE_WEB_REDIRECT_URI    = var.google_web_redirect_uri
    GOOGLE_TOKENINFO_URL       = "https://oauth2.googleapis.com/tokeninfo"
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

resource "aws_iam_role" "lambda" {
  name               = "fitmentor-lambda-exec"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "lambda_basic" {
  role       = aws_iam_role.lambda.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/fitmentor-api"
  retention_in_days = var.log_retention_days
}

resource "aws_cloudwatch_log_group" "planner" {
  name              = "/aws/lambda/fitmentor-planner"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "api" {
  function_name    = "fitmentor-api"
  role             = aws_iam_role.lambda.arn
  runtime          = "provided.al2023"
  handler          = "bootstrap"
  architectures    = ["x86_64"]
  memory_size      = 256
  timeout          = 900
  filename         = var.api_zip
  source_code_hash = filebase64sha256(var.api_zip)

  environment {
    variables = local.environment
  }

  depends_on = [aws_cloudwatch_log_group.api]
}

resource "aws_lambda_function_url" "api" {
  function_name      = aws_lambda_function.api.function_name
  authorization_type = "NONE"
  invoke_mode        = "RESPONSE_STREAM"
}

resource "aws_lambda_permission" "api_url" {
  statement_id           = "AllowPublicFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.api.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_lambda_function" "planner" {
  function_name    = "fitmentor-planner"
  role             = aws_iam_role.lambda.arn
  runtime          = "provided.al2023"
  handler          = "bootstrap"
  architectures    = ["x86_64"]
  memory_size      = 512
  timeout          = 900
  filename         = var.planner_zip
  source_code_hash = filebase64sha256(var.planner_zip)

  environment {
    variables = local.environment
  }

  depends_on = [aws_cloudwatch_log_group.planner]
}

data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name               = "fitmentor-scheduler"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
}

resource "aws_iam_role_policy" "scheduler_invoke_planner" {
  name = "invoke-planner"
  role = aws_iam_role.scheduler.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "lambda:InvokeFunction"
      Resource = aws_lambda_function.planner.arn
    }]
  })
}

resource "aws_scheduler_schedule" "planner_daily" {
  name       = "fitmentor-planner-daily"
  group_name = "default"

  flexible_time_window {
    mode = "OFF"
  }

  schedule_expression = "cron(30 * * * ? *)"

  target {
    arn      = aws_lambda_function.planner.arn
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({ job = "planner" })
  }
}

resource "aws_scheduler_schedule" "warm_inference" {
  name       = "fitmentor-inference-warm"
  group_name = "default"

  flexible_time_window {
    mode = "OFF"
  }

  schedule_expression = "rate(5 minutes)"

  target {
    arn      = aws_lambda_function.planner.arn
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({ job = "warm" })
  }
}

output "api_function_url" {
  value = aws_lambda_function_url.api.function_url
}

output "api_function_name" {
  value = aws_lambda_function.api.function_name
}

output "planner_function_name" {
  value = aws_lambda_function.planner.function_name
}
