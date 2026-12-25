//! What a failed dependency may tell the log, and what it may tell the caller.
//!
//! A handler that answers with `error.to_string()` shows a stranger our SQL and hosts,
//! while the log keeps only "503". These helpers do the opposite: the cause goes to the
//! log and the caller gets a fixed sentence.

const MAX_CAUSE_CHARS: usize = 300;

/// The error chain, shortened to what identifies the fault.
///
/// Database errors can quote the statement, and the ClickHouse client writes bound values
/// into it, so an exception may carry a key hash or a project name. Only its code and
/// name are kept, and only the first line of anything else (PostgreSQL puts the offending
/// row in the `DETAIL` line).
pub fn cause(error: &anyhow::Error) -> String {
    let mut parts: Vec<String> = Vec::new();
    for source in error.chain() {
        let part = redact(&source.to_string());
        // Wrappers often repeat the message of the error they wrap.
        if !part.is_empty() && !parts.iter().any(|seen| seen.contains(&part)) {
            parts.push(part);
        }
    }
    parts.join(": ").chars().take(MAX_CAUSE_CHARS).collect()
}

fn redact(message: &str) -> String {
    let Some(exception) = message.find("DB::Exception") else {
        return message.lines().next().unwrap_or_default().trim().into();
    };
    let code: String = message[..exception]
        .rsplit("Code: ")
        .next()
        .unwrap_or_default()
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    let name = message
        .split(['(', ')'])
        .rfind(|part| part.len() > 3 && part.chars().all(|c| c.is_ascii_uppercase() || c == '_'))
        .unwrap_or("unknown");
    format!("ClickHouse exception {code} {name}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::{anyhow, Context};

    #[test]
    fn a_clickhouse_exception_keeps_its_code_and_loses_the_statement() {
        let error = anyhow!(
            "ClickHouse query error: bad response: Code: 47. DB::Exception: Unknown identifier \
             `x` in scope SELECT user_id FROM users WHERE api_key = 'secret-hash'. \
             (UNKNOWN_IDENTIFIER) (version 24.10.2.80 (official build))"
        );
        assert_eq!(cause(&error), "ClickHouse exception 47 UNKNOWN_IDENTIFIER");
    }

    #[test]
    fn the_chain_names_the_root_cause_without_the_row() {
        let error = Err::<(), _>(anyhow!(
            "db error: ERROR: duplicate key\nDETAIL: Key (email)=(person@example.com)"
        ))
        .context("failed to upsert member")
        .unwrap_err();
        assert_eq!(
            cause(&error),
            "failed to upsert member: db error: ERROR: duplicate key"
        );
    }

    #[test]
    fn a_repeated_message_is_written_once_and_a_long_one_is_cut() {
        let refused = Err::<(), _>(anyhow!("connection refused"))
            .context("query failed: connection refused")
            .unwrap_err();
        assert_eq!(cause(&refused), "query failed: connection refused");
        assert_eq!(cause(&anyhow!("é".repeat(900))).chars().count(), 300);
    }
}
