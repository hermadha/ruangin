//! Statuses: the stories contacts share for a day.
//!
//! WhatsApp files every status under `status@broadcast`; the sender of each
//! row is the person who posted it. That keeps stories out of the chat list,
//! the unread badges and the notifications, and the Status page groups them
//! by sender instead of by chat.

use super::*;

impl Worker {
    /// Files one status without making it a chat: no unread badge, no
    /// notification, no chat row. The Status page reads it back.
    pub(super) fn archive_status(&mut self, message: Message, raw: Option<Vec<u8>>) {
        let existing = self
            .archive
            .message(&message.chat, &message.id)
            .ok()
            .flatten();
        let mut message = message;
        if let Some(existing) = &existing {
            message.content.keep_local_paths(&existing.content);
        }
        if let Err(error) = self.archive.insert_message(&message, raw.as_deref()) {
            log::warn!("could not store a status: {error}");
            return;
        }
        self.emit(Event::Messages {
            chat: message.chat.clone(),
            messages: vec![message],
            older: false,
            complete: false,
        });
    }

    /// Hands the Status page every status still inside its 24 hours, oldest
    /// first, and drops those that have expired.
    pub(super) fn emit_statuses(&mut self) {
        let cutoff = crate::util::now() - crate::model::STATUS_TTL;
        let mut statuses =
            match self
                .archive
                .messages(crate::model::STATUS_CHAT, None, STATUS_LIMIT)
            {
                Ok(statuses) => statuses,
                Err(error) => {
                    log::warn!("could not read statuses: {error}");
                    return;
                }
            };
        for message in &statuses {
            if message.timestamp < cutoff {
                let _ = self.archive.delete_message(&message.chat, &message.id);
            }
        }
        statuses.retain(|message| message.timestamp >= cutoff);
        // A status often arrives without a push name; the contact book names
        // the person for the page.
        for message in &mut statuses {
            if message.sender_name.as_deref().is_none_or(str::is_empty) {
                message.sender_name = Some(self.chat_name(&message.sender, None));
            }
        }
        self.emit(Event::Statuses(statuses));
    }
}

/// What the page asks for at once. A day of stories is far below this.
const STATUS_LIMIT: usize = 500;
