//! The Status page: the stories contacts shared in the last 24 hours.
//!
//! A story is stored like any other message but under one chat id, so it
//! never appears in the chat list. This page groups those rows by sender and
//! plays them the way WhatsApp does: the ring lists who posted, and a
//! full-window viewer steps through one author's day.

use egui::{Align, CornerRadius, Layout, Rect, Sense, Stroke, Vec2, pos2, vec2};

use crate::app::App;
use crate::backend::Command;
use crate::i18n::gettext;
use crate::model::{Action, Content, Message, Page, STATUS_CHAT};
use crate::theme::{self, Icon};
use crate::ui::widgets;

/// One author's run of stories, oldest first.
pub(crate) struct Run {
    sender: String,
    pub(crate) name: String,
    stories: Vec<Message>,
}

/// Groups the statuses by sender. The latest poster comes first, and each
/// author's own stories stay in the order they were shared.
pub(crate) fn runs(app: &App) -> Vec<Run> {
    let mut runs: Vec<Run> = Vec::new();
    for message in app.statuses.iter().rev() {
        // The name saved in the address book comes first, as everywhere else;
        // the profile name the story carries only stands in for a contact that
        // has none, and then wears its tilde.
        let hint = message
            .sender_name
            .as_deref()
            .filter(|name| !name.trim().is_empty());
        let name = app.display_name_or(&message.sender, hint);
        match runs.iter_mut().find(|run| run.sender == message.sender) {
            Some(run) => run.stories.push(message.clone()),
            None => runs.push(Run {
                sender: message.sender.clone(),
                name,
                stories: vec![message.clone()],
            }),
        }
    }
    for run in &mut runs {
        run.stories.reverse();
    }
    runs
}

/// How long ago a story was shared, short enough for the row.
fn ago(seconds: i64) -> String {
    let seconds = seconds.max(0);
    if seconds < 60 {
        "now".to_owned()
    } else if seconds < 3600 {
        format!("{}m", seconds / 60)
    } else {
        format!("{}h", seconds / 3600)
    }
}

pub fn show(app: &mut App, ui: &mut egui::Ui) {
    let palette = app.palette;
    let narrow = crate::ui::narrow(ui.ctx());
    ui.add_space(12.0);
    ui.horizontal(|ui| {
        ui.add_space(16.0);
        if narrow {
            if theme::icon_button(
                ui,
                Icon::ArrowLeft,
                18.0,
                palette.secondary,
                palette.text,
                &gettext(app.locale, "Back"),
            )
            .clicked()
            {
                app.actions.push(Action::Open(Page::Chats));
            }
            ui.add_space(4.0);
        }
        ui.label(
            egui::RichText::new(gettext(app.locale, "Status").as_ref())
                .font(theme::semibold(20.0))
                .color(palette.text),
        );
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            ui.add_space(16.0);
            if theme::icon_button(
                ui,
                Icon::Refresh,
                18.0,
                palette.secondary,
                palette.text,
                &gettext(app.locale, "Refresh"),
            )
            .clicked()
            {
                app.backend.send(Command::LoadStatuses);
            }
        });
    });
    ui.add_space(6.0);

    if app.statuses.is_empty() {
        empty(app, ui);
        return;
    }

    let runs = runs(app);
    egui::ScrollArea::vertical()
        .id_salt("status-runs")
        .auto_shrink([false, false])
        .show(ui, |ui| {
            ui.add_space(6.0);
            for (index, run) in runs.iter().enumerate() {
                let picture = app.avatar(&run.sender);
                let unseen = run
                    .stories
                    .iter()
                    .any(|story| !app.status_seen.contains(&story.id));
                let latest = run.stories.last().map(|story| story.timestamp).unwrap_or(0);
                if status_row(
                    ui,
                    &palette,
                    app.locale,
                    &run.name,
                    &run.sender,
                    picture.as_deref(),
                    run.stories.len(),
                    latest,
                    unseen,
                ) {
                    app.status_view = Some((index, 0));
                }
            }
            ui.add_space(12.0);
        });

    viewer(app, ui, &runs);
}

