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
//! Chats are named `<chat id>@telegram` (a person), `@telegram.group` or
//! `@telegram.channel`; a message's id is TDLib's, and a sender is
//! `<user id>@telegram`, which is also that person's chat.
//!
//! Builds without the `telegram` feature still know Telegram accounts: their
//! backend reports that this build cannot open them.

#[cfg(feature = "telegram")]
mod worker;

use crate::backend::{Command, Event, Waker};
use crate::paths::AccountDirs;

/// The server part of a person's chat id.
pub const PERSON: &str = "telegram";
/// The server part of a group's chat id.
pub const GROUP: &str = "telegram.group";
/// The server part of a channel's chat id.
pub const CHANNEL: &str = "telegram.channel";

/// Whether `id` names a Telegram chat or person.
pub fn is_telegram_chat(id: &str) -> bool {
    matches!(id.rsplit_once('@'), Some((_, PERSON | GROUP | CHANNEL)))
}

/// TDLib's number behind a Telegram chat or person id.
pub fn chat_number(id: &str) -> Option<i64> {
    let (number, server) = id.rsplit_once('@')?;
    if matches!(server, PERSON | GROUP | CHANNEL) {
        number.parse().ok()
    } else {
        None
    }
}

/// The API id and hash this build was made with (from my.telegram.org),
/// baked in from the build environment; `None` when the build had none.
pub fn credentials() -> Option<(i32, &'static str)> {
    let id = option_env!("RUANGIN_TELEGRAM_API_ID")?
        .trim()
        .parse()
        .ok()?;
    let hash = option_env!("RUANGIN_TELEGRAM_API_HASH")?.trim();
    (!hash.is_empty()).then_some((id, hash))
}

/// A Telegram cloud password on its way to TDLib. It is never printed and
/// its memory is wiped when it goes.
#[derive(Clone, PartialEq)]
pub struct Password(String);

impl Password {
    pub fn new(text: String) -> Self {
        Self(text)
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Password {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Password(…)")
    }
}

impl Drop for Password {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.0);
    }
}

/// Runs one Telegram account until it is shut down or removed.
pub async fn run(
    dirs: AccountDirs,
    events: std::sync::mpsc::Sender<Event>,
    commands: tokio::sync::mpsc::UnboundedReceiver<Command>,
    waker: Waker,
) {
    #[cfg(feature = "telegram")]
    worker::run(dirs, events, commands, waker).await;
    #[cfg(not(feature = "telegram"))]
    unsupported(dirs, events, commands, waker).await;
}

/// A build without TDLib: the account stays, says why it cannot open, and
/// can still be removed.
#[cfg(not(feature = "telegram"))]
async fn unsupported(
    _dirs: AccountDirs,
    events: std::sync::mpsc::Sender<Event>,
    mut commands: tokio::sync::mpsc::UnboundedReceiver<Command>,
    waker: Waker,
) {
    let emit = |event| {
        let _ = events.send(event);
        waker.wake();
    };
    emit(Event::Link(crate::backend::LinkStatus::Failed(
        "This build of Ruangin cannot open Telegram accounts.".into(),
    )));
    while let Some(command) = commands.recv().await {
        let Some(command) = crate::backend::updating::handle(command, &events, &waker) else {
            continue;
        };
        match command {
            Command::Shutdown => return,
            Command::RemoveAccount => {
                emit(Event::AccountRemoved);
                return;
            }
            _ => {}
        }
    }
}

/// Telegram's voice waveform, 5-bit values packed low bit first, as the
/// app's 0–100 bars.
pub fn unpack_waveform(packed: &[u8]) -> Vec<u8> {
    let count = packed.len() * 8 / 5;
    (0..count)
        .map(|index| {
            let bit = index * 5;
            let byte = bit / 8;
            let shift = bit % 8;
            let mut value = u16::from(packed[byte]) >> shift;
            if shift > 3
                && let Some(next) = packed.get(byte + 1)
            {
                value |= u16::from(*next) << (8 - shift);
            }
            ((value & 0x1f) as u32 * 100 / 31) as u8
        })
        .collect()
}

/// The app's 0–100 bars as Telegram's packed 5-bit waveform.
pub fn pack_waveform(bars: &[u8]) -> Vec<u8> {
    let mut packed = vec![0u8; (bars.len() * 5).div_ceil(8)];
    for (index, bar) in bars.iter().enumerate() {
        let value = (u32::from((*bar).min(100)) * 31 / 100) as u16;
        let bit = index * 5;
        let byte = bit / 8;
        let shift = bit % 8;
        let shifted = value << shift;
        packed[byte] |= shifted as u8;
        if let Some(next) = packed.get_mut(byte + 1) {
            *next |= (shifted >> 8) as u8;
        }
    }
    packed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn telegram_ids_name_their_number() {
        assert!(is_telegram_chat("42@telegram"));
        assert!(is_telegram_chat("-100123@telegram.channel"));
        assert!(!is_telegram_chat("42@s.whatsapp.net"));
        assert_eq!(chat_number("-4567@telegram.group"), Some(-4567));
        assert_eq!(chat_number("42@s.whatsapp.net"), None);
    }

    #[test]
    fn waveform_survives_packing() {
        let bars: Vec<u8> = (0..64).map(|index| (index * 37 % 101) as u8).collect();
        let packed = pack_waveform(&bars);
        assert_eq!(packed.len(), 40);
        let unpacked = unpack_waveform(&packed);
        assert_eq!(unpacked.len(), 64);
        for (before, after) in bars.iter().zip(&unpacked) {
            // Five bits keep a bar within one step of 100/31.
            assert!(before.abs_diff(*after) <= 4, "{before} became {after}");
        }
    }

    #[test]
    fn passwords_never_print() {
        let password = Password::new("hunter2".into());
        assert_eq!(format!("{password:?}"), "Password(…)");
        assert_eq!(password.expose(), "hunter2");
    }

    /// TDLib is linked and starts: a client id is handed out without any
    /// network or credentials.
    #[cfg(feature = "telegram")]
    #[test]
    fn tdlib_links_and_creates_a_client() {
        assert!(tdlib_rs::create_client() > 0);
    }
}
