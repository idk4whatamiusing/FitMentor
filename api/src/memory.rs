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
//! A single maintenance call runs every [`MAINTENANCE_EVERY`] messages and
//! returns both the updated summary and any new facts.

use serde_json::Value;

use crate::app::AppState;
use crate::dynamo::user_partition;
use crate::handlers::planner;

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
const RECENT_TOKEN_BUDGET: usize = 6_000;
/// Deliberately conservative: overestimates tokens so the prompt stays small.
const CHARS_PER_TOKEN: usize = 3;
const MESSAGE_MAX_CHARS: usize = 4_000;

const MAINTENANCE_EVERY: i64 = 8;
const MAINTENANCE_MAX_MESSAGES: i64 = 60;
const MAINTENANCE_MAX_CHARS: usize = 24_000;
const MAINTENANCE_MESSAGE_CHARS: usize = 800;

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
        .filter_map(|row| row.payload["fact"].as_str().map(str::to_owned))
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

/// Appends the memory block to the coach's system prompt.
pub fn render(memory: &Memory) -> String {
    let mut out = String::new();

    if let Some(summary) = &memory.current_summary {
        out.push_str("\nSummary of this conversation so far:\n");
        out.push_str(summary);
        out.push('\n');
    }

    if !memory.summaries.is_empty() {
        out.push_str("\nEarlier conversations with this user (background only):\n");
        for summary in &memory.summaries {
            out.push_str(&format!("- {summary}\n"));
        }
    }

    if !memory.lines.is_empty() {
        out.push_str(
            "\nRelevant lines from earlier conversations (most relevant first). \
             Use them only if helpful; never say you looked them up:\n",
        );
        for (role, content) in &memory.lines {
            out.push_str(&format!("- {role}: {content}\n"));
        }
    }

    // Facts come last and win every conflict: summaries and old lines can be
    // stale after a user changes their goal, schedule or preferences.
    if !memory.facts.is_empty() {
        out.push_str(
            "\nCurrent durable facts about this user (authoritative). If anything above \
             conflicts with these, ignore the conflicting text above:\n",
        );
        for fact in &memory.facts {
            out.push_str(&format!("- {fact}\n"));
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

fn parse_json(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    let trimmed = trimmed.strip_prefix("```json").unwrap_or(trimmed);
    let trimmed = trimmed.strip_prefix("```").unwrap_or(trimmed);
    let trimmed = trimmed.strip_suffix("```").unwrap_or(trimmed).trim();

    if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
        return Some(value);
    }

    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    serde_json::from_str::<Value>(&trimmed[start..=end]).ok()
}

/// Runs maintenance when the session crosses another block of messages.
pub async fn maybe_maintain(state: &AppState, user_id: &str, session_id: &str) {
    let total: i64 = state
        .dynamo
        .query(&messages_pk(user_id))
        .await
        .ok()
        .map(|rows| {
            rows.iter()
                .filter(|row| {
                    row.payload["user_id"].as_str() == Some(user_id)
                        && row.payload["session_id"].as_str() == Some(session_id)
                })
                .count() as i64
        })
        .unwrap_or(0);

    // Turns add two messages, but a failed half-turn can leave an odd count.
    // Treat the first message past a block boundary as the trigger too.
    if total < MAINTENANCE_EVERY || total % MAINTENANCE_EVERY >= 2 {
        return;
    }
    maintain(state, user_id, session_id).await;
}

/// One AI call that refreshes the session summary and extracts new facts.
pub async fn maintain(state: &AppState, user_id: &str, session_id: &str) {
    let existing = state
        .dynamo
        .get(
            &summaries_pk(user_id),
            &crate::dynamo::DynamoStore::key_for_id(session_id),
        )
        .await
        .ok()
        .flatten()
        .filter(|row| row.payload["user_id"].as_str() == Some(user_id))
        .map(|row| {
            (
                row.payload["summary"].as_str().unwrap_or("").to_string(),
                row.payload["covered_until_seq"].as_i64().unwrap_or(0),
            )
        });

    let (previous, covered) = existing.unwrap_or_default();

    let known_facts: Vec<(String, String)> = {
        let mut rows = state
            .dynamo
            .query(&facts_pk(user_id))
            .await
            .unwrap_or_default();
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
                Some((
                    row.payload["id"].as_str()?.to_string(),
                    row.payload["fact"].as_str()?.to_string(),
                ))
            })
            .collect()
    };

    let rows: Vec<(i64, String, String)> = {
        let mut messages = state
            .dynamo
            .query(&messages_pk(user_id))
            .await
            .unwrap_or_default();
        messages.retain(|row| {
            row.payload["user_id"].as_str() == Some(user_id)
                && row.payload["session_id"].as_str() == Some(session_id)
                && (previous.is_empty() || row.payload["seq"].as_i64().unwrap_or(0) > covered)
        });
        messages.sort_by(|a, b| a.payload["seq"].as_i64().cmp(&b.payload["seq"].as_i64()));
        let selected = if previous.is_empty() && messages.len() > MAINTENANCE_MAX_MESSAGES as usize
        {
            messages.split_off(messages.len() - MAINTENANCE_MAX_MESSAGES as usize)
        } else {
            messages
                .into_iter()
                .take(MAINTENANCE_MAX_MESSAGES as usize)
                .collect()
        };
        selected
            .into_iter()
            .filter_map(|row| {
                Some((
                    row.payload["seq"].as_i64()?,
                    row.payload["role"].as_str()?.to_string(),
                    row.payload["content"].as_str()?.to_string(),
                ))
            })
            .collect()
    };

    if rows.is_empty() {
        return;
    }

    let mut transcript = String::new();
    let mut used = 0usize;
    let mut last_seq = covered;
    for (seq, role, content) in &rows {
        let line = format!("{role}: {}\n", trim(content, MAINTENANCE_MESSAGE_CHARS));
        if used + line.chars().count() > MAINTENANCE_MAX_CHARS {
            break;
        }
        used += line.chars().count();
        transcript.push_str(&line);
        last_seq = *seq;
    }

    let system = "You maintain long-term memory for a fitness coach.\n\
        Read the conversation excerpt and reply with JSON only — no prose, no code fences.\n\
        Shape: {\"summary\": \"...\", \"facts\": [\"...\"], \"retire\": [\"f1\"]}\n\
        \n\
        summary: a compact running summary of the whole conversation, at most 120 words. \
        Keep earlier details that still matter; drop small talk and repeated advice. \
        Describe what was discussed and advised; do not restate user attributes that \
        belong in facts (goal, weight, schedule, injuries, preferences).\n\
        \n\
        facts: durable, self-contained facts about the user worth remembering forever. \
        Include only stable things: injuries, medical conditions, food likes and dislikes, \
        schedule, equipment, constraints, preferences. Do NOT repeat profile fields — goal, \
        weight, height, diet style, budget, experience and training days are stored \
        separately and always available. Before adding a fact, check the existing facts \
        list and skip anything already covered, even if worded differently. Only include \
        facts that would change future coaching advice; skip generic statements. Never \
        include one-off questions, daily numbers, or anything you are unsure about. Write \
        each fact as a short third-person sentence (\"Has a left knee injury that flares on \
        deep squats\"). Return at most 5. If there is nothing new, return an empty array.\n\
        \n\
        retire: ids of existing facts that the excerpt clearly contradicts or makes \
        outdated (for example a food they now avoid). When you retire a fact, also put the \
        corrected fact in facts. Only use ids from the existing facts list. Return an empty \
        array otherwise.";

    let known_block = if known_facts.is_empty() {
        "(none)".to_string()
    } else {
        known_facts
            .iter()
            .enumerate()
            .map(|(index, (_, fact))| format!("[f{}] {fact}", index + 1))
            .collect::<Vec<String>>()
            .join("\n")
    };

    let prompt = format!(
        "Existing summary:\n{}\n\nExisting facts:\n{}\n\nConversation excerpt:\n{}",
        if previous.is_empty() {
            "(none)"
        } else {
            previous.as_str()
        },
        known_block,
        transcript
    );

    let Some(raw) = planner::call_ai(state, system, &prompt, 700).await else {
        return;
    };
    let Some(value) = parse_json(&raw) else {
        tracing::warn!(
            bytes = raw.len(),
            "memory: could not parse maintenance JSON"
        );
        return;
    };
    let fact_count = value
        .get("facts")
        .and_then(|item| item.as_array())
        .map(|items| items.len())
        .unwrap_or(0);
    let retire_count = value
        .get("retire")
        .and_then(|item| item.as_array())
        .map(|items| items.len())
        .unwrap_or(0);
    tracing::info!(
        facts = fact_count,
        retired = retire_count,
        "memory: maintenance result"
    );

    let summary = value
        .get("summary")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    if !summary.is_empty() {
        let key = crate::dynamo::DynamoStore::key_for_id(session_id);
        for _ in 0..4 {
            let old = state
                .dynamo
                .get(&summaries_pk(user_id), &key)
                .await
                .ok()
                .flatten();
            let payload = serde_json::json!({
                "session_id": session_id,
                "user_id": user_id,
                "summary": summary,
                "covered_until_seq": last_seq,
                "updated_at": crate::db::now_text(),
            });
            if state
                .dynamo
                .put(
                    &summaries_pk(user_id),
                    &key,
                    &payload,
                    old.as_ref().map(|row| row.raw_payload.as_str()),
                )
                .await
                .is_ok()
            {
                break;
            }
        }
    }

    let retire: Vec<usize> = value
        .get("retire")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .filter_map(|id| {
                    id.trim()
                        .strip_prefix('f')
                        .and_then(|number| number.parse::<usize>().ok())
                })
                .collect()
        })
        .unwrap_or_default();

    for index in retire {
        if let Some((id, _)) = known_facts.get(index.saturating_sub(1)) {
            let key = crate::dynamo::DynamoStore::key_for_id(id);
            if let Ok(Some(old)) = state.dynamo.get(&facts_pk(user_id), &key).await {
                if old.payload["user_id"].as_str() == Some(user_id) {
                    let mut payload = old.payload.clone();
                    payload["active"] = serde_json::json!(false);
                    payload["updated_at"] = serde_json::json!(crate::db::now_text());
                    let _ = state
                        .dynamo
                        .put(&facts_pk(user_id), &key, &payload, Some(&old.raw_payload))
                        .await;
                }
            }
        }
    }

    let new_facts: Vec<String> = value
        .get("facts")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(|fact| trim(fact, FACT_MAX_CHARS))
                .filter(|fact| fact.chars().count() >= 8)
                .take(6)
                .collect()
        })
        .unwrap_or_default();

    if new_facts.is_empty() {
        return;
    }

    for fact in &new_facts {
        let rows = state
            .dynamo
            .query(&facts_pk(user_id))
            .await
            .unwrap_or_default();
        let existing = rows.into_iter().find(|row| {
            row.payload["user_id"].as_str() == Some(user_id)
                && row.payload["active"].as_bool().unwrap_or(true)
                && row.payload["fact"]
                    .as_str()
                    .is_some_and(|value| value.eq_ignore_ascii_case(fact))
        });
        if let Some(old) = existing {
            let mut payload = old.payload.clone();
            payload["updated_at"] = serde_json::json!(crate::db::now_text());
            let _ = state
                .dynamo
                .put(
                    &facts_pk(user_id),
                    &old.key,
                    &payload,
                    Some(&old.raw_payload),
                )
                .await;
        } else {
            let id = uuid::Uuid::new_v4().to_string();
            let now = crate::db::now_text();
            let payload = serde_json::json!({
                "id": id,
                "user_id": user_id,
                "fact": fact,
                "source_session": session_id,
                "active": true,
                "created_at": now,
                "updated_at": now,
            });
            let _ = state
                .dynamo
                .put(
                    &facts_pk(user_id),
                    &crate::dynamo::DynamoStore::key_for_id(&id),
                    &payload,
                    None,
                )
                .await;
        }
    }

    let active: i64 = state
        .dynamo
        .query(&facts_pk(user_id))
        .await
        .ok()
        .map(|rows| {
            rows.iter()
                .filter(|row| {
                    row.payload["user_id"].as_str() == Some(user_id)
                        && row.payload["active"].as_bool().unwrap_or(true)
                })
                .count() as i64
        })
        .unwrap_or(0);

    if active > FACT_LIMIT {
        let excess = active - FACT_LIMIT;
        let mut rows = state
            .dynamo
            .query(&facts_pk(user_id))
            .await
            .unwrap_or_default();
        rows.retain(|row| {
            row.payload["user_id"].as_str() == Some(user_id)
                && row.payload["active"].as_bool().unwrap_or(true)
        });
        rows.sort_by(|a, b| {
            a.payload["updated_at"]
                .as_str()
                .cmp(&b.payload["updated_at"].as_str())
        });
        for old in rows.into_iter().take(excess as usize) {
            let mut payload = old.payload.clone();
            payload["active"] = serde_json::json!(false);
            payload["updated_at"] = serde_json::json!(crate::db::now_text());
            let _ = state
                .dynamo
                .put(
                    &facts_pk(user_id),
                    &old.key,
                    &payload,
                    Some(&old.raw_payload),
                )
                .await;
        }
    }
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
    fn parse_json_handles_code_fences() {
        let value = parse_json("```json\n{\"summary\":\"ok\",\"facts\":[]}\n```").unwrap();
        assert_eq!(value["summary"], "ok");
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
