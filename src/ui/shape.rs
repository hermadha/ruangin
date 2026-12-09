//! Per-theme shape polish: corner radius, border weight, and shadow depth
//! chosen by the active palette's style. Layered on top of the palette that
//! `theme::apply` already installs, so it is purely visual — the internal
//! engine (model, protocol, archive) is never touched.
//!
//! The style is picked from the custom theme's file name, so each shipped
//! palette keeps its own personality instead of one uniform "AI-slop" look.

use egui::epaint::Shadow;
use egui::{Color32, CornerRadius, Stroke};

use crate::theme::Palette;

/// A concrete set of shape values for one visual style.
struct Shape {
    window_radius: u8,
    menu_radius: u8,
    widget_radius: u8,
    window_stroke: f32,
    interactive_stroke: f32,
    container_stroke: f32,
    popup: Elevation,
    modal: Elevation,
}

#[derive(Clone, Copy)]
enum Elevation {
    /// Flat: no shadow at all.
    None,
    /// A soft blurred glow using the palette's shadow colour.
    Soft { offset: [i8; 2], blur: u8 },
    /// A crisp solid offset shadow using the palette's outline colour.
    Hard { offset: [i8; 2] },
}

impl Elevation {
    fn resolve(self, palette: &Palette) -> Shadow {
        match self {
            Elevation::None => Shadow {
                offset: [0, 0],
                blur: 0,
                spread: 0,
                color: Color32::TRANSPARENT,
            },
            Elevation::Soft { offset, blur } => Shadow {
                offset,
                blur,
                spread: 0,
                color: palette.shadow,
            },
            Elevation::Hard { offset } => Shadow {
                offset,
                blur: 0,
                spread: 0,
                color: palette.outline,
            },
        }
    }
}

/// Applies the style for `custom_theme` (a file name such as `"Soft Dark.json"`)
/// to the global egui style. `None` means a built-in palette (Dark/Light/
/// Messages), which keeps the shape `theme::apply` already installs.
pub fn apply(ctx: &egui::Context, palette: &Palette, custom_theme: Option<&str>) {
    let shape = shape_for(custom_theme);
    let mut style = (*ctx.global_style()).clone();
    let visuals = &mut style.visuals;

    visuals.window_corner_radius = CornerRadius::same(shape.window_radius);
    visuals.menu_corner_radius = CornerRadius::same(shape.menu_radius);
    visuals.window_stroke = Stroke::new(shape.window_stroke, palette.outline);
    visuals.window_shadow = shape.modal.resolve(palette);
    visuals.popup_shadow = shape.popup.resolve(palette);

    let corner = CornerRadius::same(shape.widget_radius);
    let interactive = Stroke::new(shape.interactive_stroke, palette.outline);
    for widget in [
        &mut visuals.widgets.inactive,
        &mut visuals.widgets.hovered,
        &mut visuals.widgets.active,
        &mut visuals.widgets.open,
    ] {
        widget.corner_radius = corner;
        widget.bg_stroke = interactive;
    }
    visuals.widgets.noninteractive.corner_radius = corner;
    visuals.widgets.noninteractive.bg_stroke =
        Stroke::new(shape.container_stroke, palette.outline);

    ctx.set_global_style(style);
}

fn shape_for(custom_theme: Option<&str>) -> Shape {
    let name = custom_theme.unwrap_or_default().to_ascii_lowercase();
    // Order matters: more specific names must be checked first.
    if name.contains("neobrutal") {
        // Sharp, chunky, hard-shadowed — the brutalist poster look.
        Shape {
            window_radius: 0,
            menu_radius: 0,
            widget_radius: 0,
            window_stroke: 2.0,
            interactive_stroke: 2.0,
            container_stroke: 2.0,
            popup: Elevation::Hard { offset: [4, 4] },
            modal: Elevation::Hard { offset: [8, 8] },
        }
    } else if name.contains("minimal") {
        // Flat and sharp: hairline containers, shadowless popups.
        Shape {
            window_radius: 4,
            menu_radius: 4,
            widget_radius: 4,
            window_stroke: 1.0,
            interactive_stroke: 0.0,
            container_stroke: 1.0,
            popup: Elevation::None,
            modal: Elevation::Soft { offset: [0, 6], blur: 16 },
        }
    } else if name.contains("glass") {
        // Airy translucency: roomy corners, long soft glows.
        Shape {
            window_radius: 12,
            menu_radius: 10,
            widget_radius: 8,
            window_stroke: 1.0,
            interactive_stroke: 0.0,
            container_stroke: 1.0,
            popup: Elevation::Soft { offset: [0, 8], blur: 24 },
            modal: Elevation::Soft { offset: [0, 16], blur: 48 },
        }
    } else if name.contains("soft organic") {
        // Roundest, gentlest: hairline edges, deepest soft glow.
        Shape {
            window_radius: 16,
            menu_radius: 12,
            widget_radius: 10,
            window_stroke: 0.5,
            interactive_stroke: 0.0,
            container_stroke: 0.5,
            popup: Elevation::Soft { offset: [0, 8], blur: 28 },
            modal: Elevation::Soft { offset: [0, 18], blur: 56 },
        }
    } else if name.contains("soft dark") {
        // The default: soft but dark, rounded without being pillowy.
        Shape {
            window_radius: 12,
            menu_radius: 10,
            widget_radius: 8,
            window_stroke: 1.0,
            interactive_stroke: 0.0,
            container_stroke: 1.0,
            popup: Elevation::Soft { offset: [0, 8], blur: 22 },
            modal: Elevation::Soft { offset: [0, 14], blur: 44 },
        }
    } else if name.contains("dark modern") {
        // The refined dark flagship: keeps the shape it already had.
        Shape {
            window_radius: 10,
            menu_radius: 8,
            widget_radius: 6,
            window_stroke: 1.0,
            interactive_stroke: 0.0,
            container_stroke: 1.0,
            popup: Elevation::Soft { offset: [0, 6], blur: 20 },
            modal: Elevation::Soft { offset: [0, 12], blur: 40 },
        }
    } else if name.contains("modern") {
        // Navy "Modern": slightly sharper than the dark flagship.
        Shape {
            window_radius: 8,
            menu_radius: 6,
            widget_radius: 6,
            window_stroke: 1.0,
            interactive_stroke: 0.0,
            container_stroke: 1.0,
            popup: Elevation::Soft { offset: [0, 6], blur: 18 },
            modal: Elevation::Soft { offset: [0, 12], blur: 36 },
        }
    } else {
        // Built-in palettes (Dark/Light/Messages) and unknown themes: keep the
        // shape that `theme::apply` already installs, so nothing shifts.
        Shape {
            window_radius: 10,
            menu_radius: 8,
            widget_radius: 6,
            window_stroke: 1.0,
            interactive_stroke: 0.0,
            container_stroke: 1.0,
            popup: Elevation::Soft { offset: [0, 6], blur: 20 },
            modal: Elevation::Soft { offset: [0, 12], blur: 40 },
        }
    }
}
