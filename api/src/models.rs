//! Row types. Field values mirror the stored JSON payloads.

use serde::Deserialize;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct StoredCredential {
    pub x: Vec<u8>,
    pub y: Vec<u8>,
    pub counter: u32,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct StoredPasskey {
    pub id: String,
    pub name: String,
    pub credential: StoredCredential,
    pub created_at: String,
    #[serde(default)]
    pub last_used_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UserRow {
    pub id: String,
    pub cf_access_sub: String,
    pub email: String,
    pub name: Option<String>,
    pub created_at: String,
    /// "real" for customers; "team"/"demo" for official/demo accounts.
    /// Excluded from user metrics. Absent on rows created before this field.
    #[serde(default)]
    pub account_kind: Option<String>,
    /// Argon2id PHC string. Never serialized by `to_json`.
    #[serde(default)]
    pub password_hash: Option<String>,
    #[serde(default)]
    pub email_verified: Option<bool>,
    #[serde(default)]
    pub signup_source: Option<String>,
    #[serde(default)]
    pub signup_ref: Option<String>,
    #[serde(default)]
    pub verified: Option<bool>,
    #[serde(default)]
    pub admin_notes: Option<String>,
    #[serde(default)]
    pub admin_tags: Option<Vec<String>>,
    #[serde(default)]
    pub totp_secret_enc: Option<String>,
    #[serde(default)]
    pub terms_version: Option<String>,
    #[serde(default)]
    pub privacy_version: Option<String>,
    #[serde(default)]
    pub terms_accepted_at: Option<String>,
    #[serde(default)]
    pub privacy_accepted_at: Option<String>,
    #[serde(default)]
    pub totp_enabled: Option<bool>,
    #[serde(default)]
    pub recovery_code_hashes: Option<Vec<String>>,
    #[serde(default)]
    pub passkeys: Option<Vec<StoredPasskey>>,
    /// Bumped when all previously issued JWTs for this account must stop
    /// working (logout, password change/reset).
    #[serde(default)]
    pub token_version: Option<i64>,
}

impl UserRow {
    pub fn token_version(&self) -> i64 {
        self.token_version.unwrap_or(0)
    }
}

#[derive(Debug, Clone, Deserialize, serde::Serialize)]
pub struct ProfileRow {
    pub id: String,
    pub user_id: String,
    pub name: Option<String>,
    pub age: Option<i64>,
    pub gender: Option<String>,
    pub height_cm: Option<i64>,
    pub weight_kg: Option<i64>,
    pub goal: Option<String>,
    pub place: Option<String>,
    pub experience: Option<String>,
    pub diet: Option<String>,
    pub days_per_week: Option<i64>,
    pub budget_per_day: Option<i64>,
    pub health_conditions: Option<String>,
    #[serde(default)]
    pub avatar_key: Option<String>,
    #[serde(default)]
    pub avatar_style: Option<String>,
    #[serde(default)]
    pub avatar_seed: Option<String>,
    #[serde(default)]
    pub avatar_color: Option<String>,
    #[serde(default)]
    pub notification_prefs: Option<serde_json::Value>,
    #[serde(default)]
    pub health_consent_version: Option<String>,
    #[serde(default)]
    pub health_consent_at: Option<String>,
    pub custom_protein_g: Option<i64>,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DailyLogRow {
    pub id: String,
    pub user_id: String,
    pub date: String,
    pub water: i64,
    pub sleep: i64,
    pub steps: i64,
    pub protein_g: i64,
    pub workout_done: i64,
    pub weight_kg: Option<f64>,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SessionRow {
    pub id: String,
    pub user_id: String,
    pub title: String,
    pub messages: String,
    pub created_at: String,
    pub updated_at: String,
}

impl ProfileRow {
    /// health_conditions is stored as a JSON array in TEXT.
    pub fn health_conditions_vec(&self) -> Vec<String> {
        self.health_conditions
            .as_deref()
            .and_then(|s| serde_json::from_str::<Vec<String>>(s).ok())
            .unwrap_or_default()
    }

    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({
            "id": self.id,
            "userId": self.user_id,
            "name": self.name,
            "age": self.age,
            "gender": self.gender,
            "heightCm": self.height_cm,
            "weightKg": self.weight_kg,
            "goal": self.goal,
            "place": self.place,
            "experience": self.experience,
            "diet": self.diet,
            "daysPerWeek": self.days_per_week,
            "budgetPerDay": self.budget_per_day,
            "healthConditions": self.health_conditions_vec(),
            "avatarKey": self.avatar_key,
            "avatarStyle": self.avatar_style,
            "avatarSeed": self.avatar_seed,
            "avatarColor": self.avatar_color,
            "notificationPrefs": self.notification_prefs,
            "healthConsentVersion": self.health_consent_version,
            "healthConsentAt": self.health_consent_at,
            "customProteinG": self.custom_protein_g,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
        })
    }
}

impl UserRow {
    /// Matches the existing API response shape (snake_case `created_at`).
    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({
            "id": self.id,
            "email": self.email,
            "name": self.name,
            "created_at": self.created_at,
            "account_kind": self.account_kind.as_deref().unwrap_or("real"),
            "totpEnabled": self.totp_enabled.unwrap_or(false),
        })
    }
}

impl DailyLogRow {
    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({
            "id": self.id,
            "userId": self.user_id,
            "date": self.date,
            "water": self.water,
            "sleep": self.sleep,
            "steps": self.steps,
            "proteinG": self.protein_g,
            "workoutDone": self.workout_done != 0,
            "weightKg": self.weight_kg,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
        })
    }
}
