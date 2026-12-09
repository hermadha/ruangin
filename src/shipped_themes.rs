//! Ruangin's own palettes, embedded in the binary and installed into the
//! themes directory beside the shared palettes.
//!
//! They behave exactly like the shared palettes: each is written once, then
//! becomes the user's file — an edited copy is never overwritten, and a
//! deleted one stays deleted. They set only [`fastframe_theme::BASE_COLORS`]
//! names, so the rest of the palette is derived.

use std::collections::BTreeSet;
use std::io;
use std::path::Path;

/// The record file listing which of Ruangin's palettes are already installed,
/// one filename per line. Kept separate from the shared palettes' record so
/// the two never fight over ownership.
pub const INSTALLED: &str = ".installed-ruangin-themes";

/// Every Ruangin palette: its filename and its JSON.
pub const FILES: &[(&str, &str)] = &[
    ("Minimalis.json", include_str!("../themes/Minimalis.json")),
    ("Modern.json", include_str!("../themes/Modern.json")),
    ("Glass.json", include_str!("../themes/Glass.json")),
    (
        "Neobrutalism.json",
        include_str!("../themes/Neobrutalism.json"),
    ),
    ("Dark Modern.json", include_str!("../themes/Dark Modern.json")),
    ("Soft Organic.json", include_str!("../themes/Soft Organic.json")),
    ("Soft Dark.json", include_str!("../themes/Soft Dark.json")),
];

/// Installs Ruangin's palettes into `directory`, creating it when missing:
/// each palette not yet recorded in [`INSTALLED`] is written, unless something
/// already has its name, and recorded.
///
/// # Errors
///
/// When the directory, a palette or the record cannot be written.
pub fn install(directory: &Path) -> io::Result<()> {
    std::fs::create_dir_all(directory)?;
    let record = directory.join(INSTALLED);
    let mut installed: BTreeSet<String> = std::fs::read_to_string(&record)
        .map(|text| text.lines().map(str::to_owned).collect())
        .unwrap_or_default();
    let before = installed.len();
    for (name, contents) in FILES {
        if installed.contains(*name) {
            continue;
        }
        let path = directory.join(name);
        // Anything already there, even a broken link, is the user's.
        if std::fs::symlink_metadata(&path).is_err() {
            write_new(directory, name, contents)?;
        }
        installed.insert((*name).to_owned());
    }
    if installed.len() != before {
        let list: String = installed.iter().map(|name| format!("{name}\n")).collect();
        write_new(directory, INSTALLED, &list)?;
    }
    Ok(())
}

/// Writes `contents` to `name` in `directory` through a temporary file.
fn write_new(directory: &Path, name: &str, contents: &str) -> io::Result<()> {
    let temporary = directory.join(format!(".{name}.tmp"));
    let written = std::fs::write(&temporary, contents)
        .and_then(|()| std::fs::rename(&temporary, directory.join(name)));
    if written.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_palette_is_valid_and_installs_once_then_belongs_to_the_user() {
        let root = tempfile::tempdir().unwrap();
        let themes = root.path().join("themes");
        install(&themes).unwrap();
        for (name, contents) in FILES {
            assert_eq!(std::fs::read_to_string(themes.join(name)).unwrap(), *contents);
        }
        // A palette parses as a valid Ruangin palette.
        for (_, contents) in FILES {
            fastframe_theme::parse_palette::<crate::theme::Palette>(contents)
                .unwrap_or_else(|error| panic!("invalid palette: {error}"));
        }
        // An edited palette stays, and a deleted one stays gone.
        std::fs::write(themes.join("Modern.json"), "mine").unwrap();
        std::fs::remove_file(themes.join("Glass.json")).unwrap();
        install(&themes).unwrap();
        assert_eq!(std::fs::read_to_string(themes.join("Modern.json")).unwrap(), "mine");
        assert!(!themes.join("Glass.json").exists());
        // No temp files are left behind.
        assert!(std::fs::read_dir(&themes).unwrap().all(|entry| {
            !entry.unwrap().file_name().to_string_lossy().ends_with(".tmp")
        }));
    }
}
