//! Small pictures drawn without any outside program: an SVG figure, or a PNG
//! brought down to size. The same on a Mac and on Linux.
use resvg::{tiny_skia, usvg};
use std::sync::{Arc, OnceLock};

/// A figure larger than this is not drawn for a thumbnail.
const MAX_SVG: usize = 16 * 1024 * 1024;
/// A picture of more pixels than this is not opened.
const MAX_PIXELS: u64 = 120_000_000;

/// The system's fonts, listed once: the axes and titles of a figure use them.
fn fonts() -> Arc<usvg::fontdb::Database> {
    static FONTS: OnceLock<Arc<usvg::fontdb::Database>> = OnceLock::new();
    FONTS.get_or_init(|| {
        let mut fonts = usvg::fontdb::Database::new();
        fonts.load_system_fonts();
        let have = |name: &str| fonts.faces().any(|face| face.families.iter().any(|(family, _)| family == name));
        let sans = ["Helvetica Neue", "Helvetica", "Arial", "Liberation Sans", "DejaVu Sans"].into_iter().find(|name| have(name));
        if let Some(sans) = sans { fonts.set_sans_serif_family(sans); }
        Arc::new(fonts)
    }).clone()
}

/// `work` on a thread of its own: a figure nested without end, or one the
/// renderer gives up on, costs that thread and not the gateway.
fn apart(work: impl FnOnce() -> Option<Vec<u8>> + Send + 'static) -> Option<Vec<u8>> {
    std::thread::Builder::new().stack_size(32 * 1024 * 1024).spawn(work).ok()?.join().ok()?
}

/// The figure as a PNG whose long side is `long`, on white like the page it
/// is meant for. Nothing outside the file is read.
pub fn svg(data: Vec<u8>, long: u32) -> Option<Vec<u8>> {
    if data.len() > MAX_SVG { return None; }
    apart(move || {
        let mut options = usvg::Options { fontdb: fonts(), font_family: "Helvetica".into(), ..Default::default() };
        options.image_href_resolver.resolve_string = Box::new(|_, _| None);
        let tree = usvg::Tree::from_data(&data, &options).ok()?;
        let size = tree.size();
        let scale = long as f32 / size.width().max(size.height());
        let side = |length: f32| ((length * scale).round() as u32).clamp(1, long);
        let (width, height) = (side(size.width()), side(size.height()));
        let mut page = tiny_skia::Pixmap::new(width, height)?;
        page.fill(tiny_skia::Color::WHITE);
        let fit = tiny_skia::Transform::from_scale(width as f32 / size.width(), height as f32 / size.height());
        resvg::render(&tree, fit, &mut page.as_mut());
        page.encode_png().ok()
    })
}

/// A PNG whose long side is at most `long`. Each point is the mean of those
/// it stands for, so the thin lines of a figure stay.
pub fn png(data: Vec<u8>, long: u32) -> Option<Vec<u8>> {
    // Width and height, from the header: a picture too large is not unpacked.
    let side = |at: usize| Some(u64::from(u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?)));
    if side(16)?.checked_mul(side(20)?)? > MAX_PIXELS { return None; }
    apart(move || {
        let from = tiny_skia::Pixmap::decode_png(&data).ok()?;
        let (w, h) = (from.width(), from.height());
        if w.max(h) <= long { return Some(data); }
        let scaled = |side: u32| ((u64::from(side) * u64::from(long)) / u64::from(w.max(h))).max(1) as u32;
        let (width, height) = (scaled(w), scaled(h));
        let mut to = tiny_skia::Pixmap::new(width, height)?;
        let bounds = |at: u32, count: u32, side: u32| {
            let start = u64::from(at) * u64::from(side) / u64::from(count);
            let end = (u64::from(at + 1) * u64::from(side) / u64::from(count)).max(start + 1);
            (start as usize, end as usize)
        };
        let (source, row) = (from.data(), w as usize * 4);
        for (y, line) in to.data_mut().chunks_exact_mut(width as usize * 4).enumerate() {
            let (top, bottom) = bounds(y as u32, height, h);
            for (x, point) in line.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                let (left, right) = bounds(x as u32, width, w);
                let mut sum = [0u32; 4];
                for source in source.chunks_exact(row).take(bottom).skip(top) {
                    for pixel in source[left * 4..right * 4].as_chunks::<4>().0 {
                        for (sum, value) in sum.iter_mut().zip(pixel) { *sum += u32::from(*value); }
                    }
                }
                let count = ((bottom - top) * (right - left)) as u32;
                for (value, sum) in point.iter_mut().zip(sum) { *value = ((sum + count / 2) / count) as u8; }
            }
        }
        to.encode_png().ok()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open(png: &[u8]) -> tiny_skia::Pixmap { tiny_skia::Pixmap::decode_png(png).unwrap() }

    #[test]
    fn a_figure_is_drawn_on_white_at_its_own_proportions() {
        let figure = br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="100" width="100" height="100" fill="#204060"/><image href="file:///etc/passwd" width="10" height="10"/></svg>"##;
        let drawn = open(&svg(figure.to_vec(), 480).unwrap());
        assert_eq!((drawn.width(), drawn.height()), (480, 240));
        let at = |x, y| { let p = drawn.pixel(x, y).unwrap(); (p.red(), p.green(), p.blue(), p.alpha()) };
        assert_eq!(at(20, 120), (255, 255, 255, 255));
        assert_eq!(at(400, 120), (0x20, 0x40, 0x60, 255));
        assert!(svg(b"<svg".to_vec(), 480).is_none());
        assert!(svg(vec![b' '; MAX_SVG + 1], 480).is_none());
    }

    #[test]
    fn a_picture_comes_down_to_size_and_keeps_its_thin_lines() {
        let mut wide = tiny_skia::Pixmap::new(1920, 960).unwrap();
        wide.fill(tiny_skia::Color::WHITE);
        // One black column in four.
        for (at, pixel) in wide.pixels_mut().iter_mut().enumerate() {
            if at % 1920 % 4 == 0 { *pixel = tiny_skia::PremultipliedColorU8::from_rgba(0, 0, 0, 255).unwrap(); }
        }
        let seen = open(&png(wide.encode_png().unwrap(), 480).unwrap());
        assert_eq!((seen.width(), seen.height()), (480, 240));
        assert!(seen.pixels().iter().all(|p| p.red() == 191 && p.alpha() == 255), "{:?}", seen.pixel(3, 3));
        let small = tiny_skia::Pixmap::new(20, 10).unwrap().encode_png().unwrap();
        assert_eq!(png(small.clone(), 480).unwrap(), small, "déjà petite : telle quelle");
        assert!(png(b"\x89PNG\r\n\x1a\n".to_vec(), 480).is_none());
    }
}
