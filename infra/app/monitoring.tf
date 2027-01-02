# Monitoring: symptom-based CloudWatch alarms -> SNS, plus a monthly budget.
# Until an alert email is set (TF_VAR_alert_email), alarms still record state
# in CloudWatch and the uptime workflow (.github/workflows/uptime.yml) covers
# the liveness/readiness canary.

variable "alert_email" {
  type        = string
  description = "Optional email subscribed to the fitmentor-alerts SNS topic. Empty means no subscription yet."
  default     = ""
}

data "aws_caller_identity" "current" {}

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
        "arn:aws:cloudwatch:${var.aws_region}:${data.aws_caller_identity.current.account_id}:alarm:*",
      ]
    }
  }
}

resource "aws_sns_topic" "alerts" {
  name = "fitmentor-alerts"
}

resource "aws_sns_topic_policy" "alerts" {
  arn    = aws_sns_topic.alerts.arn
  policy = data.aws_iam_policy_document.alerts_topic.json
}

resource "aws_sns_topic_subscription" "alerts_email" {
  count = var.alert_email != "" ? 1 : 0

  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

locals {
  lambda_alarm_targets = {
    api     = aws_lambda_function.api.function_name
    planner = aws_lambda_function.planner.function_name
  }
}

resource "aws_cloudwatch_metric_alarm" "lambda_errors" {
  for_each = local.lambda_alarm_targets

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
  for_each = local.lambda_alarm_targets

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

resource "aws_cloudwatch_metric_alarm" "dynamodb_throttled_requests" {
  alarm_name          = "fitmentor-dynamodb-throttled-requests"
  alarm_description   = "DynamoDB fitmentor-data-v1 throttled a request (provisioned capacity exhausted)"
  namespace           = "AWS/DynamoDB"
  metric_name         = "ThrottledRequests"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"

  dimensions = {
    TableName = aws_dynamodb_table.app_data.name
  }

  alarm_actions = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "dynamodb_write_capacity_hot" {
  alarm_name          = "fitmentor-dynamodb-write-capacity-hot"
  alarm_description   = "Consumed write capacity approaching the provisioned 5 WCU ceiling"
  namespace           = "AWS/DynamoDB"
  metric_name         = "ConsumedWriteCapacityUnits"
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 2
  threshold           = 4
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"

  dimensions = {
    TableName = aws_dynamodb_table.app_data.name
  }

  alarm_actions = [aws_sns_topic.alerts.arn]
}

# Budgets only exist in us-east-1.
provider "aws" {
  alias  = "budgets"
  region = "us-east-1"
}

resource "aws_budgets_budget" "monthly" {
  provider = aws.budgets

  name         = "fitmentor-monthly"
  budget_type  = "COST"
  limit_amount = "50"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    notification_type         = "ACTUAL"
    comparison_operator       = "GREATER_THAN"
    threshold                 = 80
    threshold_type            = "PERCENTAGE"
    subscriber_sns_topic_arns = [aws_sns_topic.alerts.arn]
  }

  notification {
    notification_type         = "FORECASTED"
    comparison_operator       = "GREATER_THAN"
    threshold                 = 100
    threshold_type            = "PERCENTAGE"
    subscriber_sns_topic_arns = [aws_sns_topic.alerts.arn]
  }
}
