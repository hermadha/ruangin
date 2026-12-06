//! Telegram accounts, beside WhatsApp ones.
//!
//! A Telegram account is an ordinary [`crate::account::Account`] whose
//! backend runs TDLib (Telegram's own client library, through tdlib-rs)
//! instead of whatsapp-rust. It speaks the same [`crate::backend::Command`]s
//! and [`crate::backend::Event`]s, translated to the app's own model types,
//! so the chat list, the conversation, media and notifications are the
//! WhatsApp ones. Commands without a Telegram meaning are ignored.
//!
//! TDLib keeps its own encrypted database and file cache in the account's
//! folders; nothing here stores Telegram messages a second time.
//!
//! Builds without the `telegram` feature still know Telegram accounts: their
//! backend reports that this build cannot open them.

/// The API id and hash this build was made with (from my.telegram.org),
/// baked in from the build environment; `None` when the build had none.
pub fn credentials() -> Option<(i32, &'static str)> {
    let id = option_env!("RUANGIN_TELEGRAM_API_ID")?.trim().parse().ok()?;
    let hash = option_env!("RUANGIN_TELEGRAM_API_HASH")?.trim();
    (!hash.is_empty()).then_some((id, hash))
}

#[cfg(all(test, feature = "telegram"))]
mod tests {
    /// TDLib is linked and starts: a client id is handed out without any
    /// network or credentials.
    #[test]
    fn tdlib_links_and_creates_a_client() {
        assert!(tdlib_rs::create_client() > 0);
    }
}
