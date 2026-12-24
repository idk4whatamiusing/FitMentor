//! PDF text extraction for coach/vision attachments.
//!
//! The omni model never receives raw PDF bytes: text-layer PDFs are extracted
//! here and the (bounded) excerpt goes into the prompt. Scanned PDFs yield
//! almost no text — callers detect that and ask for page images instead,
//! which the vision model reads directly.

use std::collections::HashSet;

pub const MAX_PDF_PAGES: usize = 20;
pub const MAX_EXTRACTED_CHARS: usize = 12_000;

/// Extract text from the first [`MAX_PDF_PAGES`] pages, capped at
/// [`MAX_EXTRACTED_CHARS`] characters. Returns an empty string for scanned
/// PDFs with no text layer.
pub fn extract_text_capped(bytes: &[u8]) -> Result<String, String> {
    let doc = lopdf::Document::load_mem(bytes).map_err(|error| format!("invalid pdf: {error}"))?;
    let mut pages: Vec<u32> = doc.get_pages().keys().copied().collect();
    pages.sort_unstable();
    pages.truncate(MAX_PDF_PAGES);

    let mut out = String::new();
    // lopdf's whole-document extract can fail on one bad page; fall back to
    // per-page extraction so a single corrupt page does not lose the rest.
    if let Ok(text) = doc.extract_text(&pages) {
        out = text;
    } else {
        for page in &pages {
            if let Ok(text) = doc.extract_text(std::slice::from_ref(page)) {
                out.push_str(&text);
                out.push('\n');
            }
        }
    }

    let cleaned: String = out
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    Ok(truncate_chars(&cleaned, MAX_EXTRACTED_CHARS))
}

/// Pick the parts of `text` most relevant to `query` within `budget_chars`:
/// the opening, plus the highest-overlap lines in original order.
pub fn excerpt_for_query(text: &str, query: &str, budget_chars: usize) -> String {
    if text.chars().count() <= budget_chars {
        return text.to_string();
    }
    let terms: HashSet<String> = query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| word.chars().count() > 2)
        .map(|word| word.to_ascii_lowercase())
        .collect();

    let lines: Vec<&str> = text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .collect();
    let score = |line: &str| -> usize {
        let lower = line.to_ascii_lowercase();
        terms
            .iter()
            .filter(|term| lower.contains(term.as_str()))
            .count()
    };
    let mut ranked: Vec<usize> = (0..lines.len()).collect();
    ranked.sort_by_key(|&i| std::cmp::Reverse(score(lines[i])));

    let head_budget = (budget_chars / 3).min(800);
    let mut picked: Vec<usize> = Vec::new();
    let mut used = 0usize;
    for &i in &ranked {
        if score(lines[i]) == 0 {
            break;
        }
        let len = lines[i].chars().count() + 1;
        if used + len > budget_chars.saturating_sub(head_budget) {
            continue;
        }
        used += len;
        picked.push(i);
    }
    picked.sort_unstable();

    let mut out = String::new();
    let head = truncate_chars(text, head_budget);
    out.push_str(&head);
    if !picked.is_empty() {
        out.push_str("\n[...]\n");
        for &i in &picked {
            out.push_str(lines[i]);
            out.push('\n');
        }
    }
    truncate_chars(&out, budget_chars)
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    text.chars().take(max_chars).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_text_passes_through() {
        assert_eq!(
            excerpt_for_query("hello world", "hello", 100),
            "hello world"
        );
    }

    #[test]
    fn long_text_excerpt_keeps_relevant_lines_within_budget() {
        let mut text = String::from("Introduction to nutrition basics.\n");
        for i in 0..60 {
            text.push_str(&format!(
                "Line {i} about unrelated history and geography facts.\n"
            ));
        }
        text.push_str("Protein target is about 1.6 grams per kg of body weight.\n");
        text.push_str("Drink enough water through the day.\n");

        let excerpt = excerpt_for_query(&text, "how much protein do I need?", 400);
        assert!(
            excerpt.chars().count() <= 400,
            "excerpt over budget: {excerpt}"
        );
        assert!(
            excerpt.to_ascii_lowercase().contains("protein"),
            "missing relevant line: {excerpt}"
        );
        assert!(
            excerpt.starts_with("Introduction"),
            "missing head: {excerpt}"
        );
    }

    #[test]
    fn garbage_bytes_are_rejected() {
        assert!(extract_text_capped(b"not a pdf").is_err());
    }
}
