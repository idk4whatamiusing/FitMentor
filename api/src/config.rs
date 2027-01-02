//! Runtime configuration from Lambda environment variables.

use std::env;

#[derive(Clone, Debug)]
pub struct Config {
    pub dynamodb_table: String,
    pub api_shared_secret: String,
    pub ai_shared_secret: String,
    pub ai_worker_url: String,
    pub ai_vision_url: String,
    pub ai_asr_url: String,
    /// Route image/audio extraction to the main (Omni) inference Lambda
    /// instead of the dedicated vision/ASR Lambdas. Only enable once the
    /// main Lambda actually runs the multimodal model.
    pub ai_main_multimodal: bool,
    pub polar_access_token: String,
    pub polar_webhook_secret: String,
    pub polar_premium_product_id: String,
    pub polar_premium_price_id: String,
    pub polar_pro_product_id: String,
    pub polar_pro_price_id: String,
    pub polar_unlimited_product_id: String,
    pub polar_unlimited_price_id: String,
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
    pub media_bucket: String,
    pub media_region: String,
    /// Owner allowlist for /v1/admin endpoints (emails, lowercase).
    pub admin_emails: Vec<String>,
    /// Owner allowlist by auth subject id.
    pub admin_user_ids: Vec<String>,
    pub resend_api_key: String,
    pub email_from: String,
    pub admin_username: String,
    pub admin_password_hash: String,
    pub admin_totp_secret: String,
    /// Moderator allowlist (emails, lowercase) — staff below owner.
    pub admin_mod_emails: Vec<String>,
    pub admin_mod_user_ids: Vec<String>,
    /// Estimated AWS cost per AI action in INR, for admin cost reporting.
    pub ai_cost_per_action_inr: f64,
    /// Global monthly AI-action budget used for admin headroom reporting.
    pub global_ai_budget_month: i64,
}

fn parse_flag(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "true" | "1" | "yes"
    )
}

fn env_flag(name: &str) -> bool {
    env::var(name).is_ok_and(|value| parse_flag(&value))
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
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
        let ai_vision_url = env::var("AI_VISION_URL").unwrap_or_default();
        let ai_asr_url = env::var("AI_ASR_URL").unwrap_or_default();
        let api_shared_secret = env::var("API_SHARED_SECRET").unwrap_or_default();
        Ok(Self {
            dynamodb_table: env::var("DYNAMODB_TABLE").unwrap_or_default(),
            // Dedicated inference key; never fall back to the app's API secret.
            ai_shared_secret: env::var("AI_SHARED_SECRET").unwrap_or_default(),
            api_shared_secret,
            ai_worker_url,
            ai_vision_url,
            ai_asr_url,
            ai_main_multimodal: env_flag("AI_MAIN_MULTIMODAL"),
            polar_access_token: env::var("POLAR_ACCESS_TOKEN").unwrap_or_default(),
            polar_webhook_secret: env::var("POLAR_WEBHOOK_SECRET").unwrap_or_default(),
            polar_premium_product_id: env::var("POLAR_PREMIUM_PRODUCT_ID").unwrap_or_default(),
            polar_premium_price_id: env::var("POLAR_PREMIUM_PRICE_ID").unwrap_or_default(),
            polar_pro_product_id: env::var("POLAR_PRO_PRODUCT_ID").unwrap_or_default(),
            polar_pro_price_id: env::var("POLAR_PRO_PRICE_ID").unwrap_or_default(),
            polar_unlimited_product_id: env::var("POLAR_UNLIMITED_PRODUCT_ID").unwrap_or_default(),
            polar_unlimited_price_id: env::var("POLAR_UNLIMITED_PRICE_ID").unwrap_or_default(),
            polar_api_base: env::var("POLAR_API_BASE")
                .unwrap_or_else(|_| "https://api.polar.sh".to_string()),
            app_url: env::var("APP_URL")
                .unwrap_or_else(|_| "https://app.fitmentor.gt.tc".to_string()),
            jwt_secret: env::var("JWT_SECRET").unwrap_or_default(),
            jwt_ttl_days: env::var("JWT_TTL_DAYS")
                .ok()
                .and_then(|value| value.parse().ok())
                .unwrap_or(30),
            google_client_ids,
            google_client_secret: env::var("GOOGLE_CLIENT_SECRET").unwrap_or_default(),
            google_web_client_id: google_web_client_id.trim().to_string(),
            google_web_client_secret: env::var("GOOGLE_WEB_CLIENT_SECRET").unwrap_or_default(),
            google_web_redirect_uri: env::var("GOOGLE_WEB_REDIRECT_URI")
                .ok()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
                .unwrap_or_default(),
            google_tokeninfo_url: env::var("GOOGLE_TOKENINFO_URL")
                .unwrap_or_else(|_| "https://oauth2.googleapis.com/tokeninfo".to_string()),
            media_bucket: env::var("MEDIA_BUCKET").unwrap_or_default(),
            media_region: env::var("MEDIA_REGION")
                .or_else(|_| env::var("AWS_REGION"))
                .unwrap_or_else(|_| "ap-south-1".to_string()),
            admin_emails: env::var("ADMIN_EMAILS")
                .unwrap_or_default()
                .split(',')
                .map(|v| v.trim().to_ascii_lowercase())
                .filter(|v| !v.is_empty())
                .collect(),
            admin_user_ids: env::var("ADMIN_USER_IDS")
                .unwrap_or_default()
                .split(',')
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
                .collect(),
            resend_api_key: env::var("RESEND_API_KEY").unwrap_or_default(),
            email_from: env::var("EMAIL_FROM")
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| "FitMentor <noreply@app.fitmentor.gt.tc>".to_string()),
            admin_username: env::var("ADMIN_USERNAME")
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| "admin".to_string()),
            admin_password_hash: env::var("ADMIN_PASSWORD_HASH").unwrap_or_default(),
            admin_totp_secret: env::var("ADMIN_TOTP_SECRET").unwrap_or_default(),
            admin_mod_emails: env::var("ADMIN_MOD_EMAILS")
                .unwrap_or_default()
                .split(',')
                .map(|v| v.trim().to_ascii_lowercase())
                .filter(|v| !v.is_empty())
                .collect(),
            admin_mod_user_ids: env::var("ADMIN_MOD_USER_IDS")
                .unwrap_or_default()
                .split(',')
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
                .collect(),
            ai_cost_per_action_inr: env::var("AI_COST_PER_ACTION_INR")
                .ok()
                .and_then(|value| value.trim().parse().ok())
                .unwrap_or(0.15),
            global_ai_budget_month: env::var("ADMIN_GLOBAL_AI_BUDGET_MONTH")
                .ok()
                .and_then(|value| value.trim().parse().ok())
                .unwrap_or(10_000),
        })
    }
}

