//! A Telegram account's worker: one TDLib client, its updates and the app's
//! commands, on the account's own runtime.
//!
//! TDLib has one receive queue for the whole process, so a thread of its own
//! reads it and hands each update to the worker of the client it names.
//! TDLib answers requests through the same queue; tdlib-rs routes those to
//! the awaiting call.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, mpsc as std_mpsc};
use std::time::Duration;

use base64::Engine as _;
use tdlib_rs::{enums, functions, types};
use tokio::sync::mpsc;

use super::{CHANNEL, GROUP, PERSON, chat_number};
use crate::backend::{Command, Event, LinkStatus, PageKey, Waker};
use crate::model::{
    Chat, ChatActivity, Content, Delivery, Label, LastMessage, Media, MediaState, Message, Quoted,
    Reaction, ReplyTarget,
};
use crate::paths::AccountDirs;

/// Messages per conversation page.
const PAGE: usize = 40;
/// Messages kept per chat for statuses, quotes and downloads.
const KEPT: usize = 2000;
/// A new message older than this is history catching up, not a notification.
const LIVE: i64 = 10 * 60;

type Route = mpsc::UnboundedSender<enums::Update>;

static ROUTES: OnceLock<Mutex<HashMap<i32, Route>>> = OnceLock::new();

fn routes() -> &'static Mutex<HashMap<i32, Route>> {
    static RECEIVER: std::sync::Once = std::sync::Once::new();
    let routes = ROUTES.get_or_init(|| Mutex::new(HashMap::new()));
    RECEIVER.call_once(|| {
        std::thread::Builder::new()
            .name("ruangin-tdlib".into())
            .spawn(receive)
            .expect("unable to start TDLib's receiver");
    });
    routes
}

/// Reads TDLib's queue for as long as the process runs.
fn receive() {
    loop {
        if let Some((update, client)) = tdlib_rs::receive() {
            let route = ROUTES
                .get()
                .and_then(|routes| routes.lock().ok())
                .and_then(|routes| routes.get(&client).cloned());
            if let Some(route) = route {
                let _ = route.send(update);
            }
        }
    }
}

/// A new TDLib client and the updates meant for it.
fn new_client() -> (i32, mpsc::UnboundedReceiver<enums::Update>) {
    let routes = routes();
    let client = tdlib_rs::create_client();
    let (sender, receiver) = mpsc::unbounded_channel();
    if let Ok(mut routes) = routes.lock() {
        routes.insert(client, sender);
    }
    (client, receiver)
}

fn drop_route(client: i32) {
    if let Ok(mut routes) = routes().lock() {
        routes.remove(&client);
    }
}

/// Work finished off the worker's loop.
enum Done {
    File(i32, Result<types::File, String>),
}

/// Who waits for a file.
#[derive(Clone, PartialEq)]
enum Want {
    Media { chat: i64, message: i64 },
    Avatar { id: String, full: bool },
}

/// What the loop does after a step.
enum Next {
    /// The client closed: start a new one (a new login).
    Restart,
    Stop,
}

pub(super) async fn run(
    dirs: AccountDirs,
    events: std_mpsc::Sender<Event>,
    mut commands: mpsc::UnboundedReceiver<Command>,
    waker: Waker,
) {
    let (done_tx, mut done) = mpsc::unbounded_channel();
    let (client, mut updates) = new_client();
    let mut worker = Worker::new(client, dirs, events, waker, done_tx);
    worker.emit(Event::Link(LinkStatus::Starting));
    worker.start().await;
    loop {
        tokio::select! {
            update = updates.recv() => {
                let Some(update) = update else { break };
                worker.update(update).await;
                while let Ok(update) = updates.try_recv() {
                    worker.update(update).await;
                }
            }
            command = commands.recv() => match command {
                None | Some(Command::Shutdown) => {
                    worker.shutdown(&mut updates).await;
                    break;
                }
                Some(command) => worker.command(command).await,
            },
            Some(finished) = done.recv() => worker.finished(finished),
        }
        match worker.next.take() {
            Some(Next::Restart) => {
                drop_route(worker.client);
                let (client, receiver) = new_client();
                updates = receiver;
                worker.reset(client);
                worker.start().await;
            }
            Some(Next::Stop) => break,
            None => {}
        }
        worker.flush();
    }
    drop_route(worker.client);
}

struct Worker {
    client: i32,
    dirs: AccountDirs,
    events: std_mpsc::Sender<Event>,
    waker: Waker,
    done: mpsc::UnboundedSender<Done>,
    next: Option<Next>,
    authorized: bool,
    failed: bool,
    removing: bool,
    connection: LinkStatus,
    password_hint: String,
    password_error: Option<String>,
    me: Option<i64>,
    chats: HashMap<i64, types::Chat>,
    users: HashMap<i64, types::User>,
    supergroups: HashMap<i64, types::Supergroup>,
    folders: Vec<types::ChatFolderInfo>,
    files: HashMap<i32, types::File>,
    messages: HashMap<i64, BTreeMap<i64, types::Message>>,
    wanted: HashMap<i32, Vec<Want>>,
    /// The full chat list is due once the queued updates are read.
    want_list: bool,
    labels_dirty: bool,
    /// Chats the window lists, so a chat that leaves every list leaves it.
    shown: HashSet<i64>,
    dirty: HashSet<i64>,
    open: Option<i64>,
}

impl Worker {
    fn new(
        client: i32,
        dirs: AccountDirs,
        events: std_mpsc::Sender<Event>,
        waker: Waker,
        done: mpsc::UnboundedSender<Done>,
    ) -> Self {
        Self {
            client,
            dirs,
            events,
            waker,
            done,
            next: None,
            authorized: false,
            failed: false,
            removing: false,
            connection: LinkStatus::Connecting,
            password_hint: String::new(),
            password_error: None,
            me: None,
            chats: HashMap::new(),
            users: HashMap::new(),
            supergroups: HashMap::new(),
            folders: Vec::new(),
            files: HashMap::new(),
            messages: HashMap::new(),
            wanted: HashMap::new(),
            want_list: false,
            labels_dirty: false,
            shown: HashSet::new(),
            dirty: HashSet::new(),
            open: None,
        }
    }

    /// Forgets the closed client's account for a new login.
    fn reset(&mut self, client: i32) {
        let dirs = self.dirs.clone();
        let events = self.events.clone();
        let waker = self.waker.clone();
        let done = self.done.clone();
        *self = Self::new(client, dirs, events, waker, done);
    }

    /// The first request, which starts the client's updates.
    async fn start(&mut self) {
        // Errors only: TDLib's debug log would name chats and people.
        let _ = functions::set_log_verbosity_level(1, self.client).await;
    }

    fn emit(&self, event: Event) {
        let _ = self.events.send(event);
        self.waker.wake();
    }

