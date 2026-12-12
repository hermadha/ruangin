//! The plus menu's Camera: a live preview from the camera, and the frame the
//! reader takes as a photo to send.
//!
//! The camera is opened, read and dropped on one thread of its own, as
//! [`crate::camera`] requires. It keeps only the newest picture, converted for
//! the screen, and wakes the window when one is ready. Nothing is recorded,
//! sent or kept until the reader takes a photo, and closing the dialog drops
//! the [`Preview`], which lets the camera go.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::camera::{self, Read, Source};

/// The largest picture the preview and the photo have, either way round. A
/// photo of this size is plenty for a chat, and a preview of it stays cheap to
/// upload as a texture.
const BUDGET: (usize, usize) = (1280, 720);
/// The rate the camera is asked for.
const FPS: u32 = 30;
/// The preview shows a new picture at most this often; the frames between are
/// let go without being converted.
const PREVIEW_INTERVAL: Duration = Duration::from_millis(50);

/// One picture from the camera, straight-alpha RGBA.
#[derive(Clone)]
pub struct Frame {
    pub width: usize,
    pub height: usize,
    pub rgba: Arc<Vec<u8>>,
}

/// Why there is no picture.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failure {
    /// The machine reports no camera.
    NoCamera,
    /// A camera is there but would not open, or stopped: another program has
    /// it, it was unplugged, or the system refused it.
    Unavailable,
}

#[derive(Default)]
struct Shared {
    frame: Option<Frame>,
    /// Counts the pictures published, so the window can tell a new one.
    generation: u64,
    failure: Option<Failure>,
}

/// A camera running for the dialog on screen. Dropping it stops the camera.
pub struct Preview {
    shared: Arc<Mutex<Shared>>,
    stop: Arc<AtomicBool>,
    seen: u64,
    texture: Option<egui::TextureHandle>,
}

impl Preview {
    /// Starts the first camera. The window is woken for every new picture and
    /// for a failure.
    pub fn start(ctx: egui::Context) -> Self {
        let shared = Arc::new(Mutex::new(Shared::default()));
        let stop = Arc::new(AtomicBool::new(false));
        // Tests and the demo never touch a camera: they show an idle preview,
        // or one given a picture with `offer`.
        if cfg!(any(test, feature = "demo")) {
            return Self {
                shared,
                stop,
                seen: 0,
                texture: None,
            };
        }
        let worker = (Arc::clone(&shared), Arc::clone(&stop));
        let spawned = std::thread::Builder::new()
            .name("camera-preview".into())
            .spawn({
                let ctx = ctx.clone();
                move || run(&ctx, &worker.0, &worker.1)
            });
        if spawned.is_err() {
            fail(&shared, Failure::Unavailable);
        }
        Self {
            shared,
            stop,
            seen: 0,
            texture: None,
        }
    }

    /// Hands the preview a picture as if the camera had delivered it.
    #[cfg(any(test, feature = "demo"))]
    pub fn offer(&self, frame: Frame) {
        if let Ok(mut shared) = self.shared.lock() {
            shared.frame = Some(frame);
            shared.generation += 1;
        }
    }

    /// Why the camera is not delivering, once it is known.
    pub fn failure(&self) -> Option<Failure> {
        self.shared.lock().ok().and_then(|shared| shared.failure)
    }

    /// The newest picture, if the camera has delivered one.
    pub fn latest(&self) -> Option<Frame> {
        self.shared
            .lock()
            .ok()
            .and_then(|shared| shared.frame.clone())
    }

    /// Draws the newest picture in `width` points at most, as tall as the
    /// camera's own shape makes it up to `max_height`. `false` while there is
    /// nothing to draw yet.
    pub fn paint(&mut self, ui: &mut egui::Ui, width: f32, max_height: f32) -> bool {
        let fresh = {
            let Ok(shared) = self.shared.lock() else {
                return false;
            };
            (shared.generation != self.seen)
                .then(|| shared.frame.clone().map(|frame| (frame, shared.generation)))
                .flatten()
        };
        if let Some((frame, generation)) = fresh {
            let image =
                egui::ColorImage::from_rgba_unmultiplied([frame.width, frame.height], &frame.rgba);
            match &mut self.texture {
                Some(texture) => texture.set(image, egui::TextureOptions::LINEAR),
                None => {
                    self.texture = Some(ui.ctx().load_texture(
                        "camera-preview",
                        image,
                        egui::TextureOptions::LINEAR,
                    ));
                }
            }
            self.seen = generation;
        }
        let Some(texture) = &self.texture else {
            return false;
        };
        let size = texture.size_vec2();
        let scale = (width / size.x).min(max_height / size.y).min(1.0);
        ui.add(
            egui::Image::from_texture(texture)
                .fit_to_exact_size(size * scale)
                .corner_radius(egui::CornerRadius::same(8)),
        );
        true
    }
}

