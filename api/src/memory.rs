//! Long-term coach memory.
//!
//! Three layers, each covering what the others miss:
//!
//! 1. `coach_facts` — durable, self-contained facts (injuries, diet, schedule).
//!    Always injected, so they never depend on retrieval luck.
//! 2. `coach_summaries` — one rolling summary per session, with the most recent
//!    earlier sessions available for context.
//! 3. Bounded keyword recall over `chat_messages` for names and numbers.
//!
//! Memory is read-only from the API's perspective now: loading existing facts,
//! summaries and recall stays available, but generation of new summaries or
//! facts through an AI maintenance call is disabled.

use serde_json::Value;

use crate::app::AppState;
use crate::dynamo::user_partition;

fn facts_pk(user_id: &str) -> String {
    user_partition("coach_facts", user_id)
}

fn summaries_pk(user_id: &str) -> String {
    user_partition("coach_summaries", user_id)
}

fn messages_pk(user_id: &str) -> String {
    user_partition("chat_messages", user_id)
}

const FACT_LIMIT: i64 = 50;
const FACT_MAX_CHARS: usize = 240;
const SUMMARY_LIMIT: i64 = 3;
const SUMMARY_MAX_CHARS: usize = 500;
const KEYWORD_LINES: i64 = 4;
const KEYWORD_LIMIT: usize = 6;
const LINE_MAX_CHARS: usize = 400;
const MERGED_LINES_LIMIT: usize = 12;

/// Recent turns are bounded by tokens, not by a fixed message count.
const RECENT_TOKEN_BUDGET: usize = 1_500;
/// Deliberately conservative: overestimates tokens so the prompt stays small.
const CHARS_PER_TOKEN: usize = 3;
const MESSAGE_MAX_CHARS: usize = 1_200;

// Render caps keep the system-prompt memory block small enough for the
// inference service's compact 2,048-token context window.
const RENDER_SUMMARY_CHARS: usize = 160;
const RENDER_SUMMARIES: usize = 1;
const RENDER_SUMMARY_LINE_CHARS: usize = 140;
const RENDER_LINES: usize = 3;
const RENDER_LINE_CHARS: usize = 120;
const RENDER_FACTS: usize = 4;
const RENDER_FACT_CHARS: usize = 100;

#[derive(Default)]
pub struct Memory {
    pub facts: Vec<String>,
    pub current_summary: Option<String>,
    pub summaries: Vec<String>,
    pub lines: Vec<(String, String)>,
}

fn trim(value: &str, max_chars: usize) -> String {
    let mut out: String = value.trim().chars().take(max_chars).collect();
    if value.trim().chars().count() > max_chars {
        out.push('…');
    }
    out
}

async fn load_facts(state: &AppState, user_id: &str) -> Vec<String> {
    let Ok(mut rows) = state.dynamo.query(&facts_pk(user_id)).await else {
        return Vec::new();
    };
    rows.retain(|row| {
        row.payload["user_id"].as_str() == Some(user_id)
            && row.payload["active"].as_bool().unwrap_or(true)
    });
    rows.sort_by(|a, b| {
        b.payload["updated_at"]
            .as_str()
            .cmp(&a.payload["updated_at"].as_str())
    });
    rows.into_iter()
        .take(FACT_LIMIT as usize)
        .filter_map(|row| {
            row.payload["fact"]
                .as_str()
                .map(|value| trim(value, FACT_MAX_CHARS))
        })
        .collect()
}

async fn load_current_summary(state: &AppState, user_id: &str, session_id: &str) -> Option<String> {
    let row = state
        .dynamo
        .get(
            &summaries_pk(user_id),
            &crate::dynamo::DynamoStore::key_for_id(session_id),
        )
        .await
        .ok()??;
    (row.payload["user_id"].as_str() == Some(user_id))
        .then(|| row.payload["summary"].as_str().map(str::to_owned))
        .flatten()
}

