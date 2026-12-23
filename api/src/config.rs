//! Runtime configuration from Lambda environment variables.

use std::env;

#[derive(Clone, Debug)]
pub struct Config {
    pub database_url: String,
    pub database_backend: String,
    pub dynamodb_table: String,
    pub api_shared_secret: String,
    pub ai_shared_secret: String,
    pub ai_worker_url: String,
    pub ai_vision_url: String,
    pub openrouter_api_key: String,
    pub polar_access_token: String,
    pub polar_webhook_secret: String,
    pub polar_premium_product_id: String,
    pub polar_premium_price_id: String,
    pub polar_pro_product_id: String,
    pub polar_pro_price_id: String,
    pub polar_api_base: String,
    pub app_url: String,
    pub jwt_secret: String,
    pub jwt_ttl_days: i64,
    pub google_client_ids: Vec<String>,
    pub google_client_secret: String,
    pub google_web_client_id: String,
    pub google_web_client_secret: String,
    pub google_web_redirect_uri: String,
    pub google_tokeninfo_url: String,
    pub r2_bucket: String,
    pub r2_access_key_id: String,
    pub r2_secret_access_key: String,
    pub r2_region: String,
    pub r2_host: String,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let database_backend = env::var("DATABASE_BACKEND").unwrap_or_else(|_| "neon".to_string());
        if database_backend != "neon" && database_backend != "dynamodb" {
            return Err("DATABASE_BACKEND must be neon or dynamodb".into());
        }
        let database_url = env::var("DATABASE_URL").unwrap_or_default();
        if database_backend == "neon" && database_url.is_empty() {
            return Err("DATABASE_URL is not set".into());
        }

        let google_web_client_id = env::var("GOOGLE_WEB_CLIENT_ID").unwrap_or_default();
        let mut google_client_ids: Vec<String> = env::var("GOOGLE_CLIENT_IDS")
            .or_else(|_| env::var("GOOGLE_CLIENT_ID"))
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned)
            .collect();
        let web_id = google_web_client_id.trim();
        if !web_id.is_empty() && !google_client_ids.iter().any(|id| id == web_id) {
            google_client_ids.push(web_id.to_string());
        }

        let ai_worker_url = env::var("AI_WORKER_URL").unwrap_or_default();
        let api_shared_secret = env::var("API_SHARED_SECRET").unwrap_or_default();
        Ok(Self {
            database_url,
            database_backend,
            dynamodb_table: env::var("DYNAMODB_TABLE").unwrap_or_default(),
            ai_shared_secret: env::var("AI_SHARED_SECRET")
                .ok().filter(|value| !value.is_empty())
                .unwrap_or_else(|| api_shared_secret.clone()),
            api_shared_secret,
            ai_worker_url,
            ai_vision_url: env::var("AI_VISION_URL").unwrap_or_default(),
            openrouter_api_key: env::var("OPENROUTER_API_KEY").unwrap_or_default(),
            polar_access_token: env::var("POLAR_ACCESS_TOKEN").unwrap_or_default(),
            polar_webhook_secret: env::var("POLAR_WEBHOOK_SECRET").unwrap_or_default(),
            polar_premium_product_id: env::var("POLAR_PREMIUM_PRODUCT_ID").unwrap_or_default(),
            polar_premium_price_id: env::var("POLAR_PREMIUM_PRICE_ID").unwrap_or_default(),
            polar_pro_product_id: env::var("POLAR_PRO_PRODUCT_ID").unwrap_or_default(),
            polar_pro_price_id: env::var("POLAR_PRO_PRICE_ID").unwrap_or_default(),
            polar_api_base: env::var("POLAR_API_BASE")
                .unwrap_or_else(|_| "https://api.polar.sh".to_string()),
            app_url: env::var("APP_URL")
                .unwrap_or_else(|_| "https://fitmentor-ey9.pages.dev".to_string()),
            jwt_secret: env::var("JWT_SECRET").unwrap_or_default(),
            jwt_ttl_days: env::var("JWT_TTL_DAYS")
                .ok()
                .and_then(|value| value.parse().ok())
                .unwrap_or(30),
            google_client_ids,
            google_client_secret: env::var("GOOGLE_CLIENT_SECRET").unwrap_or_default(),
            google_web_client_id: google_web_client_id.trim().to_string(),
            google_web_client_secret: env::var("GOOGLE_WEB_CLIENT_SECRET").unwrap_or_default(),
            google_web_redirect_uri: env::var("GOOGLE_WEB_REDIRECT_URI").unwrap_or_else(|_| {
                "https://vfvwjpw567ghnqwknc2m74thx40jmpiw.lambda-url.ap-south-1.on.aws/v1/auth/google/callback"
                    .to_string()
            }),
            google_tokeninfo_url: env::var("GOOGLE_TOKENINFO_URL")
                .unwrap_or_else(|_| "https://oauth2.googleapis.com/tokeninfo".to_string()),
            r2_bucket: env::var("R2_BUCKET").unwrap_or_default(),
            r2_access_key_id: env::var("R2_ACCESS_KEY_ID").unwrap_or_default(),
            r2_secret_access_key: env::var("R2_SECRET_ACCESS_KEY").unwrap_or_default(),
            r2_region: env::var("R2_REGION").unwrap_or_else(|_| "auto".to_string()),
            r2_host: env::var("R2_HOST").unwrap_or_default(),
        })
    }
}
