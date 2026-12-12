//! The privacy mask: a plain cover over every chat, for a glance over the
//! shoulder or a shared screen. Unlike the lock screen it asks for no
//! password, and one key or click lifts it.

use egui::{Key, Modifiers};

use crate::app::App;
use crate::i18n::gettext;
use crate::model::Action;
use crate::theme;

pub fn show(app: &mut App, ui: &mut egui::Ui) {
    keys(app, ui.ctx());
    let locale = app.locale;
    let tagline = gettext(locale, "Chats are hidden");
    super::login::card(app, ui, "mask", &tagline, |app, ui| {
        let palette = app.palette;
        theme::paragraph(
            ui,
            gettext(
                locale,
                "Names, messages and pictures are covered, and notifications say only “New message”.",
            ),
            theme::regular(13.5),
            palette.secondary,
        );
        ui.add_space(4.0);
        if theme::pill_button(ui, &palette, &gettext(locale, "Show chats"), true).clicked() {
            app.actions.push(Action::TogglePrivacyMask);
        }
    });
}

/// The shortcut that covered the chats, Enter and Escape lift the cover.
/// Quitting and closing the window work as on the lock screen; every other
/// shortcut would reach what the mask hides.
fn keys(app: &mut App, ctx: &egui::Context) {
    ctx.input_mut(|input| {
        let lift = input.consume_key(Modifiers::COMMAND | Modifiers::SHIFT, Key::H)
            | input.consume_key(Modifiers::NONE, Key::Enter)
            | input.consume_key(Modifiers::NONE, Key::Escape);
        if lift {
            app.actions.push(Action::TogglePrivacyMask);
        }
        if input.consume_key(Modifiers::COMMAND, Key::Q) {
            app.actions.push(Action::Quit);
        }
        if input.consume_key(Modifiers::COMMAND, Key::W) {
            app.actions.push(Action::CloseWindow);
        }
    });
}
