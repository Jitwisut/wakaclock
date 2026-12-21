use crate::infrastructure::postgres::PostgresClient;
use anyhow::{Context, Result};

/// Signups need durable storage, so a missing Postgres connection is an error.
pub async fn signup(
    postgres: Option<&PostgresClient>,
    email: &str,
    interest: &str,
    locale: &str,
    source_page: &str,
) -> Result<()> {
    let postgres = postgres.context("early access signups require Postgres")?;
    crate::repository::early_access::insert_signup(postgres, email, interest, locale, source_page)
        .await
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn signup_without_postgres_is_an_error() {
        let result = super::signup(None, "demo@example.com", "solo", "en", "/").await;
        assert!(result.is_err());
    }
}
