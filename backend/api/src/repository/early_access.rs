use crate::infrastructure::postgres::PostgresClient;
use anyhow::Result;

/// Stores a signup once per email; a repeated address is left unchanged.
pub async fn insert_signup(
    postgres: &PostgresClient,
    email: &str,
    interest: &str,
    locale: &str,
    source_page: &str,
) -> Result<()> {
    postgres.client().execute(
        "INSERT INTO early_access_signups (email, interest, locale, source_page) VALUES ($1, $2, $3, $4) ON CONFLICT (email) DO NOTHING",
        &[&email, &interest, &locale, &source_page],
    ).await?;
    Ok(())
}