/// One author in the list: their picture, name, how many stories and when
/// the newest one went up.
fn status_row(
    ui: &mut egui::Ui,
    palette: &crate::theme::Palette,
    locale: crate::i18n::Locale,
    name: &str,
    sender: &str,
    picture: Option<&std::path::Path>,
    count: usize,
    latest: i64,
    unseen: bool,
) -> bool {
    let width = ui.available_width();
    let (rect, response) = ui.allocate_exact_size(vec2(width, 68.0), Sense::click());
    if response.hovered() {
        widgets::highlight_card(ui, palette, rect, palette.surface_hover);
    }
    let avatar_rect =
        Rect::from_center_size(pos2(rect.left() + 40.0, rect.center().y), Vec2::splat(48.0));
    // The ring says a story is unwatched; a watched one keeps a quiet circle.
    ui.painter().circle_stroke(
        avatar_rect.center(),
        25.0,
        Stroke::new(
            2.0,
            if unseen {
                palette.accent
            } else {
                palette.outline
            },
        ),
    );
    let mut avatar_ui = ui.new_child(
        egui::UiBuilder::new()
            .max_rect(avatar_rect)
            .layout(Layout::centered_and_justified(egui::Direction::TopDown)),
    );
    widgets::avatar(&mut avatar_ui, palette, name, sender, 40.0, picture);
    let text_left = rect.left() + 72.0;
    ui.painter().text(
        pos2(text_left, rect.center().y - 10.0),
        egui::Align2::LEFT_CENTER,
        name,
        theme::semibold(14.0),
        palette.text,
    );
    let (label, color) = (
        format!(
            "{} {} · {}",
            count,
            gettext(locale, "stories").as_ref(),
            ago(crate::util::now() - latest)
        ),
        palette.secondary,
    );
    ui.painter().text(
        pos2(text_left, rect.center().y + 10.0),
        egui::Align2::LEFT_CENTER,
        label,
        theme::regular(12.5),
        color,
    );
    response.clicked()
}

fn empty(app: &mut App, ui: &mut egui::Ui) {
    let palette = app.palette;
    let rect = ui.available_rect_before_wrap();
    let mut body = ui.new_child(
        egui::UiBuilder::new()
            .max_rect(rect)
            .layout(Layout::top_down(Align::Center)),
    );
    body.add_space((rect.height() / 2.0 - 90.0).max(0.0));
    let (icon, _) = body.allocate_exact_size(Vec2::splat(56.0), Sense::hover());
    theme::paint_icon(&body, Icon::CircleCheck, icon, 48.0, palette.secondary);
    body.add_space(10.0);
    body.add(
        egui::Label::new(
            egui::RichText::new(gettext(app.locale, "No status updates").as_ref())
                .font(theme::semibold(15.0))
                .color(palette.text),
        )
        .wrap(),
    );
    body.add(
        egui::Label::new(
            egui::RichText::new(
                gettext(app.locale, "Stories people share appear here for 24 hours.").as_ref(),
            )
            .font(theme::regular(13.0))
            .color(palette.secondary),
        )
        .wrap(),
    );
}