    fn fail(&mut self, message: impl Into<String>) {
        self.failed = true;
        self.emit(Event::Link(LinkStatus::Failed(message.into())));
    }

    async fn shutdown(&mut self, updates: &mut mpsc::UnboundedReceiver<enums::Update>) {
        let _ = tokio::time::timeout(Duration::from_secs(2), functions::close(self.client)).await;
        // TDLib flushes its database before it says it is closed.
        let _ = tokio::time::timeout(Duration::from_secs(3), async {
            while let Some(update) = updates.recv().await {
                if let enums::Update::AuthorizationState(state) = update
                    && matches!(state.authorization_state, enums::AuthorizationState::Closed)
                {
                    break;
                }
            }
        })
        .await;
    }

    // Updates

    async fn update(&mut self, update: enums::Update) {
        match update {
            enums::Update::AuthorizationState(state) => {
                self.authorization(state.authorization_state).await
            }
            enums::Update::ConnectionState(state) => self.connection(state.state),
            enums::Update::NewChat(update) => {
                let id = update.chat.id;
                self.chats.insert(id, update.chat);
                self.dirty.insert(id);
            }
            enums::Update::ChatTitle(update) => self.edit_chat(update.chat_id, |chat| {
                chat.title = update.title;
            }),
            enums::Update::ChatPhoto(update) => self.edit_chat(update.chat_id, |chat| {
                chat.photo = update.photo;
            }),
            enums::Update::ChatLastMessage(update) => self.edit_chat(update.chat_id, |chat| {
                chat.last_message = update.last_message;
                for position in update.positions {
                    place(chat, position);
                }
            }),
            enums::Update::ChatPosition(update) => self.edit_chat(update.chat_id, |chat| {
                place(chat, update.position);
            }),
            enums::Update::ChatReadInbox(update) => self.edit_chat(update.chat_id, |chat| {
                chat.last_read_inbox_message_id = update.last_read_inbox_message_id;
                chat.unread_count = update.unread_count;
            }),
            enums::Update::ChatReadOutbox(update) => {
                let before = self
                    .chats
                    .get(&update.chat_id)
                    .map_or(0, |chat| chat.last_read_outbox_message_id);
                self.edit_chat(update.chat_id, |chat| {
                    chat.last_read_outbox_message_id = update.last_read_outbox_message_id;
                });
                self.read_by_them(update.chat_id, before, update.last_read_outbox_message_id);
            }
            enums::Update::ChatNotificationSettings(update) => {
                self.edit_chat(update.chat_id, |chat| {
                    chat.notification_settings = update.notification_settings;
                })
            }
            enums::Update::ChatIsMarkedAsUnread(update) => self.edit_chat(update.chat_id, |chat| {
                chat.is_marked_as_unread = update.is_marked_as_unread;
            }),
            enums::Update::ChatAddedToList(update) => self.edit_chat(update.chat_id, |chat| {
                if !chat.chat_lists.contains(&update.chat_list) {
                    chat.chat_lists.push(update.chat_list);
                }
            }),
            enums::Update::ChatRemovedFromList(update) => self.edit_chat(update.chat_id, |chat| {
                chat.chat_lists.retain(|list| *list != update.chat_list);
            }),
            enums::Update::ChatFolders(update) => {
                self.folders = update.chat_folders;
                self.labels_dirty = true;
            }
            enums::Update::User(update) => {
                let id = update.user.id;
                self.users.insert(id, update.user);
                // A person's chat has the person's id.
                if self.chats.contains_key(&id) {
                    self.dirty.insert(id);
                }
            }
            enums::Update::Supergroup(update) => {
                let id = update.supergroup.id;
                self.supergroups.insert(id, update.supergroup);
                let chats: Vec<i64> = self
                    .chats
                    .values()
                    .filter(|chat| {
                        matches!(&chat.r#type, enums::ChatType::Supergroup(group) if group.supergroup_id == id)
                    })
                    .map(|chat| chat.id)
                    .collect();
                self.dirty.extend(chats);
            }
            enums::Update::UserStatus(update) => {
                let (online, last_seen) = match update.status {
                    enums::UserStatus::Online(_) => (true, None),
                    enums::UserStatus::Offline(offline) => {
                        (false, Some(i64::from(offline.was_online)))
                    }
                    _ => (false, None),
                };
                self.emit(Event::Presence {
                    id: person(update.user_id),
                    online,
                    last_seen,
                });
            }
            enums::Update::ChatAction(update) => {
                let activity = match update.action {
                    enums::ChatAction::Typing => Some(ChatActivity::Typing),
                    enums::ChatAction::RecordingVoiceNote
                    | enums::ChatAction::RecordingVideoNote => Some(ChatActivity::RecordingAudio),
                    _ => None,
                };
                let (sender, _) = self.sender(&update.sender_id);
                self.emit(Event::Typing {
                    chat: self.chat_ref(update.chat_id),
                    sender,
                    activity,
                });
            }
            enums::Update::File(update) => self.file_changed(update.file),
            enums::Update::NewMessage(update) => self.new_message(update.message),
            enums::Update::MessageSendSucceeded(update) => {
                self.replace(update.old_message_id, update.message)
            }
            enums::Update::MessageSendFailed(update) => {
                log::warn!("a Telegram message was not sent: {}", update.error.code);
                self.replace(update.old_message_id, update.message);
            }
            enums::Update::MessageContent(update) => {
                self.edit_message(update.chat_id, update.message_id, |message| {
                    message.content = update.new_content;
                })
            }
            enums::Update::MessageEdited(update) => {
                self.edit_message(update.chat_id, update.message_id, |message| {
                    message.edit_date = update.edit_date;
                })
            }
            enums::Update::MessageInteractionInfo(update) => {
                self.edit_message(update.chat_id, update.message_id, |message| {
                    message.interaction_info = update.interaction_info;
                })
            }
            enums::Update::DeleteMessages(update) => {
                // Messages TDLib only let go of are still in the chat.
                if update.is_permanent {
                    let chat = self.chat_ref(update.chat_id);
                    for id in update.message_ids {
                        if let Some(messages) = self.messages.get_mut(&update.chat_id) {
                            messages.remove(&id);
                        }
                        self.emit(Event::MessageDeleted {
                            chat: chat.clone(),
                            id: id.to_string(),
                        });
                    }
                }
            }
            _ => {}
        }
    }

    async fn authorization(&mut self, state: enums::AuthorizationState) {
        match state {
            enums::AuthorizationState::WaitTdlibParameters => self.parameters().await,
            enums::AuthorizationState::WaitPhoneNumber => {
                self.emit(Event::Link(LinkStatus::Unlinked {
                    qr: None,
                    pair_code: None,
                    pairing_phone: None,
                }));
                if let Err(error) =
                    functions::request_qr_code_authentication(Vec::new(), self.client).await
                {
                    self.fail(error.message);
                }
            }
            enums::AuthorizationState::WaitOtherDeviceConfirmation(state) => {
                self.emit(Event::Link(LinkStatus::Unlinked {
                    qr: Some(state.link),
                    pair_code: None,
                    pairing_phone: None,
                }));
            }
            enums::AuthorizationState::WaitPassword(state) => {
                self.password_hint = state.password_hint;
                let error = self.password_error.take();
                self.emit(Event::Link(LinkStatus::Password {
                    hint: self.password_hint.clone(),
                    error,
                }));
            }
            enums::AuthorizationState::Ready => self.ready().await,
            enums::AuthorizationState::LoggingOut => {
                self.authorized = false;
                if !self.removing {
                    self.emit(Event::Chats(Vec::new()));
                    self.emit(Event::Link(LinkStatus::LoggedOut));
                }
            }
            enums::AuthorizationState::Closing => {}
            enums::AuthorizationState::Closed => {
                if self.removing {
                    self.emit(Event::AccountRemoved);
                    self.next = Some(Next::Stop);
                } else {
                    self.next = Some(Next::Restart);
                }
            }
            // A phone number login, sign-up or purchase: not through a QR code.
            _ => self.fail("Finish setting up this Telegram account in the Telegram app first."),
        }
    }

    async fn parameters(&mut self) {
        let Some((api_id, api_hash)) = super::credentials() else {
            self.fail("This build of Ruangin was made without a Telegram API key.");
            return;
        };
        let database = self.dirs.state.join("telegram");
        let files = self.dirs.cache.join("telegram");
        if let Err(error) = std::fs::create_dir_all(&files) {
            self.fail(format!("Could not create Telegram's folder: {error}"));
            return;
        }
        // TDLib's database is encrypted with a key kept in the OS keyring,
        // as the WhatsApp archive is.
        let key = match crate::archive::database_key(&database.join("td.binlog")) {
            Ok(key) => base64::engine::general_purpose::STANDARD.encode(key.as_ref()),
            Err(error) => {
                self.fail(format!("{error:#}"));
                return;
            }
        };
        let result = functions::set_tdlib_parameters(
            false,
            path_text(&database),
            path_text(&files),
            key,
            true,
            true,
            true,
            false,
            api_id,
            api_hash.to_owned(),
            "en".into(),
            "Ruangin".into(),
            std::env::consts::OS.into(),
            env!("CARGO_PKG_VERSION").into(),
            self.client,
        )
        .await;
        if let Err(error) = result {
            self.fail(error.message);
        }
    }

    async fn ready(&mut self) {
        self.authorized = true;
        self.failed = false;
        self.emit(Event::Link(self.connection.clone()));
        if let Ok(enums::User::User(user)) = functions::get_me(self.client).await {
            self.me = Some(user.id);
            self.emit(Event::Me {
                id: person(user.id),
                lid: None,
                name: Some(full_name(&user)),
                about: None,
            });
            self.users.insert(user.id, user);
        }
        self.emit(Event::Syncing(true));
        for (list, rounds) in [(enums::ChatList::Main, 3), (enums::ChatList::Archive, 1)] {
            for _ in 0..rounds {
                match functions::load_chats(Some(list.clone()), 100, self.client).await {
                    Ok(()) => {}
                    // Every chat of the list is known.
                    Err(error) if error.code == 404 => break,
                    Err(error) => {
                        log::warn!("Telegram chats did not load: {}", error.code);
                        break;
                    }
                }
            }
        }
        self.emit(Event::Syncing(false));
        self.want_list = true;
        self.labels_dirty = true;
    }

    fn connection(&mut self, state: enums::ConnectionState) {
        let link = match state {
            enums::ConnectionState::Ready | enums::ConnectionState::Updating => {
                LinkStatus::Connected
            }
            enums::ConnectionState::WaitingForNetwork => LinkStatus::Disconnected {
                reason: "Waiting for network".into(),
            },
            enums::ConnectionState::Connecting | enums::ConnectionState::ConnectingToProxy => {
                LinkStatus::Connecting
            }
        };
        self.connection = link.clone();
        if self.authorized {
            self.emit(Event::Syncing(matches!(
                state,
                enums::ConnectionState::Updating
            )));
            self.emit(Event::Link(link));
        }
    }

    fn edit_chat(&mut self, id: i64, edit: impl FnOnce(&mut types::Chat)) {
        if let Some(chat) = self.chats.get_mut(&id) {
            edit(chat);
            self.dirty.insert(id);
        }
    }

    /// Sends what changed: the whole list once, then each changed chat.
    fn flush(&mut self) {
        if !self.authorized {
            return;
        }
        if self.labels_dirty {
            self.labels_dirty = false;
            let labels = self
                .folders
                .iter()
                .enumerate()
                .map(|(index, folder)| Label {
                    id: folder_label(folder.id),
                    name: folder.name.text.text.clone(),
                    color_hex: folder_color(folder.color_id).into(),
                    created_at: index as i64,
                })
                .collect();
            self.emit(Event::Labels(labels));
        }
        if self.want_list {
            self.want_list = false;
            self.dirty.clear();
            let chats: Vec<Chat> = self
                .chats
                .values()
                .filter_map(|chat| self.chat(chat))
                .collect();
            self.shown = chats
                .iter()
                .filter_map(|chat| chat_number(&chat.id))
                .collect();
            self.emit(Event::Chats(chats));
            return;
        }
        if self.shown.is_empty() && self.dirty.is_empty() {
            return;
        }
        for id in std::mem::take(&mut self.dirty) {
            match self.chats.get(&id).and_then(|chat| self.chat(chat)) {
                Some(chat) => {
                    self.shown.insert(id);
                    self.emit(Event::ChatUpdated(Box::new(chat)));
                }
                None => {
                    if self.shown.remove(&id) {
                        self.emit(Event::ChatRemoved {
                            chat: self.chat_ref(id),
                        });
                    }
                }
            }
        }
    }

    // Messages

    fn remember(&mut self, message: types::Message) {
        let messages = self.messages.entry(message.chat_id).or_default();
        messages.insert(message.id, message);
        while messages.len() > KEPT {
            messages.pop_first();
        }
    }

    fn new_message(&mut self, message: types::Message) {
        let chat = self.chat_ref(message.chat_id);
        let incoming = !message.is_outgoing;
        let live = i64::from(message.date) >= crate::util::now() - LIVE;
        let converted = self.message(&message);
        self.remember(message);
        self.emit(Event::Messages {
            chat: chat.clone(),
            messages: vec![converted.clone()],
            older: false,
            complete: false,
        });
        if incoming && live {
            self.emit(Event::Incoming {
                chat,
                message: Box::new(converted),
            });
        }
    }

    /// A sent message's final id replaces the one it had while sending.
    fn replace(&mut self, old: i64, message: types::Message) {
        let chat = message.chat_id;
        if let Some(messages) = self.messages.get_mut(&chat) {
            messages.remove(&old);
        }
        self.emit(Event::MessageDeleted {
            chat: self.chat_ref(chat),
            id: old.to_string(),
        });
        let converted = self.message(&message);
        self.remember(message);
        self.emit(Event::Messages {
            chat: self.chat_ref(chat),
            messages: vec![converted],
            older: false,
            complete: false,
        });
    }

    fn edit_message(&mut self, chat: i64, id: i64, edit: impl FnOnce(&mut types::Message)) {
        let Some(message) = self
            .messages
            .get_mut(&chat)
            .and_then(|messages| messages.get_mut(&id))
        else {
            return;
        };
        edit(message);
        let message = message.clone();
        self.emit(Event::Messages {
            chat: self.chat_ref(chat),
            messages: vec![self.message(&message)],
            older: false,
            complete: false,
        });
    }

    /// Our messages the other side has now read.
    fn read_by_them(&mut self, chat: i64, before: i64, now: i64) {
        if now <= before {
            return;
        }
        let Some(messages) = self.messages.get(&chat) else {
            return;
        };
        let read: Vec<Message> = messages
            .range(before + 1..=now)
            .map(|(_, message)| message)
            .filter(|message| message.is_outgoing)
            .map(|message| self.message(message))
            .collect();
        if !read.is_empty() {
            self.emit(Event::Messages {
                chat: self.chat_ref(chat),
                messages: read,
                older: false,
                complete: false,
            });
        }
    }

    async fn load_chat(&mut self, chat_id: String, before: Option<PageKey>) {
        let Some(chat) = chat_number(&chat_id) else {
            return;
        };
        if before.is_none() && self.open != Some(chat) {
            if let Some(previous) = self.open.replace(chat) {
                let _ = functions::close_chat(previous, self.client).await;
            }
            let _ = functions::open_chat(chat, self.client).await;
        }
        let mut from = before
            .as_ref()
            .and_then(|(_, id)| id.parse().ok())
            .unwrap_or(0);
        let mut found: Vec<types::Message> = Vec::new();
        let mut ended = false;
        // TDLib answers with what it has at hand, often a single message, so
        // a page takes a few asks.
        for _ in 0..6 {
            let limit = (PAGE - found.len()) as i32;
            match functions::get_chat_history(chat, from, 0, limit, false, self.client).await {
                Ok(enums::Messages::Messages(page)) => {
                    let page: Vec<types::Message> = page
                        .messages
                        .into_iter()
                        .flatten()
                        .filter(|message| message.id != from)
                        .collect();
                    let Some(oldest) = page.last() else {
                        ended = true;
                        break;
                    };
                    from = oldest.id;
                    found.extend(page);
                    if found.len() >= PAGE {
                        break;
                    }
                }
                Err(error) => {
                    log::warn!("Telegram history did not load: {}", error.code);
                    break;
                }
            }
        }
        for message in &found {
            self.remember(message.clone());
        }
        let mut messages: Vec<Message> =
            found.iter().map(|message| self.message(message)).collect();
        messages.reverse();
        self.emit(Event::Messages {
            chat: chat_id,
            messages,
            older: before.is_some(),
            complete: ended,
        });
    }

    // Commands

    async fn command(&mut self, command: Command) {
        // Updates belong to the app, not to the account on screen.
        let Some(command) = crate::backend::updating::handle(command, &self.events, &self.waker)
        else {
            return;
        };
        match command {
            Command::LoadChat { chat, before } => self.load_chat(chat, before).await,
            // TDLib's history is the whole history: there is no phone to ask.
            Command::FetchOlder { chat, .. } => self.emit(Event::OlderFetched {
                chat,
                more: false,
                silent: false,
            }),
            Command::MarkRead { chat, .. } => self.mark_read(&chat).await,
            Command::SendText {
                chat,
                text,
                quoting,
                ..
            } => {
                let content =
                    enums::InputMessageContent::InputMessageText(types::InputMessageText {
                        text: formatted(text),
                        link_preview_options: None,
                        clear_draft: true,
                    });
                self.send(&chat, quoting, content).await;
            }
            Command::EditText { chat, id, text, .. } => {
                let (Some(chat), Ok(id)) = (chat_number(&chat), id.parse()) else {
                    return;
                };
                let content =
                    enums::InputMessageContent::InputMessageText(types::InputMessageText {
                        text: formatted(text),
                        link_preview_options: None,
                        clear_draft: false,
                    });
                if let Err(error) =
                    functions::edit_message_text(chat, id, content, self.client).await
                {
                    self.emit(Event::Error(error.message));
                }
            }
            Command::Revoke { chat, id } => self.delete(&chat, &id, true).await,
            Command::DeleteLocal { chat, id } => self.delete(&chat, &id, false).await,
            Command::SendFiles {
                chat,
                paths,
                documents,
                caption,
                quoting,
                ..
            } => {
                let mut caption = caption.filter(|caption| !caption.trim().is_empty());
                for path in paths {
                    let content = file_content(&path, documents, caption.take());
                    self.send(&chat, quoting.clone(), content).await;
                }
            }
            // A picture pasted from the clipboard, or taken with the camera, has no file: it is
            // written out as a PNG and goes as a photo, like a picture chosen from the menu.
            Command::SendImage {
                chat,
                width,
                height,
                rgba,
                caption,
                quoting,
                ..
            } => {
                let caption = caption.filter(|caption| !caption.trim().is_empty());
                self.send_image(&chat, width, height, rgba, caption, quoting)
                    .await;
            }
            Command::SendVoice {
                chat,
                samples,
                quoting,
            } => self.send_voice(&chat, samples, quoting).await,
            Command::React {
                chat,
                message,
                emoji,
            } => self.react(&chat, &message, emoji).await,
            Command::Composing { chat, composing } => {
                if let Some(chat) = chat_number(&chat) {
                    let action = if composing {
                        enums::ChatAction::Typing
                    } else {
                        enums::ChatAction::Cancel
                    };
                    let _ =
                        functions::send_chat_action(chat, None, Some(action), self.client).await;
                }
            }
            Command::Download { chat, message, .. } => self.download(&chat, &message).await,
            Command::FetchAvatar { id, full } => self.avatar(id, full),
            Command::TelegramPassword(password) => {
                let result = functions::check_authentication_password(
                    password.expose().to_owned(),
                    self.client,
                )
                .await;
                if let Err(error) = result {
                    let message = if error.message.contains("PASSWORD_HASH_INVALID") {
                        "That password is not right.".to_owned()
                    } else {
                        error.message
                    };
                    self.emit(Event::Link(LinkStatus::Password {
                        hint: self.password_hint.clone(),
                        error: Some(message),
                    }));
                }
            }
            Command::Reconnect | Command::Relink => {
                if self.failed {
                    self.next = Some(Next::Restart);
                }
            }
            Command::Unlink => {
                if functions::log_out(self.client).await.is_err() {
                    self.next = Some(Next::Restart);
                }
            }
            Command::RemoveAccount => {
                self.removing = true;
                let logged_out =
                    tokio::time::timeout(Duration::from_secs(15), functions::log_out(self.client))
                        .await;
                if !matches!(logged_out, Ok(Ok(()))) {
                    log::warn!("logging a removed Telegram account out did not finish");
                    let _ =
                        tokio::time::timeout(Duration::from_secs(5), functions::close(self.client))
                            .await;
                }
            }
            _ => {}
        }
    }

    async fn send(
        &mut self,
        chat: &str,
        quoting: Option<ReplyTarget>,
        content: enums::InputMessageContent,
    ) {
        let Some(chat) = chat_number(chat) else {
            return;
        };
        let reply_to = quoting
            .and_then(|quote| quote.id.parse().ok())
            .map(|message_id| {
                enums::InputMessageReplyTo::Message(types::InputMessageReplyToMessage {
                    message_id,
                    quote: None,
                    checklist_task_id: 0,
                })
            });
        // The message arrives as an update, first while sending, then sent.
        if let Err(error) =
            functions::send_message(chat, None, reply_to, None, content, self.client).await
        {
            self.emit(Event::Error(error.message));
        }
    }

    async fn send_image(
        &mut self,
        chat: &str,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
        caption: Option<String>,
        quoting: Option<ReplyTarget>,
    ) {
        let folder = self.dirs.cache.join("telegram").join("pasted");
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_millis());
        let path = folder.join(format!("{stamp}.png"));
        let target = path.clone();
        let written = tokio::task::spawn_blocking(move || write_png(&target, width, height, rgba))
            .await
            .unwrap_or_else(|_| Err("The picture could not be prepared.".to_owned()));
        if let Err(error) = written {
            self.emit(Event::Error(error));
            return;
        }
        let content = file_content(&path, false, caption);
        self.send(chat, quoting, content).await;
    }

