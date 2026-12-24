//! Images posées dans le texte : un fichier du projet, un fichier déposé dans
//! la page, une image collée. Chacune prend sa vraie taille, d'après sa
//! densité, sans dépasser la place qu'elle a ([`crate::place`]).

use crate::edit;
use crate::float::{flat, like, settle, unframe};
use crate::layout::{Compat, page_of, twips};
use crate::model::Sheet;
use crate::moving::attr_edit;
use crate::objects::{EMU_PX, max_docpr, nth_figure, picture_run, sniff};
use crate::place::{Held, Kind, Load, Place, Seat, Shift, lay, lost};
use crate::story::{local_index, parse_ref};
use crate::tables::Frame;
use crate::walk::{self, Media};
use crate::xml::{self, is_w, w_attr, w_child, w_in};
use crate::{DOCUMENT, Docx, DocxError, Result, Signature, err};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use roxmltree::Node;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::sync::Arc;

/// Points → EMU.
pub(crate) const EMU_PT: f32 = 12_700.0;
/// Plus haute que cela, en points, une image ne tient pas dans une ligne.
pub(crate) const TALL: f32 = 36.0;
/// Ce que laisse sous elle l'image la plus haute, pour sa légende, en points.
const CAPTION: f32 = 48.0;

/// Une image à poser : ses octets (`data`, en base64) et le nom du fichier
/// d'où elle vient, s'il est connu. Un fichier du projet peut n'être cité que
/// par son chemin (`path`) : [`fill`] en charge les octets.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Picture {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub alt: String,
    #[serde(default, rename = "data", deserialize_with = "octets")]
    pub bytes: Option<Arc<Vec<u8>>>,
    /// Plus large que cela, en pixels, elle s'y ramène.
    #[serde(default)]
    pub max_width: Option<f32>,
}

fn octets<'de, D: Deserializer<'de>>(from: D) -> std::result::Result<Option<Arc<Vec<u8>>>, D::Error> {
    let Some(text) = Option::<String>::deserialize(from)? else { return Ok(None) };
    BASE64.decode(text).map(|b| Some(Arc::new(b))).map_err(serde::de::Error::custom)
}

/// Charge les images qu'une retouche (JSON brut, lots compris) ne cite que par
/// leur chemin : `read` le valide (dans le projet) et rend ses octets. Le moteur
/// ne lit jamais le disque seul, et le journal de la séance rejoue la retouche
/// telle quelle, même si le fichier a changé depuis.
pub fn fill(raw: &mut Value, read: &mut dyn FnMut(&str) -> Result<Vec<u8>>) -> Result<()> {
    let list = match raw.get("op").and_then(Value::as_str) {
        Some("insert_image" | "replace_image") => std::slice::from_mut(raw),
        Some("insert_images") => raw["images"].as_array_mut().map_or(&mut [][..], |v| v),
        Some("batch") => return raw["ops"].as_array_mut().into_iter().flatten().try_for_each(|op| fill(op, read)),
        _ => return Ok(()),
    };
    for picture in list.iter_mut().filter(|p| p.get("data").is_none()) {
        let Some(path) = picture.get("path").and_then(Value::as_str) else { continue };
        picture["data"] = BASE64.encode(read(path)?).into();
    }
    Ok(())
}

/// Une image ajoutée au document : sa relation, et sa place.
#[derive(Debug, Clone, Serialize)]
pub struct Added {
    pub id: String,
    #[serde(flatten)]
    pub seat: Seat,
}

// ------------------------------------------------------------ taille

/// Points par pouce que dit le fichier, en largeur et en hauteur.
fn density(b: &[u8]) -> Option<(f32, f32)> {
    let be16 = |i: usize| b.get(i..i + 2).map(|s| u16::from_be_bytes([s[0], s[1]]));
    let be32 = |i: usize| b.get(i..i + 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]));
    let (x, y) = if b.starts_with(b"\x89PNG") {
        // Le bloc pHYs, avant les pixels, compte en points par mètre.
        let mut i = 8;
        loop {
            match b.get(i + 4..i + 8)? {
                b"pHYs" if b.get(i + 16) == Some(&1) => break (be32(i + 8)? as f32 * 0.0254, be32(i + 12)? as f32 * 0.0254),
                b"pHYs" | b"IDAT" | b"IEND" => return None,
                _ => i = i.checked_add(be32(i)? as usize)?.checked_add(12)?,
            }
        }
    } else if b.starts_with(&[0xFF, 0xD8]) {
        // L'en-tête JFIF compte en points par pouce, ou par centimètre.
        let mut i = 2;
        loop {
            match b.get(i..i + 2)? {
                [0xFF, 0xDA] => return None,
                [0xFF, 0xE0] if b.get(i + 4..i + 9) == Some(b"JFIF\0") => {
                    let unit = match b.get(i + 11)? {
                        1 => 1.0,
                        2 => 2.54,
                        _ => return None,
                    };
                    break (f32::from(be16(i + 12)?) * unit, f32::from(be16(i + 14)?) * unit);
                }
                [0xFF, _] => i += 2 + usize::from(be16(i + 2)?),
                _ => return None,
            }
        }
    } else {
        return None;
    };
    let told = |v: f32| (20.0..=4800.0).contains(&v);
    (told(x) && told(y)).then_some((x, y))
}