/// The full-window viewer: progress segments, the author, the story, and a
/// click on either half to step back or on.
fn viewer(app: &mut App, ui: &mut egui::Ui, runs: &[Run]) {
    let Some((author, item)) = app.status_view else {
        return;
    };
    let Some(run) = runs.get(author) else {
        app.status_view = None;
        return;
    };
    let Some(message) = run.stories.get(item) else {
        app.status_view = None;
        return;
    };
    let ctx = ui.ctx().clone();
    if ctx.input(|input| input.key_pressed(egui::Key::Escape)) {
        app.status_view = None;
        return;
    }
    app.status_seen.insert(message.id.clone());
    let palette = app.palette;
    let screen = ctx.content_rect();
    let mut step: Option<bool> = None;
    let mut closed = false;

    egui::Area::new(egui::Id::new("status-viewer"))
        .order(egui::Order::Foreground)
        .fixed_pos(screen.min)
        .show(&ctx, |ui| {
            ui.set_min_size(screen.size());
            // The whole window clicks: later widgets (the close button) sit
            // above it and take their own clicks first.
            let (rect, response) = ui.allocate_exact_size(screen.size(), Sense::click());
            ui.painter()
                .rect_filled(rect, 0.0, egui::Color32::from_rgb(9, 9, 12));
            let clip = Rect::from_min_max(
                pos2(rect.left() + 24.0, rect.top() + 24.0),
                pos2(rect.right() - 24.0, rect.bottom() - 24.0),
            );
            // One segment per story of this author.
            let count = run.stories.len().max(1) as f32;
            let gap = 4.0;
            let width = (clip.width() - gap * (count - 1.0)) / count;
            for index in 0..run.stories.len() {
                let left = clip.left() + index as f32 * (width + gap);
                let bar = Rect::from_min_size(pos2(left, clip.top()), vec2(width, 3.0));
                let done = index <= item;
                ui.painter().rect_filled(
                    bar,
                    CornerRadius::same(2),
                    if done { palette.text } else { palette.outline },
                );
            }
            // The author and when it went up.
            let picture = app.avatar(&run.sender);
            let avatar =
                Rect::from_min_size(pos2(clip.left(), clip.top() + 16.0), Vec2::splat(34.0));
            let mut head = ui.new_child(
                egui::UiBuilder::new()
                    .max_rect(avatar)
                    .layout(Layout::centered_and_justified(egui::Direction::TopDown)),
            );
            widgets::avatar(
                &mut head,
                &palette,
                &run.name,
                &run.sender,
                34.0,
                picture.as_deref(),
            );
            ui.painter().text(
                pos2(avatar.right() + 10.0, avatar.center().y - 7.0),
                egui::Align2::LEFT_CENTER,
                &run.name,
                theme::semibold(14.0),
                palette.text,
            );
            ui.painter().text(
                pos2(avatar.right() + 10.0, avatar.center().y + 9.0),
                egui::Align2::LEFT_CENTER,
                ago(crate::util::now() - message.timestamp),
                theme::regular(12.0),
                palette.secondary,
            );
            // The story itself.
            let body = Rect::from_min_max(
                pos2(clip.left() + 20.0, avatar.bottom() + 18.0),
                pos2(clip.right() - 20.0, clip.bottom()),
            );
            let mut story_ui = ui.new_child(
                egui::UiBuilder::new()
                    .max_rect(body)
                    .layout(Layout::top_down(Align::Center)),
            );
            draw_story(app, &mut story_ui, message, &palette, body.size());
            // Close sits on top of the click area.
            let close = Rect::from_min_size(
                pos2(clip.right() - 34.0, clip.top() - 4.0),
                Vec2::splat(34.0),
            );
            let close = ui
                .interact(close, egui::Id::new("status-close"), Sense::click())
                .on_hover_cursor(egui::CursorIcon::PointingHand);
            theme::paint_icon(ui, Icon::X, close.rect, 20.0, palette.text);
            if close.clicked() {
                closed = true;
            }
            if response.clicked()
                && let Some(pos) = response.interact_pointer_pos()
            {
                step = Some(pos.x >= rect.center().x);
            }
        });

    if closed {
        app.status_view = None;
        return;
    }
    let Some(forward) = step else {
        return;
    };
    if forward {
        if item + 1 < run.stories.len() {
            app.status_view = Some((author, item + 1));
        } else if author + 1 < runs.len() {
            app.status_view = Some((author + 1, 0));
        } else {
            app.status_view = None;
        }
    } else if item > 0 {
        app.status_view = Some((author, item - 1));
    } else if author > 0 {
        let previous = &runs[author - 1];
        app.status_view = Some((author - 1, previous.stories.len().saturating_sub(1)));
    } else {
        app.status_view = None;
    }
}