    async fn send_voice(
        &mut self,
        chat: &str,
        mut samples: Vec<f32>,
        quoting: Option<ReplyTarget>,
    ) {
        crate::voice::normalize(&mut samples);
        let bytes = match crate::voice::encode(&samples) {
            Ok(bytes) => bytes,
            Err(error) => {
                self.emit(Event::Error(error));
                return;
            }
        };
        let folder = self.dirs.cache.join("telegram").join("voice");
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_millis());
        let path = folder.join(format!("{stamp}.ogg"));
        if let Err(error) =
            std::fs::create_dir_all(&folder).and_then(|()| std::fs::write(&path, bytes))
        {
            self.emit(Event::Error(error.to_string()));
            return;
        }
        let duration = (samples.len() / crate::voice::RATE as usize) as i32;
        let waveform = base64::engine::general_purpose::STANDARD
            .encode(super::pack_waveform(&crate::voice::waveform(&samples)));
        let content =
            enums::InputMessageContent::InputMessageVoiceNote(types::InputMessageVoiceNote {
                voice_note: local_file(&path),
                duration,
                waveform,
                caption: None,
                self_destruct_type: None,
            });
        self.send(chat, quoting, content).await;
    }

    async fn delete(&mut self, chat: &str, id: &str, revoke: bool) {
        let (Some(chat), Ok(id)) = (chat_number(chat), id.parse()) else {
            return;
        };
        if let Err(error) = functions::delete_messages(chat, vec![id], revoke, self.client).await {
            self.emit(Event::Error(error.message));
        }
    }

    async fn react(&mut self, chat: &str, message: &str, emoji: String) {
        let (Some(chat), Ok(id)) = (chat_number(chat), message.parse::<i64>()) else {
            return;
        };
        let chosen = self
            .messages
            .get(&chat)
            .and_then(|messages| messages.get(&id))
            .and_then(|message| message.interaction_info.as_ref())
            .and_then(|info| info.reactions.as_ref())
            .and_then(|reactions| {
                reactions
                    .reactions
                    .iter()
                    .find(|reaction| reaction.is_chosen)
                    .map(|reaction| reaction.r#type.clone())
            });
        let result = if emoji.is_empty() {
            match chosen {
                Some(reaction) => {
                    functions::remove_message_reaction(chat, id, reaction, self.client).await
                }
                None => Ok(()),
            }
        } else {
            let reaction = enums::ReactionType::Emoji(types::ReactionTypeEmoji { emoji });
            functions::add_message_reaction(chat, id, reaction, false, true, self.client).await
        };
        if let Err(error) = result {
            self.emit(Event::Error(error.message));
        }
    }

    async fn mark_read(&mut self, chat: &str) {
        let Some(id) = chat_number(chat) else {
            return;
        };
        let Some(chat) = self.chats.get(&id) else {
            return;
        };
        let marked = chat.is_marked_as_unread;
        if let Some(last) = chat.last_message.as_ref().map(|message| message.id) {
            let _ = functions::view_messages(
                id,
                vec![last],
                Some(enums::MessageSource::ChatHistory),
                true,
                self.client,
            )
            .await;
        }
        if marked {
            let _ = functions::toggle_chat_is_marked_as_unread(id, false, self.client).await;
        }
    }

    // Files

    async fn download(&mut self, chat_id: &str, message_id: &str) {
        let (Some(chat), Ok(id)) = (chat_number(chat_id), message_id.parse::<i64>()) else {
            return;
        };
        let cached = self
            .messages
            .get(&chat)
            .and_then(|messages| messages.get(&id))
            .cloned();
        let message = match cached {
            Some(message) => message,
            None => match functions::get_message(chat, id, self.client).await {
                Ok(enums::Message::Message(message)) => {
                    self.remember(message.clone());
                    message
                }
                Err(error) => {
                    self.emit(Event::Media {
                        card: None,
                        chat: chat_id.to_owned(),
                        message: message_id.to_owned(),
                        result: Err(error.message),
                    });
                    return;
                }
            },
        };
        let Some(file) = media_file(&message.content).map(|file| file.id) else {
            return;
        };
        self.fetch(file, Want::Media { chat, message: id });
    }

    fn avatar(&mut self, id: String, full: bool) {
        let photo = chat_number(&id).and_then(|number| {
            let chat = self.chats.get(&number).and_then(|chat| chat.photo.as_ref());
            match chat {
                Some(photo) => Some(if full { photo.big.id } else { photo.small.id }),
                None => self
                    .users
                    .get(&number)
                    .and_then(|user| user.profile_photo.as_ref())
                    .map(|photo| if full { photo.big.id } else { photo.small.id }),
            }
        });
        match photo {
            Some(file) => self.fetch(file, Want::Avatar { id, full }),
            None => self.emit(Event::Avatar {
                id,
                full,
                path: None,
            }),
        }
    }

    /// Downloads a file once, for everyone waiting for it.
    fn fetch(&mut self, file: i32, want: Want) {
        if let Some(path) = self.files.get(&file).and_then(local_path) {
            self.deliver(&want, Ok(path));
            return;
        }
        let waiting = self.wanted.entry(file).or_default();
        let first = waiting.is_empty();
        if !waiting.contains(&want) {
            waiting.push(want);
        }
        if !first {
            return;
        }
        let client = self.client;
        let done = self.done.clone();
        let waker = self.waker.clone();
        tokio::spawn(async move {
            let result = functions::download_file(file, 16, 0, 0, true, client)
                .await
                .map(|enums::File::File(file)| file)
                .map_err(|error| error.message);
            let _ = done.send(Done::File(file, result));
            waker.wake();
        });
    }

    fn finished(&mut self, done: Done) {
        match done {
            Done::File(id, result) => {
                let result = match result {
                    Ok(file) => {
                        let path = local_path(&file);
                        self.files.insert(id, file);
                        path.ok_or_else(|| "The download did not finish.".to_owned())
                    }
                    Err(error) => Err(error),
                };
                for want in self.wanted.remove(&id).unwrap_or_default() {
                    self.deliver(&want, result.clone());
                }
            }
        }
    }

    fn deliver(&self, want: &Want, result: Result<PathBuf, String>) {
        match want {
            Want::Media { chat, message } => self.emit(Event::Media {
                card: None,
                chat: self.chat_ref(*chat),
                message: message.to_string(),
                result,
            }),
            Want::Avatar { id, full } => self.emit(Event::Avatar {
                id: id.clone(),
                full: *full,
                path: result.ok(),
            }),
        }
    }

    fn file_changed(&mut self, file: types::File) {
        let size = file.size.max(file.expected_size);
        if let Some(waiting) = self.wanted.get(&file.id)
            && size > 0
            && !file.local.is_downloading_completed
        {
            let percent = (file.local.downloaded_size * 100 / size).clamp(0, 99) as u8;
            for want in waiting {
                if let Want::Media { chat, message } = want {
                    self.emit(Event::DownloadProgress {
                        chat: self.chat_ref(*chat),
                        message: message.to_string(),
                        percent,
                    });
                }
            }
        }
        self.files.insert(file.id, file);
    }

    // Translation to the app's types

    fn chat_ref(&self, id: i64) -> String {
        let server = match self.chats.get(&id).map(|chat| &chat.r#type) {
            Some(enums::ChatType::Private(_) | enums::ChatType::Secret(_)) => PERSON,
            Some(enums::ChatType::BasicGroup(_)) => GROUP,
            Some(enums::ChatType::Supergroup(group)) if group.is_channel => CHANNEL,
            Some(enums::ChatType::Supergroup(_)) => GROUP,
            None if id > 0 => PERSON,
            None => GROUP,
        };
        format!("{id}@{server}")
    }

    fn sender(&self, sender: &enums::MessageSender) -> (String, Option<String>) {
        match sender {
            enums::MessageSender::User(user) => (
                person(user.user_id),
                self.users.get(&user.user_id).map(full_name),
            ),
            enums::MessageSender::Chat(chat) => (
                self.chat_ref(chat.chat_id),
                self.chats.get(&chat.chat_id).map(|chat| chat.title.clone()),
            ),
        }
    }

    fn is_person(&self, chat: i64) -> bool {
        matches!(
            self.chats.get(&chat).map(|chat| &chat.r#type),
            Some(enums::ChatType::Private(_) | enums::ChatType::Secret(_))
        )
    }

    fn chat(&self, chat: &types::Chat) -> Option<Chat> {
        let main = chat
            .positions
            .iter()
            .find(|position| matches!(position.list, enums::ChatList::Main));
        let archive = chat
            .positions
            .iter()
            .find(|position| matches!(position.list, enums::ChatList::Archive));
        let position = main.or(archive)?;
        let mut converted = Chat::new(self.chat_ref(chat.id), chat.title.clone());
        converted.group_subject_known = true;
        converted.last_activity = chat
            .last_message
            .as_ref()
            .map_or(0, |message| i64::from(message.date));
        converted.unread = chat.unread_count.max(0) as u32;
        converted.marked_unread = chat.is_marked_as_unread;
        converted.archived = main.is_none();
        converted.pinned = position.is_pinned;
        converted.pinned_at = if position.is_pinned {
            position.order
        } else {
            0
        };
        let settings = &chat.notification_settings;
        converted.muted_until =
            (!settings.use_default_mute_for && settings.mute_for > 0).then(|| {
                if settings.mute_for > 366 * 24 * 60 * 60 {
                    0
                } else {
                    crate::util::now() + i64::from(settings.mute_for)
                }
            });
        converted.last = chat
            .last_message
            .as_ref()
            .map(|message| self.last_message(message));
        converted.read_only = match &chat.r#type {
            enums::ChatType::Supergroup(group) if group.is_channel => {
                match self
                    .supergroups
                    .get(&group.supergroup_id)
                    .map(|group| &group.status)
                {
                    Some(enums::ChatMemberStatus::Creator(_)) => false,
                    Some(enums::ChatMemberStatus::Administrator(admin)) => {
                        !admin.rights.can_post_messages
                    }
                    _ => true,
                }
            }
            _ => false,
        };
        converted.labels = chat
            .chat_lists
            .iter()
            .chain(chat.positions.iter().map(|position| &position.list))
            .filter_map(|list| match list {
                enums::ChatList::Folder(folder) => Some(folder_label(folder.chat_folder_id)),
                _ => None,
            })
            .collect();
        converted.labels.sort();
        converted.labels.dedup();
        Some(converted)
    }

    fn last_message(&self, message: &types::Message) -> LastMessage {
        let content = self.content(&message.content);
        let (sender, sender_name) = self.sender(&message.sender_id);
        LastMessage {
            from_me: message.is_outgoing,
            sender,
            sender_name: sender_name.filter(|_| !self.is_person(message.chat_id)),
            summary: content.summary(),
            full: content.full_summary(),
            labelled: content.labelled(),
            status: self.status(message),
        }
    }

    fn status(&self, message: &types::Message) -> Delivery {
        if !message.is_outgoing {
            return Delivery::None;
        }
        match &message.sending_state {
            Some(enums::MessageSendingState::Pending(_)) => Delivery::Pending,
            Some(enums::MessageSendingState::Failed(_)) => Delivery::Failed,
            None => {
                let read = self
                    .chats
                    .get(&message.chat_id)
                    .is_some_and(|chat| message.id <= chat.last_read_outbox_message_id);
                if read { Delivery::Read } else { Delivery::Sent }
            }
        }
    }

    fn message(&self, message: &types::Message) -> Message {
        let (sender, sender_name) = self.sender(&message.sender_id);
        let me = self.me.map(person);
        let reactions = message
            .interaction_info
            .as_ref()
            .and_then(|info| info.reactions.as_ref())
            .map(|reactions| {
                let mut list = Vec::new();
                for reaction in &reactions.reactions {
                    let enums::ReactionType::Emoji(emoji) = &reaction.r#type else {
                        continue;
                    };
                    let mut senders: Vec<String> = reaction
                        .recent_sender_ids
                        .iter()
                        .map(|sender| self.sender(sender).0)
                        .collect();
                    if reaction.is_chosen
                        && let Some(me) = &me
                        && !senders.contains(me)
                    {
                        senders.push(me.clone());
                    }
                    // People Telegram does not name still count.
                    let count = (reaction.total_count.max(0) as usize).min(99);
                    while senders.len() < count {
                        senders.push(String::new());
                    }
                    for sender in senders {
                        list.push(Reaction {
                            from_me: me.as_ref() == Some(&sender),
                            sender,
                            emoji: emoji.emoji.clone(),
                        });
                    }
                }
                list
            })
            .unwrap_or_default();
        Message {
            id: message.id.to_string(),
            chat: self.chat_ref(message.chat_id),
            sender,
            sender_name: sender_name.filter(|_| !self.is_person(message.chat_id)),
            from_me: message.is_outgoing,
            timestamp: i64::from(message.date),
            history_order: None,
            content: self.content(&message.content),
            status: self.status(message),
            delivered_at: None,
            read_at: None,
            quoted: self.quoted(message),
            reactions,
            edited: message.edit_date > 0,
            mentions: Vec::new(),
            forwarded: message.forward_info.is_some(),
            thumbnail: minithumbnail(&message.content),
        }
    }

    fn quoted(&self, message: &types::Message) -> Option<Quoted> {
        let Some(enums::MessageReplyTo::Message(reply)) = &message.reply_to else {
            return None;
        };
        let source = if reply.chat_id == 0 {
            message.chat_id
        } else {
            reply.chat_id
        };
        let original = self
            .messages
            .get(&source)
            .and_then(|messages| messages.get(&reply.message_id));
        let (sender, sender_name, content) = match original {
            Some(original) => {
                let (sender, name) = self.sender(&original.sender_id);
                (sender, name, Some(self.content(&original.content)))
            }
            None => (
                String::new(),
                None,
                reply.content.as_ref().map(|content| self.content(content)),
            ),
        };
        let quote = reply.quote.as_ref().map(|quote| quote.text.text.clone());
        let labelled = quote.is_none() && content.as_ref().is_some_and(Content::labelled);
        let summary = quote
            .or_else(|| content.as_ref().map(Content::summary))
            .unwrap_or_default();
        Some(Quoted {
            chat: (source != message.chat_id).then(|| self.chat_ref(source)),
            id: reply.message_id.to_string(),
            sender,
            sender_name,
            summary,
            labelled: Some(labelled),
            mentions: Vec::new(),
        })
    }

    fn media(&self, file: &types::File, mime: &str, width: i32, height: i32) -> Media {
        let file = self.files.get(&file.id).unwrap_or(file);
        Media {
            mime: mime.to_owned(),
            size: file.size.max(file.expected_size).max(0) as u64,
            width: (width > 0).then_some(width as u32),
            height: (height > 0).then_some(height as u32),
            album: None,
            path: local_path(file),
            state: MediaState::Idle,
        }
    }

    fn content(&self, content: &enums::MessageContent) -> Content {
        use enums::MessageContent as C;
        match content {
            C::MessageText(text) => Content::Text {
                text: text.text.text.clone(),
                preview: None,
            },
            C::MessagePhoto(photo) => match best_size(&photo.photo) {
                Some(size) => Content::Image {
                    caption: caption(&photo.caption),
                    media: self.media(&size.photo, "image/jpeg", size.width, size.height),
                    motion: None,
                },
                None => unsupported("photo"),
            },
            C::MessageVideo(video) => Content::Video {
                caption: caption(&video.caption),
                media: self.media(
                    &video.video.video,
                    &video.video.mime_type,
                    video.video.width,
                    video.video.height,
                ),
                seconds: Some(video.video.duration.max(0) as u32),
                gif: false,
                note: false,
            },
            C::MessageAnimation(animation) => Content::Video {
                caption: caption(&animation.caption),
                media: self.media(
                    &animation.animation.animation,
                    &animation.animation.mime_type,
                    animation.animation.width,
                    animation.animation.height,
                ),
                seconds: Some(animation.animation.duration.max(0) as u32),
                gif: true,
                note: false,
            },
            C::MessageVideoNote(note) => Content::Video {
                caption: None,
                media: self.media(
                    &note.video_note.video,
                    "video/mp4",
                    note.video_note.length,
                    note.video_note.length,
                ),
                seconds: Some(note.video_note.duration.max(0) as u32),
                gif: false,
                note: true,
            },
            C::MessageVoiceNote(voice) => Content::Audio {
                media: self.media(&voice.voice_note.voice, &voice.voice_note.mime_type, 0, 0),
                seconds: Some(voice.voice_note.duration.max(0) as u32),
                voice_note: true,
                waveform: base64::engine::general_purpose::STANDARD
                    .decode(&voice.voice_note.waveform)
                    .map(|packed| super::unpack_waveform(&packed))
                    .unwrap_or_default(),
            },
            C::MessageAudio(audio) => Content::Audio {
                media: self.media(&audio.audio.audio, &audio.audio.mime_type, 0, 0),
                seconds: Some(audio.audio.duration.max(0) as u32),
                voice_note: false,
                waveform: Vec::new(),
            },
            C::MessageDocument(document) => Content::Document {
                media: self.media(
                    &document.document.document,
                    &document.document.mime_type,
                    0,
                    0,
                ),
                file_name: document.document.file_name.clone(),
                caption: caption(&document.caption),
                pages: None,
            },
            C::MessageSticker(sticker) => match sticker_file(&sticker.sticker) {
                Some(file) => Content::Sticker {
                    media: self.media(
                        file,
                        "image/webp",
                        sticker.sticker.width,
                        sticker.sticker.height,
                    ),
                    animated: false,
                },
                None => unsupported("animated sticker"),
            },
            C::MessageLocation(location) => Content::Location {
                latitude: location.location.latitude,
                longitude: location.location.longitude,
                name: None,
                address: None,
            },
            C::MessageContact(contact) => Content::Contact {
                display_name: format!(
                    "{} {}",
                    contact.contact.first_name, contact.contact.last_name
                )
                .trim()
                .to_owned(),
                vcard: contact.contact.vcard.clone(),
            },
            C::MessagePoll(_) => unsupported("poll"),
            _ => unsupported("Telegram"),
        }
    }
}