/// Vraie taille d'une image, en points : 96 par pouce si le fichier n'en dit
/// rien de croyable, comme Word.
fn natural(bytes: &[u8]) -> Result<(f32, f32)> {
    let Some((_, w, h)) = sniff(bytes) else { return err("format d'image non pris en charge : PNG, JPEG ou GIF") };
    if w == 0 || h == 0 {
        return err("image vide");
    }
    let (x, y) = density(bytes).unwrap_or((96.0, 96.0));
    Ok((w as f32 / x * 72.0, h as f32 / y * 72.0))
}

/// `size` ramenée dans `room`, proportions gardées.
fn fit(size: (f32, f32), room: (f32, f32)) -> (f32, f32) {
    let k = (room.0 / size.0).min(room.1 / size.1).min(1.0);
    (size.0 * k, size.1 * k)
}

fn emu(size: (f32, f32)) -> (u64, u64) {
    let of = |pt: f32| ((pt * EMU_PT).round() as u64).max(EMU_PX);
    (of(size.0), of(size.1))
}

/// La place qu'a une image dans ce paragraphe, en points : la colonne de texte
/// de sa section ou l'intérieur de sa cellule, et la hauteur de la page, moins
/// celle d'une légende.
pub(crate) fn room(docx: &mut Docx, paragraph: &str) -> Result<(f32, f32)> {
    let sheet = docx.sheet()?;
    let flush = Compat::of(docx)?.flush_tables();
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let paras = walk::paragraphs_in(&doc, &story.scope);
    let p = local_index(&paras, &story.local).map(|k| paras[k].node).ok_or_else(|| lost(paragraph))?;
    let (width, height) = if story.part == DOCUMENT {
        column(section_of(p), &sheet)
    } else {
        // Une note ou un en-tête : la dernière section du corps.
        let doc = xml::parse(docx.document_xml())?;
        column(w_child(doc.root_element(), "body").and_then(|b| b.last_element_child()).filter(|n| is_w(*n, "sectPr")), &sheet)
    };
    let cell = crate::tables::room(p, &Frame { styles: &sheet.tables, captions: &sheet.captions, text: width, flush });
    Ok((cell.unwrap_or(width).max(TALL), (height - CAPTION).max(TALL)))
}

/// La section où est `p` : la première dont le saut vient après lui.
fn section_of<'a, 'i>(p: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let block = p.ancestors().find(|n| n.parent().is_some_and(|b| is_w(b, "body")))?;
    block.next_siblings().find_map(|n| if is_w(n, "sectPr") { Some(n) } else { w_in(w_child(n, "pPr"), "sectPr") })
}

/// Largeur d'une colonne de texte de cette section, et hauteur de son texte.
fn column(sect: Option<Node>, sheet: &Sheet) -> (f32, f32) {
    let Some(sect) = sect else { return (468.0, 648.0) };
    let page = page_of(sect, &sheet.styles);
    let cols = w_child(sect, "cols");
    let n = cols.and_then(|c| w_attr(c, "num")).and_then(|v| v.parse::<f32>().ok()).unwrap_or(1.0).max(1.0);
    let gap = cols.and_then(|c| twips(c, "space")).unwrap_or(36.0);
    ((page.width - page.left - page.right - gap * (n - 1.0)) / n, page.height - page.top - page.bottom)
}

// ------------------------------------------------------------- pose

