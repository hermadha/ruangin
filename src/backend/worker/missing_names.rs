//! Names for chats that have none.
//!
//! A person's chat is named from the saved contact, the profile name the
//! sender's messages carry, or the phone number. AI bots (`@bot`) and some
//! business accounts behind a privacy id (`@lid`) send messages with none of
//! these, so their chats read "Unknown". Their names live elsewhere: a
//! business's verified name comes with each of its messages and from a usync
//! query, and a bot's name from its usync bot profile. Once a connection is
//! up and the history has landed, the nameless chats are asked about once,
//! and every name found is filed as that person's profile name.

use super::*;
use whatsapp_rust::usync::{
    UsyncContext, UsyncMode, UsyncOutcome, UsyncProtocol, UsyncProtocolKind, UsyncProtocolResult,
    UsyncQuery, UsyncUser,
};

/// Chats asked about per query, so one connection never sends a burst.
const PER_QUERY: usize = 20;

/// The name a received message carries for its sender: the profile name, or
/// a business's verified name when it sent none.
pub(super) fn sender_name(info: &whatsapp_rust::types::message::MessageInfo) -> Option<String> {
    let present = |name: &str| (!name.trim().is_empty()).then(|| name.trim().to_owned());
    present(&info.push_name).or_else(|| {
        info.verified_name
            .as_ref()
            .and_then(|verified| verified.name.as_deref())
            .and_then(present)
    })
}

impl Worker {
    /// Whether `id` is a person's chat the list could only call by its id.
    pub(super) fn has_no_name(&self, id: &str) -> bool {
        let present = |name: &Option<String>| name.as_deref().is_some_and(|name| !name.is_empty());
        ChatKind::from_id(id) == ChatKind::Direct
            && crate::model::phone_of(id).is_none()
            && !self.is_me(id)
            && self
                .contacts
                .get(id)
                .is_none_or(|contact| !present(&contact.full_name) && !present(&contact.push_name))
    }

    /// Asks the server once per connection for the names of nameless chats.
    pub(super) fn ask_missing_names(&mut self) {
        if self.missing_names_asked || self.syncing || !matches!(self.status, LinkStatus::Connected)
        {
            return;
        }
        let Some(client) = self.client.clone() else {
            return;
        };
        self.missing_names_asked = true;
        let chats = match self.archive.chats() {
            Ok(chats) => chats,
            Err(error) => {
                log::warn!("could not list chats for their names: {error}");
                return;
            }
        };
        // Twenty at a time, and the rest on the next ticks: a person with more
        // nameless chats than one query holds would otherwise never learn the
        // name of the ones past the first twenty, a bot among them.
        let batch: Vec<String> = chats
            .iter()
            .filter(|chat| {
                self.has_no_name(&chat.id) && !self.missing_names_tried.contains(&chat.id)
            })
            .map(|chat| chat.id.clone())
            .take(PER_QUERY)
            .collect();
        self.missing_names_tried.extend(batch.iter().cloned());
        let (bots, others): (Vec<Jid>, Vec<Jid>) = batch
            .iter()
            .filter_map(|id| Self::jid_of(id))
            .partition(|jid| jid.is_bot());
        if bots.is_empty() && others.is_empty() {
            return;
        }
        log::info!(
            "asking for the names of {} nameless chats",
            bots.len() + others.len()
        );
        let commands = self.commands.clone();
        tokio::spawn(async move {
            let mut names = Vec::new();
            if !others.is_empty() {
                match client.contacts().get_user_info(&others).await {
                    Ok(info) => names.extend(info.into_iter().filter_map(|(jid, info)| {
                        let name = info.verified_name?.name?;
                        let name = name.trim();
                        (!name.is_empty()).then(|| (jid.to_non_ad().to_string(), name.to_owned()))
                    })),
                    Err(error) => log::debug!("could not ask for business names: {error:?}"),
                }
            }
            if !bots.is_empty() {
                names.extend(bot_names(&client, bots).await);
            }
            log::info!("the server named {} of those chats", names.len());
            let _ = commands.send(Command::MissingNamesFound(names));
        });
    }

    /// Files the names the server gave for nameless chats.
    pub(super) fn missing_names_found(&mut self, names: Vec<(String, String)>) {
        for (id, name) in names {
            let id = self.canonical_str(&id);
            if self.has_no_name(&id) {
                self.remember_push_name(&id, &name);
            }
        }
        // The next batch, if any chat is still waiting its turn.
        self.missing_names_asked = false;
    }
}

/// The names of AI bots, from their usync bot profiles.
async fn bot_names(client: &Client, bots: Vec<Jid>) -> Vec<(String, String)> {
    let users = bots.into_iter().map(UsyncUser::from_jid).collect();
    let query = match UsyncQuery::new(
        UsyncMode::Query,
        UsyncContext::Interactive,
        vec![UsyncProtocol::BotProfileV1],
        users,
    ) {
        Ok(query) => query,
        Err(error) => {
            log::debug!("could not ask for bot names: {error:?}");
            return Vec::new();
        }
    };
    match client.query_usync(query).await {
        Ok(response) => response
            .users
            .iter()
            .filter_map(|user| {
                let id = user.id.as_ref()?.to_non_ad().to_string();
                let Some(UsyncProtocolResult::Bot(UsyncOutcome::Value(profile))) =
                    user.protocol(UsyncProtocolKind::Bot)
                else {
                    return None;
                };
                let name = profile.name.trim();
                (!name.is_empty()).then(|| (id, name.to_owned()))
            })
            .collect(),
        Err(error) => {
            log::debug!("could not ask for bot names: {error:?}");
            Vec::new()
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_people_without_any_name_are_nameless() {
        let (mut worker, _events, _commands, _wa) = super::super::receipt_tests::worker();
        assert!(worker.has_no_name("42@bot"));
        assert!(worker.has_no_name("77@lid"));
        assert!(
            !worker.has_no_name("393331234567@s.whatsapp.net"),
            "a number names the chat"
        );
        assert!(!worker.has_no_name("1-2@g.us"), "a group has a subject");
        worker.missing_names_asked = true;
        worker.missing_names_found(vec![("42@bot".into(), "Narto".into())]);
        assert!(
            !worker.missing_names_asked,
            "an answer lets the next batch of chats be asked about"
        );
        assert!(!worker.has_no_name("42@bot"));
        assert_eq!(
            worker
                .contacts
                .get("42@bot")
                .and_then(|contact| contact.push_name.as_deref()),
            Some("Narto")
        );
        assert_eq!(worker.chat_name("42@bot", None), "~Narto");
    }
}