/// Puts a chat at its place in one list, or takes it off a list it left.
fn place(chat: &mut types::Chat, position: types::ChatPosition) {
    chat.positions.retain(|known| known.list != position.list);
    if position.order != 0 {
        chat.positions.push(position);
    }
}

fn person(id: i64) -> String {
    format!("{id}@{PERSON}")
}

fn full_name(user: &types::User) -> String {
    let name = format!("{} {}", user.first_name, user.last_name);
    let name = name.trim();
    if name.is_empty() {
        user.phone_number.clone()
    } else {
        name.to_owned()
    }
}

fn folder_label(id: i32) -> String {
    format!("tgf{id}")
}

/// Telegram's folder colours, close to its own palette.
fn folder_color(id: i32) -> &'static str {
    const COLORS: [&str; 7] = [
        "#e17076", "#faa774", "#a695e7", "#7bc862", "#6ec9cb", "#65aadd", "#ee7aae",
    ];
    COLORS[id.rem_euclid(COLORS.len() as i32) as usize]
}

fn path_text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn local_path(file: &types::File) -> Option<PathBuf> {
    (file.local.is_downloading_completed && !file.local.path.is_empty())
        .then(|| PathBuf::from(&file.local.path))
}

fn local_file(path: &Path) -> enums::InputFile {
    enums::InputFile::Local(types::InputFileLocal {
        path: path_text(path),
    })
}