async fn load_other_summaries(state: &AppState, user_id: &str, session_id: &str) -> Vec<String> {
    let Ok(mut rows) = state.dynamo.query(&summaries_pk(user_id)).await else {
        return Vec::new();
    };
    rows.retain(|row| {
        row.payload["user_id"].as_str() == Some(user_id)
            && row.payload["session_id"].as_str() != Some(session_id)
    });
    rows.sort_by(|a, b| {
        b.payload["updated_at"]
            .as_str()
            .cmp(&a.payload["updated_at"].as_str())
    });
    rows.into_iter()
        .take(SUMMARY_LIMIT as usize)
        .filter_map(|row| {
            row.payload["summary"]
                .as_str()
                .map(|value| trim(value, SUMMARY_MAX_CHARS))
        })
        .collect()
}

fn keywords(message: &str) -> Vec<String> {
    const STOP: &[&str] = &[
        "about", "after", "again", "also", "always", "and", "another", "anything", "are", "around",
        "back", "been", "before", "being", "best", "better", "between", "both", "but", "came",
        "can", "cannot", "could", "day", "days", "did", "does", "doing", "done", "dont", "down",
        "each", "even", "every", "feel", "from", "get", "gets", "give", "going", "good", "got",
        "had", "has", "have", "help", "her", "here", "him", "his", "how", "into", "its", "just",
        "keep", "know", "last", "less", "like", "long", "look", "made", "make", "many", "more",
        "most", "much", "must", "need", "never", "next", "not", "now", "off", "once", "one",
        "only", "other", "our", "out", "over", "please", "really", "right", "said", "same", "say",
        "see", "she", "should", "since", "some", "still", "such", "take", "tell", "than", "that",
        "the", "their", "them", "then", "there", "these", "they", "thing", "think", "this",
        "those", "through", "time", "today", "too", "under", "until", "use", "used", "very",
        "want", "was", "way", "well", "were", "what", "when", "where", "which", "while", "who",
        "why", "will", "with", "without", "work", "would", "your", "youre", "yours",
    ];

    let mut out: Vec<String> = Vec::new();
    for token in message.split(|c: char| !c.is_alphanumeric()) {
        let token = token.to_lowercase();
        let numeric = token.chars().all(|c| c.is_ascii_digit());
        if numeric {
            if token.len() < 2 {
                continue;
            }
        } else if token.len() < 4 || STOP.contains(&token.as_str()) {
            continue;
        }
        if token.len() > 30 || out.iter().any(|item| item == &token) {
            continue;
        }
        out.push(token);
        if out.len() >= KEYWORD_LIMIT {
            break;
        }
    }
    out
}

async fn load_keyword_lines(
    state: &AppState,
    user_id: &str,
    session_id: &str,
    message: &str,
) -> Vec<(String, String)> {
    let Ok(mut rows) = state.dynamo.query(&messages_pk(user_id)).await else {
        return Vec::new();
    };
    rows.retain(|row| {
        row.payload["user_id"].as_str() == Some(user_id)
            && row.payload["session_id"].as_str() != Some(session_id)
    });
    rows.sort_by(|a, b| b.payload["seq"].as_i64().cmp(&a.payload["seq"].as_i64()));
    let mut out = Vec::new();
    for keyword in keywords(message) {
        for row in rows
            .iter()
            .filter(|row| {
                row.payload["content"]
                    .as_str()
                    .is_some_and(|content| content.to_lowercase().contains(&keyword))
            })
            .take(KEYWORD_LINES as usize)
        {
            let pair = (
                row.payload["role"].as_str().unwrap_or("user").to_string(),
                row.payload["content"].as_str().unwrap_or("").to_string(),
            );
            if !out.contains(&pair) {
                out.push(pair);
            }
        }
        if out.len() >= MERGED_LINES_LIMIT {
            break;
        }
    }
    out
}

fn merge_lines(keyword_lines: Vec<(String, String)>) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for (role, content) in keyword_lines {
        if out
            .iter()
            .any(|(existing_role, existing)| existing_role == &role && existing == &content)
        {
            continue;
        }
        out.push((role, trim(&content, LINE_MAX_CHARS)));
        if out.len() >= MERGED_LINES_LIMIT {
            break;
        }
    }
    out
}

/// Loads bounded memory without an embedding service.
pub async fn load(state: &AppState, user_id: &str, session_id: &str, message: &str) -> Memory {
    let facts = load_facts(state, user_id);
    let current = load_current_summary(state, user_id, session_id);
    let other_summaries = load_other_summaries(state, user_id, session_id);
    let keyword_lines = load_keyword_lines(state, user_id, session_id, message);

    let (facts, current_summary, summaries, keyword_lines) =
        tokio::join!(facts, current, other_summaries, keyword_lines);

    Memory {
        facts,
        current_summary,
        summaries,
        lines: merge_lines(keyword_lines),
    }
}

