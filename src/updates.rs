//! Self-update from GitHub releases, through fastframe-update.
//!
//! The crate checks for a newer release, refuses package-managed copies,
//! downloads and verifies the update against the publisher signature, and
//! hands it to a helper that installs it and rolls back if it does not start.
//! Ruangin keeps its names, its key, its proxy and its interface.

pub use fastframe_update::{
    DownloadState, Installation, Kind, Prepared, Release, Source, Unsupported, Updater,
};

/// How often a running Ruangin asks GitHub for a newer release, besides once
/// at start. fastframe-update's own interval is a day, which a copy left
/// running for weeks turns into a late warning.
pub const CHECK_EVERY: std::time::Duration = std::time::Duration::from_secs(6 * 60 * 60);
use fastframe_update::{MacConfig, ReqwestTransport, UpdateConfig};

/// Ruangin's releases on GitHub, signed with Ruangin's own key.
///
/// Ruangin is a fork of ZapFast and never installs ZapFast's releases: the
/// repository, names and publisher key are all Ruangin's. The matching private
/// key signs `checksums.txt` in the release workflow (packaging/UPDATE_SIGNING.md).
pub const CONFIG: UpdateConfig = UpdateConfig {
    legacy_names: &["ruangin"],
    macos: MacConfig {
        bundle_ids: &[],
        executable_names: &[],
        legacy_bundle_names: &[],
    },
    publisher_key: Some(include_str!("../assets/update-public-key.hex")),
    additional_publisher_keys: &[],
    ..UpdateConfig::new(
        "hermadha/ruangin-releases",
        "Ruangin Lite",
        "ruangin-lite",
        env!("CARGO_PKG_VERSION"),
    )
};

/// An updater on the proxy-aware reqwest client.
pub fn updater() -> anyhow::Result<Updater> {
    let mut builder = reqwest::blocking::Client::builder();
    if let Some(proxy) = crate::proxy::reqwest_proxy() {
        builder = builder.proxy(proxy);
    }
    Ok(Updater::new(CONFIG, ReqwestTransport::new(builder)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_config_is_valid() {
        CONFIG.validate().unwrap();
        assert_eq!(CONFIG.current_version, env!("CARGO_PKG_VERSION"));
        assert_eq!(CONFIG.slug, "ruangin-lite");
        assert_eq!(CONFIG.repository, "hermadha/ruangin-releases");
    }

    #[test]
    fn the_updater_starts_on_github() {
        assert!(updater().unwrap().source().is_github());
    }
}