fn formatted(text: String) -> types::FormattedText {
    types::FormattedText {
        text,
        entities: Vec::new(),
    }
}

fn caption(text: &types::FormattedText) -> Option<String> {
    (!text.text.is_empty()).then(|| text.text.clone())
}

fn unsupported(what: &str) -> Content {
    Content::Unsupported { what: what.into() }
}

fn best_size(photo: &types::Photo) -> Option<&types::PhotoSize> {
    photo
        .sizes
        .iter()
        .max_by_key(|size| i64::from(size.width) * i64::from(size.height))
}

/// A sticker as a still picture: the sticker itself when it is WebP, else
/// its WebP or PNG thumbnail.
fn sticker_file(sticker: &types::Sticker) -> Option<&types::File> {
    if matches!(sticker.format, enums::StickerFormat::Webp) {
        return Some(&sticker.sticker);
    }
    sticker
        .thumbnail
        .as_ref()
        .filter(|thumbnail| {
            matches!(
                thumbnail.format,
                enums::ThumbnailFormat::Webp | enums::ThumbnailFormat::Png
            )
        })
        .map(|thumbnail| &thumbnail.file)
}

/// The file a message's attachment downloads from.
fn media_file(content: &enums::MessageContent) -> Option<&types::File> {
    use enums::MessageContent as C;
    match content {
        C::MessagePhoto(photo) => best_size(&photo.photo).map(|size| &size.photo),
        C::MessageVideo(video) => Some(&video.video.video),
        C::MessageAnimation(animation) => Some(&animation.animation.animation),
        C::MessageVideoNote(note) => Some(&note.video_note.video),
        C::MessageVoiceNote(voice) => Some(&voice.voice_note.voice),
        C::MessageAudio(audio) => Some(&audio.audio.audio),
        C::MessageDocument(document) => Some(&document.document.document),
        C::MessageSticker(sticker) => sticker_file(&sticker.sticker),
        _ => None,
    }
}