/// Appends a compact memory block to the coach's system prompt.
pub fn render(memory: &Memory) -> String {
    let mut out = String::new();

    if let Some(summary) = &memory.current_summary {
        out.push_str("\nSummary of this conversation so far:\n");
        out.push_str(&trim(summary, RENDER_SUMMARY_CHARS));
        out.push('\n');
    }

    if !memory.summaries.is_empty() {
        out.push_str("\nEarlier conversations with this user (background only):\n");
        for summary in memory.summaries.iter().take(RENDER_SUMMARIES) {
            out.push_str(&format!("- {}\n", trim(summary, RENDER_SUMMARY_LINE_CHARS)));
        }
    }

    if !memory.lines.is_empty() {
        out.push_str(
            "\nRelevant lines from earlier conversations (most relevant first). \
             Use them only if helpful; never say you looked them up:\n",
        );
        for (role, content) in memory.lines.iter().take(RENDER_LINES) {
            out.push_str(&format!("- {role}: {}\n", trim(content, RENDER_LINE_CHARS)));
        }
    }

    // Facts come last and win every conflict: summaries and old lines can be
    // stale after a user changes their goal, schedule or preferences.
    if !memory.facts.is_empty() {
        out.push_str(
            "\nCurrent durable facts about this user (authoritative). If anything above \
             conflicts with these, ignore the conflicting text above:\n",
        );
        for fact in memory.facts.iter().take(RENDER_FACTS) {
            out.push_str(&format!("- {}\n", trim(fact, RENDER_FACT_CHARS)));
        }
    }

    out
}

/// Newest turns that fit the token budget, oldest first. A single oversized
/// newest message is still included whole; older ones are capped.
pub fn recent_messages(messages: &[Value]) -> Vec<Value> {
    let budget = RECENT_TOKEN_BUDGET * CHARS_PER_TOKEN;
    let mut used = 0usize;
    let mut out: Vec<Value> = Vec::new();

    for message in messages.iter().rev() {
        let content = message.get("content").and_then(Value::as_str).unwrap_or("");
        let length = content.chars().count().min(MESSAGE_MAX_CHARS);
        if !out.is_empty() && used + length > budget {
            break;
        }
        used += length;
        out.push(message.clone());
        if used >= budget {
            break;
        }
    }

    out.reverse();
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keywords_keep_names_and_numbers() {
        let found = keywords("My knee hurts on deep squats. I ate 112g of paneer?");
        assert!(found.contains(&"knee".to_string()));
        assert!(found.contains(&"squats".to_string()));
        assert!(found.contains(&"112g".to_string()));
        assert!(found.contains(&"paneer".to_string()));
        assert!(!found.contains(&"my".to_string()));
        assert!(!found.contains(&"the".to_string()));
    }

    #[test]
    fn recent_messages_respect_the_token_budget() {
        let messages: Vec<Value> = (0..100)
            .map(|index| {
                json!({
                    "role": if index % 2 == 0 { "user" } else { "assistant" },
                    "content": "x".repeat(1_000),
                })
            })
            .collect();

        let kept = recent_messages(&messages);
        assert!(kept.len() < messages.len());
        assert_eq!(kept.last().unwrap(), messages.last().unwrap());

        let chars: usize = kept
            .iter()
            .map(|message| message["content"].as_str().unwrap().len())
            .sum();
        assert!(chars <= RECENT_TOKEN_BUDGET * CHARS_PER_TOKEN + MESSAGE_MAX_CHARS);
    }

    #[test]
    fn render_puts_facts_last() {
        let memory = Memory {
            facts: vec!["Trains at 6 am".to_string()],
            current_summary: Some("Trains in the evening".to_string()),
            summaries: Vec::new(),
            lines: Vec::new(),
        };
        let rendered = render(&memory);
        assert!(
            rendered.find("Trains in the evening").unwrap()
                < rendered.find("Trains at 6 am").unwrap()
        );
        assert!(rendered.contains("authoritative"));
    }
}
