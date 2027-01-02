# Provisioned capacity keeps the application table within the intended free
# allowance.
resource "aws_dynamodb_table" "app_data" {
  name           = "fitmentor-data-v1"
  billing_mode   = "PROVISIONED"
  read_capacity  = 5
  write_capacity = 5
  hash_key       = "pk"
  range_key      = "sk"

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

  # Keep 35 days of continuous backups for accidental-delete or corruption
  # recovery, and block accidental table destruction from Terraform.
  point_in_time_recovery {
    enabled = true
  }
  deletion_protection_enabled = true

  ttl {
    attribute_name = "ttl"
    enabled        = true
  }

  lifecycle {
    prevent_destroy = true
  }

  tags = {
    Name = "fitmentor-data-v1"
  }
}

resource "aws_iam_role_policy" "app_data" {
  name = "fitmentor-dynamodb-data"
  role = aws_iam_role.lambda.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "dynamodb:GetItem",
        "dynamodb:Query",
        "dynamodb:Scan",
        "dynamodb:PutItem",
        "dynamodb:UpdateItem",
        "dynamodb:DeleteItem",
        "dynamodb:BatchWriteItem",
        "dynamodb:TransactWriteItems"
      ]
      Resource = aws_dynamodb_table.app_data.arn
    }]
  })
}

output "dynamodb_table_name" {
  value = aws_dynamodb_table.app_data.name
}