/// The tiny JPEG preview Telegram sends with a picture or video.
fn minithumbnail(content: &enums::MessageContent) -> Option<Vec<u8>> {
    use enums::MessageContent as C;
    let thumbnail = match content {
        C::MessagePhoto(photo) => photo.photo.minithumbnail.as_ref(),
        C::MessageVideo(video) => video.video.minithumbnail.as_ref(),
        C::MessageAnimation(animation) => animation.animation.minithumbnail.as_ref(),
        C::MessageVideoNote(note) => note.video_note.minithumbnail.as_ref(),
        C::MessageDocument(document) => document.document.minithumbnail.as_ref(),
        _ => None,
    }?;
    base64::engine::general_purpose::STANDARD
        .decode(&thumbnail.data)
        .ok()
}

/// A file to send: a photo, or the file as it is.
/// Writes straight-alpha RGBA pixels as a PNG, making the folder first.
fn write_png(path: &Path, width: u32, height: u32, rgba: Vec<u8>) -> Result<(), String> {
    let picture = image::RgbaImage::from_raw(width, height, rgba)
        .ok_or_else(|| "The picture could not be read.".to_owned())?;
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }
    picture
        .save_with_format(path, image::ImageFormat::Png)
        .map_err(|error| error.to_string())
}

fn file_content(
    path: &Path,
    documents: bool,
    caption: Option<String>,
) -> enums::InputMessageContent {
    let photo = !documents
        && path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                matches!(
                    extension.to_ascii_lowercase().as_str(),
                    "jpg" | "jpeg" | "png" | "webp"
                )
            });
    let caption = caption.map(formatted);
    if photo {
        enums::InputMessageContent::InputMessagePhoto(types::InputMessagePhoto {
            photo: local_file(path),
            thumbnail: None,
            added_sticker_file_ids: Vec::new(),
            width: 0,
            height: 0,
            caption,
            show_caption_above_media: false,
            self_destruct_type: None,
            has_spoiler: false,
        })
    } else {
        enums::InputMessageContent::InputMessageDocument(types::InputMessageDocument {
            document: local_file(path),
            thumbnail: None,
            disable_content_type_detection: false,
            caption,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pasted_picture_is_written_as_a_png_that_goes_as_a_photo() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("pasted").join("1.png");
        write_png(&path, 2, 1, vec![255, 0, 0, 255, 0, 0, 255, 128]).unwrap();
        let read = image::open(&path).unwrap().to_rgba8();
        assert_eq!((read.width(), read.height()), (2, 1));
        assert_eq!(read.get_pixel(1, 0).0, [0, 0, 255, 128]);
        assert!(matches!(
            file_content(&path, false, Some("hello".into())),
            enums::InputMessageContent::InputMessagePhoto(types::InputMessagePhoto {
                caption: Some(_),
                ..
            })
        ));
    }

    #[test]
    fn pixels_that_do_not_fill_the_picture_are_refused_and_nothing_is_written() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("short.png");
        assert!(write_png(&path, 4, 4, vec![0; 3]).is_err());
        assert!(!path.exists());
    }
}