/// Pose l'image à la position `at` du paragraphe.
pub fn insert(docx: &mut Docx, paragraph: &str, at: usize, place: Place, picture: &Picture, tracked: bool, sig: &Signature) -> Result<Added> {
    let (run, id, tall) = write(docx, paragraph, picture, None)?;
    Ok(Added { id, seat: lay(docx, paragraph, at, place, &load(&run, tall), tracked, sig)? })
}

/// Le run d'une image, prêt à poser.
fn load(run: &str, tall: bool) -> Load<'_> {
    Load { kind: Kind::Image, line: run, own: run, tall }
}

/// Pose plusieurs images d'un geste, l'une après l'autre : dans la ligne, ou
/// chacune dans son paragraphe, comme la première.
pub fn insert_all(docx: &mut Docx, paragraph: &str, at: usize, place: Place, pictures: &[Picture], tracked: bool, sig: &Signature) -> Result<Vec<Added>> {
    let mut out: Vec<Added> = Vec::with_capacity(pictures.len());
    for picture in pictures {
        let added = match out.last().map(|a| &a.seat) {
            None => insert(docx, paragraph, at, place, picture, tracked, sig)?,
            Some(last) => insert(docx, &last.paragraph, last.at + 1, if last.own { Place::Own } else { Place::Line }, picture, tracked, sig)?,
        };
        out.push(added);
    }
    Ok(out)
}

/// Remplace la `index`-ième figure du paragraphe par l'image, à la même place
/// et à la même largeur (hauteur d'après ses proportions). En suivi, l'ancienne
/// est barrée et la nouvelle ajoutée juste après, comme Word quand on colle une
/// figure par-dessus une autre. Sans texte de remplacement, elle reprend celui
/// de l'ancienne.
pub fn replace(docx: &mut Docx, paragraph: &str, index: usize, picture: &Picture, tracked: bool, sig: &Signature) -> Result<Added> {
    let (at, old) = nth_figure(docx, paragraph, index)?;
    let picture = Picture { alt: if picture.alt.is_empty() { old.descr.clone() } else { picture.alt.clone() }, ..picture.clone() };
    let (mut run, id, _) = write(docx, paragraph, &picture, (old.cx > 0).then_some((old.cx as f32 / EMU_PT, old.cy as f32 / EMU_PT)))?;
    if old.floats {
        let (_, src) = docx.story_src(paragraph)?;
        let doc = xml::parse(&src)?;
        run = doc.get_node(old.node).map_or(Ok(run.clone()), |old| like(&src, old, &run))?;
    }
    let changes = edit::replace_raw(docx, paragraph, at, at + 1, &run, tracked, sig)?.changes;
    Ok(Added { id, seat: Seat { paragraph: paragraph.to_string(), index, at, changes, own: false } })
}

/// Met les octets de l'image dans le paquet et rend son run, sa relation, et si
/// elle est trop haute pour une ligne de texte. `old` : la taille, en points, de
/// celle qu'elle remplace.
fn write(docx: &mut Docx, paragraph: &str, picture: &Picture, old: Option<(f32, f32)>) -> Result<(String, String, bool)> {
    let Some(bytes) = &picture.bytes else { return err("figure non chargée") };
    let own = natural(bytes)?;
    let (wide, high) = room(docx, paragraph)?;
    let size = match old {
        Some((w, h)) => fit((w, own.1 * w / own.0), (wide, high.max(h))),
        None => fit(own, (picture.max_width.map_or(wide, |px| wide.min(px.max(1.0) * 0.75)), high)),
    };
    let name = std::path::Path::new(&picture.path).file_name().and_then(|n| n.to_str()).unwrap_or_default();
    let descr = if picture.alt.trim().is_empty() { name } else { picture.alt.trim() };
    let (run, id) = picture_run(docx, &parse_ref(paragraph)?.part, bytes.clone(), descr, emu(size))?;
    Ok((run, id, size.1 > TALL))
}

// ------------------------------------------------------ déplacement

/// Porte la `index`-ième image du paragraphe à un autre endroit du même texte,
/// parmi les mots ou entre deux paragraphes. Une image que le texte entourait
/// revient ainsi dans son fil.
pub fn shift(docx: &mut Docx, paragraph: &str, index: usize, to: &Shift, tracked: bool, sig: &Signature) -> Result<Value> {
    let (at, media) = nth_figure(docx, paragraph, index)?;
    let held = Held { paragraph, index, at, len: 1 };
    let seat = if media.floats && !to.copy {
        Some(settle(docx, paragraph, index, Some(to), sig)?)
    } else {
        // Sa légende ne reste pas seule dans leur cadre.
        let tracked = (to.copy || !unframe(docx, paragraph)?) && tracked;
        pull(docx, &held, &media, to, tracked, sig)?
    };
    Ok(held.tell(seat))
}

