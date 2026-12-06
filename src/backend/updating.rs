//! The update commands, answered the same way by every backend: they touch no
//! account, only Ruangin's releases on GitHub and the installed copy. The
//! window sends them to whichever account is on screen, so a Telegram
//! account's backend answers them as a WhatsApp one does; otherwise a window
//! showing a Telegram account never heard of a new release.

use super::{Command, Event, Waker};

/// Runs `command` if it is an update command and hands it back otherwise.
pub(crate) fn handle(
    command: Command,
    events: &std::sync::mpsc::Sender<Event>,
    waker: &Waker,
) -> Option<Command> {
    let events = events.clone();
    let waker = waker.clone();
    match command {
        Command::InspectUpdate => {
            tokio::task::spawn_blocking(move || {
                let result = crate::updates::updater()
                    .map_err(|error| format!("{error:#}"))
                    .and_then(|updater| {
                        updater.installation().map_err(|reason| reason.to_string())
                    });
                let _ = events.send(Event::UpdateSupport(result));
                waker.wake();
            });
        }
        Command::DownloadUpdate { release, source } => {
            tokio::task::spawn_blocking(move || {
                let result = crate::updates::updater()
                    .and_then(|updater| {
                        updater
                            .with_source(source)
                            .download(&release, |received, total| {
                                let _ = events.send(Event::UpdateProgress { received, total });
                                waker.wake();
                            })
                    })
                    .map(Box::new)
                    .map_err(|error| format!("{error:#}"));
                let _ = events.send(Event::UpdateDownloaded(result));
                waker.wake();
            });
        }
        Command::InstallUpdate {
            prepared,
            arguments,
        } => {
            tokio::task::spawn_blocking(move || {
                let result = crate::updates::updater()
                    .and_then(|updater| updater.handoff(*prepared, arguments))
                    .map_err(|error| format!("{error:#}"));
                let _ = events.send(Event::UpdateInstalling(result));
                waker.wake();
            });
        }
        Command::CheckForUpdates => {
            tokio::task::spawn_blocking(move || {
                match crate::updates::updater().and_then(|updater| updater.check()) {
                    Ok(Some(release)) => {
                        let _ = events.send(Event::UpdateAvailable {
                            version: release.version,
                            url: release.url,
                        });
                        waker.wake();
                    }
                    Ok(None) => log::debug!("this is the newest release"),
                    Err(error) => log::debug!("could not check for a newer release: {error:#}"),
                }
            });
        }
        other => return Some(other),
    }
    None
}
