//! WhatsApp's media hosts sometimes refuse an upload only because they are
//! overloaded. The library has already tried every host by then, so wait a
//! moment and try again.

use std::future::Future;
use std::time::Duration;

use super::UPLOAD_CANCELLED;

/// The waits before the second, third and fourth attempts.
const DELAYS: [Duration; 3] = [
    Duration::from_secs(2),
    Duration::from_secs(6),
    Duration::from_secs(15),
];

/// How often a wait checks whether the upload was cancelled.
const CANCEL_CHECK: Duration = Duration::from_millis(200);

/// What the reader sees when the hosts stay busy, instead of their dump.
const BUSY: &str = "WhatsApp's media servers are busy. Try again in a few minutes.";

/// Runs `upload`, again after each wait while the server says it is busy.
pub(super) async fn with_retry<T, E, Fut>(
    cancelled: impl Fn() -> bool,
    upload: impl FnMut() -> Fut,
) -> Result<T, String>
where
    E: std::fmt::Display,
    Fut: Future<Output = Result<T, E>>,
{
    with_delays(&DELAYS, cancelled, upload).await
}

async fn with_delays<T, E, Fut>(
    delays: &[Duration],
    cancelled: impl Fn() -> bool,
    mut upload: impl FnMut() -> Fut,
) -> Result<T, String>
where
    E: std::fmt::Display,
    Fut: Future<Output = Result<T, E>>,
{
    let mut delays = delays.iter();
    loop {
        let error = match upload().await {
            Ok(done) => return Ok(done),
            Err(error) => error.to_string(),
        };
        if !is_busy(&error) {
            return Err(error);
        }
        let Some(&delay) = delays.next() else {
            log::warn!("media upload failed, server still busy");
            return Err(BUSY.to_owned());
        };
        log::warn!("media upload refused, server busy; retrying in {delay:?}");
        let mut left = delay;
        while !left.is_zero() && !cancelled() {
            let step = left.min(CANCEL_CHECK);
            tokio::time::sleep(step).await;
            left -= step;
        }
        if cancelled() {
            return Err(UPLOAD_CANCELLED.to_owned());
        }
    }
}

/// Whether the library's "Upload failed …" message reports a passing server
/// condition. Meta's storage answers some of them with 400, so the body counts
/// as well as the status.
fn is_busy(error: &str) -> bool {
    let Some(answer) = error.strip_prefix("Upload failed ") else {
        return false;
    };
    let status = answer
        .split_whitespace()
        .next()
        .and_then(|status| status.parse::<u16>().ok());
    matches!(status, Some(429 | 500..=599))
        || [
            "RateLimitError",
            "Throttling",
            "overload",
            "quorum could not be satisfied",
        ]
        .iter()
        .any(|sign| answer.contains(sign))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    const THROTTLED: &str = "Upload failed 400 body={\"debug_info\":{\"type\":\"oil::MetadataError: \
        oil::RateLimitError: Throttling request due to Manifold overload.\"}}";

    fn run(failures: u32, error: &'static str, cancelled: bool) -> (Result<(), String>, u32) {
        let attempts = Cell::new(0);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        let outcome = runtime.block_on(with_delays(
            &[Duration::from_millis(1); 3],
            || cancelled,
            || {
                attempts.set(attempts.get() + 1);
                let failed = attempts.get() <= failures;
                async move { if failed { Err(error) } else { Ok(()) } }
            },
        ));
        (outcome, attempts.get())
    }

    #[test]
    fn a_throttled_upload_is_tried_again() {
        assert_eq!(run(2, THROTTLED, false), (Ok(()), 3));
        assert_eq!(run(1, "Upload failed 503 body=", false), (Ok(()), 2));
    }

    #[test]
    fn a_server_that_stays_busy_gives_a_plain_message() {
        assert_eq!(run(9, THROTTLED, false), (Err(BUSY.to_owned()), 4));
    }

    #[test]
    fn other_failures_are_not_repeated() {
        let error = "Upload failed 400 body=bad hash";
        assert_eq!(run(9, error, false), (Err(error.to_owned()), 1));
        assert_eq!(
            run(9, "No media hosts", false),
            (Err("No media hosts".to_owned()), 1)
        );
    }

    #[test]
    fn cancelling_stops_the_retries() {
        assert_eq!(
            run(9, THROTTLED, true),
            (Err(UPLOAD_CANCELLED.to_owned()), 1)
        );
    }
}