/// Draws one story: a picture (with its caption), a video's preview, or text.
fn draw_story(
    app: &mut App,
    ui: &mut egui::Ui,
    message: &Message,
    palette: &crate::theme::Palette,
    area: Vec2,
) {
    let max = vec2(area.x.min(720.0), area.y.min(760.0));
    match &message.content {
        Content::Image { caption, media, .. } => {
            if let Some(path) = &media.path {
                let uri = crate::util::image_uri(path);
                crate::image_cache::touch(ui.ctx(), &uri);
                ui.add(
                    egui::Image::new(uri)
                        .max_size(max)
                        .maintain_aspect_ratio(true),
                );
            } else if let Some(bytes) = &message.thumbnail {
                let uri = crate::ui::conversation::thumbnail_uri(
                    ui.ctx(),
                    STATUS_CHAT,
                    &message.id,
                    bytes,
                );
                ui.add(
                    egui::Image::new(uri)
                        .max_size(max)
                        .maintain_aspect_ratio(true),
                );
            } else {
                loading(app, ui, message, palette);
            }
            if let Some(caption) = caption {
                ui.add_space(10.0);
                ui.add(
                    egui::Label::new(egui::RichText::new(caption).size(15.0).color(palette.text))
                        .wrap(),
                );
            }
        }
        Content::Video { caption, .. } => {
            if let Some(bytes) = &message.thumbnail {
                let uri = crate::ui::conversation::thumbnail_uri(
                    ui.ctx(),
                    STATUS_CHAT,
                    &message.id,
                    bytes,
                );
                ui.add(
                    egui::Image::new(uri)
                        .max_size(max)
                        .maintain_aspect_ratio(true),
                );
            }
            ui.add_space(8.0);
            ui.horizontal(|ui| {
                let (icon_rect, _) = ui.allocate_exact_size(Vec2::splat(16.0), Sense::hover());
                theme::paint_icon(ui, Icon::Play, icon_rect, 14.0, palette.text);
                ui.label(
                    egui::RichText::new(gettext(app.locale, "Video").as_ref())
                        .size(13.0)
                        .color(palette.secondary),
                );
            });
            if let Some(caption) = caption {
                ui.add(
                    egui::Label::new(egui::RichText::new(caption).size(15.0).color(palette.text))
                        .wrap(),
                );
            }
        }
        Content::Text { text, .. } | Content::Interactive { text, .. } => {
            ui.add_space(40.0);
            ui.add(
                egui::Label::new(egui::RichText::new(text).size(24.0).color(palette.text)).wrap(),
            );
        }
        other => {
            ui.add(
                egui::Label::new(
                    egui::RichText::new(other.summary())
                        .size(15.0)
                        .color(palette.secondary),
                )
                .wrap(),
            );
        }
    }
}

/// A story whose picture has not been downloaded yet: asks once and spins.
fn loading(app: &mut App, ui: &mut egui::Ui, message: &Message, palette: &crate::theme::Palette) {
    let key = egui::Id::new(("status-download", message.id.as_str()));
    let asked = ui
        .ctx()
        .data(|data| data.get_temp::<bool>(key).unwrap_or(false));
    if !asked {
        ui.ctx().data_mut(|data| data.insert_temp(key, true));
        app.backend.send(Command::Download {
            manual: true,
            card: None,
            chat: STATUS_CHAT.to_owned(),
            message: message.id.clone(),
        });
    }
    ui.add_space(40.0);
    ui.add(egui::Spinner::new().size(28.0).color(palette.secondary));
    ui.add_space(10.0);
    ui.label(
        egui::RichText::new(gettext(app.locale, "Loading…").as_ref())
            .size(13.0)
            .color(palette.secondary),
    );
}