impl Drop for Preview {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

fn fail(shared: &Mutex<Shared>, failure: Failure) {
    if let Ok(mut shared) = shared.lock() {
        shared.failure = Some(failure);
    }
}

/// The camera thread: reads until told to stop or the camera ends.
fn run(ctx: &egui::Context, shared: &Mutex<Shared>, stop: &AtomicBool) {
    if camera::cameras().is_empty() {
        fail(shared, Failure::NoCamera);
        ctx.request_repaint();
        return;
    }
    let mut source = match Source::open(None, BUDGET, FPS) {
        Ok(source) => source,
        Err(error) => {
            log::warn!("the camera could not be opened for a photo: {error}");
            fail(shared, Failure::Unavailable);
            ctx.request_repaint();
            return;
        }
    };
    let size = source.size();
    let mut yuv = vec![0u8; size.0 * size.1 + 2 * (size.0 / 2) * (size.1 / 2)];
    let mut last: Option<Instant> = None;
    while !stop.load(Ordering::Relaxed) {
        let due = last.is_none_or(|at| at.elapsed() >= PREVIEW_INTERVAL);
        let read = if due {
            source.read(&mut yuv, size)
        } else {
            source.skip()
        };
        match read {
            Read::Frame(_) if due => {
                let rgba = i420_to_rgba(&yuv, size.0, size.1);
                if let Ok(mut shared) = shared.lock() {
                    shared.frame = Some(Frame {
                        width: size.0,
                        height: size.1,
                        rgba: Arc::new(rgba),
                    });
                    shared.generation += 1;
                }
                last = Some(Instant::now());
                ctx.request_repaint();
            }
            Read::Frame(_) | Read::Idle => {}
            Read::Ended => {
                log::warn!("the camera stopped while a photo was being framed");
                fail(shared, Failure::Unavailable);
                ctx.request_repaint();
                break;
            }
        }
    }
    source.stop();
}

/// Converts the packed YUV 4:2:0 [`Source::read`] writes (Y, then U, then V,
/// both sides even) to straight-alpha RGBA. BT.601 studio range, which is the
/// inverse of what [`crate::camera`] converts to.
pub fn i420_to_rgba(yuv: &[u8], width: usize, height: usize) -> Vec<u8> {
    let luma_len = width * height;
    let chroma_len = (width / 2) * (height / 2);
    let mut out = vec![255u8; luma_len * 4];
    let (Some(luma), Some(u), Some(v)) = (
        yuv.get(..luma_len),
        yuv.get(luma_len..luma_len + chroma_len),
        yuv.get(luma_len + chroma_len..luma_len + 2 * chroma_len),
    ) else {
        return out;
    };
    for row in 0..height {
        for column in 0..width {
            let c = i32::from(luma[row * width + column]) - 16;
            let at = (row / 2) * (width / 2) + column / 2;
            let d = i32::from(u[at]) - 128;
            let e = i32::from(v[at]) - 128;
            let r = (298 * c + 409 * e + 128) >> 8;
            let g = (298 * c - 100 * d - 208 * e + 128) >> 8;
            let b = (298 * c + 516 * d + 128) >> 8;
            let pixel = (row * width + column) * 4;
            out[pixel] = r.clamp(0, 255) as u8;
            out[pixel + 1] = g.clamp(0, 255) as u8;
            out[pixel + 2] = b.clamp(0, 255) as u8;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 2x2 picture with one colour: `y`, `u`, `v`.
    fn solid(y: u8, u: u8, v: u8) -> Vec<u8> {
        vec![y, y, y, y, u, v]
    }

    #[test]
    fn studio_black_and_white_reach_the_ends_of_the_range() {
        let black = i420_to_rgba(&solid(16, 128, 128), 2, 2);
        assert!(black.chunks(4).all(|p| p[..3] == [0, 0, 0] && p[3] == 255));
        let white = i420_to_rgba(&solid(235, 128, 128), 2, 2);
        assert!(white.chunks(4).all(|p| p[..3] == [255, 255, 255]));
    }

    #[test]
    fn a_red_picture_comes_back_red() {
        let red = i420_to_rgba(&solid(81, 90, 240), 2, 2);
        let pixel = &red[..4];
        assert!(
            pixel[0] >= 250 && pixel[1] <= 3 && pixel[2] <= 3,
            "{pixel:?}"
        );
    }

    #[test]
    fn a_preview_in_a_test_opens_no_camera_and_shows_what_it_is_given() {
        let preview = Preview::start(egui::Context::default());
        assert!(preview.latest().is_none());
        assert_eq!(preview.failure(), None);
        preview.offer(Frame {
            width: 2,
            height: 2,
            rgba: Arc::new(vec![255; 16]),
        });
        assert_eq!(preview.latest().map(|frame| frame.width), Some(2));
    }

    #[test]
    fn a_short_buffer_gives_an_opaque_picture_instead_of_a_panic() {
        let rgba = i420_to_rgba(&[0; 3], 2, 2);
        assert_eq!(rgba.len(), 16);
        assert!(rgba.chunks(4).all(|p| p[3] == 255));
    }
}