#[cfg(test)]
impl Config {
    pub(crate) fn test_default() -> Self {
        Self {
            dynamodb_table: "test-table".to_string(),
            api_shared_secret: "test-api-secret".to_string(),
            ai_shared_secret: String::new(),
            ai_worker_url: String::new(),
            ai_vision_url: String::new(),
            ai_asr_url: String::new(),
            ai_main_multimodal: false,
            polar_access_token: String::new(),
            polar_webhook_secret: String::new(),
            polar_premium_product_id: String::new(),
            polar_premium_price_id: String::new(),
            polar_pro_product_id: String::new(),
            polar_pro_price_id: String::new(),
            polar_unlimited_product_id: String::new(),
            polar_unlimited_price_id: String::new(),
            polar_api_base: "https://api.polar.sh".to_string(),
            app_url: "https://app.fitmentor.test".to_string(),
            jwt_secret: "0123456789abcdef0123456789abcdef".to_string(),
            jwt_ttl_days: 30,
            google_client_ids: vec!["test-client".to_string()],
            google_client_secret: String::new(),
            google_web_client_id: "test-client".to_string(),
            google_web_client_secret: String::new(),
            google_web_redirect_uri: "https://app.fitmentor.test/auth/google/callback".to_string(),
            google_tokeninfo_url: "https://oauth2.googleapis.com/tokeninfo".to_string(),
            media_bucket: String::new(),
            media_region: "ap-south-1".to_string(),
            admin_emails: Vec::new(),
            admin_user_ids: Vec::new(),
            resend_api_key: String::new(),
            email_from: "FitMentor <noreply@fitmentor.test>".to_string(),
            admin_username: "admin".to_string(),
            admin_password_hash: String::new(),
            admin_totp_secret: String::new(),
            admin_mod_emails: Vec::new(),
            admin_mod_user_ids: Vec::new(),
            ai_cost_per_action_inr: 0.0,
            global_ai_budget_month: 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::parse_flag;

    #[test]
    fn flags_accept_truthy_spellings_only() {
        assert!(parse_flag("true"));
        assert!(parse_flag(" TRUE "));
        assert!(parse_flag("1"));
        assert!(parse_flag("yes"));
        assert!(!parse_flag("false"));
        assert!(!parse_flag("0"));
        assert!(!parse_flag(""));
        assert!(!parse_flag("yep"));
    }
}