/// Tire l'image `held` jusqu'à `to`. `None` : elle y est déjà.
pub(crate) fn pull(docx: &mut Docx, held: &Held, media: &Media, to: &Shift, tracked: bool, sig: &Signature) -> Result<Option<Seat>> {
    let (_, src) = docx.story_src(held.paragraph)?;
    let doc = xml::parse(&src)?;
    let run = doc.get_node(media.node).and_then(|n| n.ancestors().find(|a| is_w(*a, "r"))).ok_or_else(|| DocxError("figure introuvable dans le document".into()))?;
    let line = xml::under_root(&xml::open_tag(&src, doc.root_element()), &flat(&src, run)?);
    let doc = xml::parse(&line)?;
    // Chaque dessin a son numéro.
    let mut next = max_docpr(docx)?;
    let mut edits = Vec::new();
    for n in doc.descendants().filter(|n| n.tag_name().name() == "docPr") {
        next += 1;
        edits.extend(attr_edit(&line, n, "id", &next.to_string()));
    }
    let moved = xml::splice(&line, edits)?;
    let doc = xml::parse(&moved)?;
    let run = doc.root_element().first_element_child().map_or(0..0, |r| r.range());
    held.shift(docx, to, &load(&moved[run], media.cy as f32 / EMU_PT > TALL), tracked, sig)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(w: u32, h: u32, phys: Option<(u32, u8)>) -> Vec<u8> {
        let mut b = b"\x89PNG\r\n\x1a\n".to_vec();
        let mut chunk = |kind: &[u8], data: &[u8]| {
            b.extend((data.len() as u32).to_be_bytes());
            b.extend(kind);
            b.extend(data);
            b.extend([0; 4]);
        };
        chunk(b"IHDR", &[&w.to_be_bytes()[..], &h.to_be_bytes(), &[8, 6, 0, 0, 0]].concat());
        chunk(b"sRGB", &[0]);
        if let Some((per, unit)) = phys {
            chunk(b"pHYs", &[&per.to_be_bytes()[..], &per.to_be_bytes(), &[unit]].concat());
        }
        chunk(b"IDAT", &[]);
        b
    }

    fn jpeg(unit: u8, dots: u16) -> Vec<u8> {
        let [a, b] = dots.to_be_bytes();
        let mut out = vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 16, b'J', b'F', b'I', b'F', 0, 1, 1, unit, a, b, a, b, 0, 0];
        // 600 × 300 pixels.
        out.extend([0xFF, 0xC0, 0, 11, 8, 1, 0x2C, 2, 0x58, 3, 0, 0, 0]);
        out
    }

    fn whole((w, h): (f32, f32)) -> (i32, i32) {
        (w.round() as i32, h.round() as i32)
    }

    fn size(bytes: &[u8]) -> (i32, i32) {
        whole(natural(bytes).unwrap())
    }

    #[test]
    fn une_image_a_la_taille_que_dit_sa_densite() {
        assert_eq!(size(&png(960, 480, None)), (720, 360), "96 par pouce, faute de mieux");
        // Capture d'un écran Retina (144 par pouce), figure de matplotlib (300).
        assert_eq!(size(&png(960, 480, Some((5669, 1)))), (480, 240));
        assert_eq!(size(&png(1500, 900, Some((11811, 1)))), (360, 216));
        assert_eq!(size(&png(960, 480, Some((5669, 0)))), (720, 360), "un rapport d'aspect n'est pas une densité");
        assert_eq!(size(&png(960, 480, Some((1, 1)))), (720, 360), "une densité absurde ne compte pas");
        assert_eq!(size(&jpeg(1, 300)), (144, 72));
        assert_eq!(size(&jpeg(2, 118)), (144, 72), "par centimètre");
        assert_eq!(size(&jpeg(0, 1)), (450, 225));
        assert!(natural(b"%PDF-1.7").is_err());
    }

    #[test]
    fn une_image_tient_dans_sa_place() {
        let page = (468.0, 600.0);
        assert_eq!(whole(fit((720.0, 360.0), page)), (468, 234));
        assert_eq!(whole(fit((300.0, 1200.0), page)), (150, 600));
        assert_eq!(whole(fit((100.0, 50.0), page)), (100, 50), "jamais agrandie");
    }
}
