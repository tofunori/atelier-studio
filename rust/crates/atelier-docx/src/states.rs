//! Un état du document, gardé par parties.
//!
//! D'un état au suivant, une retouche ne change que le texte : les figures,
//! presque tout le poids d'un .docx, restent les mêmes octets. Chaque entrée
//! lourde du paquet est donc gardée une seule fois, sous le nom de son
//! empreinte (`parties/<empreinte>`), et un état n'est plus qu'une recette
//! (`etats/<révision>.json`) : ces parties, dans l'ordre, et ce qu'il y a
//! entre elles (en-têtes, petites entrées, répertoire du zip). Bout à bout,
//! elles rendent le fichier à l'octet près : sa révision le vérifie à chaque
//! lecture.
//!
//! Les copies entières d'avant (`<révision>.docx`) se lisent toujours.
//!
//! Tout se fait sous le verrou du document.

use crate::{Result, err, revision_of, write_atomic_as};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use zip::ZipArchive;

const PARTS: &str = "parties";
const RECIPES: &str = "etats";
/// En dessous, une entrée reste dans la recette : un fichier de plus
/// pèserait davantage.
const SMALL: usize = 1024;
/// Au-delà, ce qu'il y a entre deux entrées devient une partie aussi.
const LONG: usize = 64 * 1024;

#[derive(Serialize, Deserialize)]
struct Recipe {
    v: u32,
    /// Taille du fichier entier.
    len: u64,
    pieces: Vec<Piece>,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Piece {
    /// Une partie : son empreinte et sa taille.
    Part { p: String, n: u64 },
    /// Des octets tels quels, en base64.
    Plain { b: String },
}

fn whole(dir: &Path, rev: &str) -> PathBuf {
    dir.join(format!("{rev}.docx"))
}

fn recipe_path(dir: &Path, rev: &str) -> PathBuf {
    dir.join(RECIPES).join(format!("{rev}.json"))
}

/// Une révision vient parfois du panneau : rien d'autre qu'une empreinte ne
/// devient un nom de fichier.
fn is_rev(rev: &str) -> bool {
    !rev.is_empty() && rev.len() <= 64 && rev.bytes().all(|b| b.is_ascii_hexdigit())
}

fn size(p: &Path) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

/// Cet état est-il gardé ? Un fichier vide, laissé par une coupure de
/// courant, ne garde rien.
pub(crate) fn has(dir: &Path, rev: &str) -> bool {
    is_rev(rev) && (size(&recipe_path(dir, rev)) > 0 || size(&whole(dir, rev)) > 0)
}

/// Les révisions de tous les états gardés.
pub(crate) fn all(dir: &Path) -> HashSet<String> {
    let names = |d: PathBuf, ext: &'static str| {
        let full = std::fs::read_dir(d).into_iter().flatten().flatten().filter(|e| e.metadata().is_ok_and(|m| m.len() > 0));
        full.filter_map(move |e| Some(e.file_name().to_str()?.strip_suffix(ext)?.to_string()))
    };
    names(dir.to_path_buf(), ".docx").chain(names(dir.join(RECIPES), ".json")).filter(|r| is_rev(r)).collect()
}

/// Poids d'une copie entière d'avant ; 0 pour un état gardé par parties.
pub(crate) fn whole_weight(dir: &Path, rev: &str) -> u64 {
    size(&whole(dir, rev))
}

/// Poids de toutes les parties gardées.
pub(crate) fn weight(dir: &Path) -> u64 {
    std::fs::read_dir(dir.join(PARTS)).into_iter().flatten().flatten().filter_map(|e| Some(e.metadata().ok()?.len())).sum()
}

/// Où couper le paquet : les données de chaque entrée lourde, et ce qu'il y a
/// entre elles. Les morceaux se suivent sans trou ; `true` : une partie.
fn cut(bytes: &[u8]) -> Vec<(Range<usize>, bool)> {
    let mut heavy: Vec<Range<usize>> = Vec::new();
    if let Ok(mut zip) = ZipArchive::new(Cursor::new(bytes)) {
        for i in 0..zip.len() {
            let Ok(f) = zip.by_index_raw(i) else { continue };
            let (start, len) = (f.data_start() as usize, f.compressed_size() as usize);
            if len >= SMALL && start.checked_add(len).is_some_and(|end| end <= bytes.len()) {
                heavy.push(start..start + len);
            }
        }
    }
    heavy.sort_by_key(|r| r.start);
    let mut out: Vec<(Range<usize>, bool)> = Vec::with_capacity(heavy.len() * 2 + 1);
    let mut at = 0;
    for r in heavy {
        // Deux entrées qui se chevauchent (paquet étrange) : la seconde reste
        // avec ce qui l'entoure.
        if r.start < at {
            continue;
        }
        if r.start > at {
            out.push((at..r.start, r.start - at >= LONG));
        }
        at = r.end;
        out.push((r, true));
    }
    if at < bytes.len() {
        out.push((at..bytes.len(), at == 0 || bytes.len() - at >= LONG));
    }
    out
}

fn print_of(bytes: &[u8]) -> String {
    hex::encode(&Sha256::digest(bytes)[..16])
}

fn read_recipe(dir: &Path, rev: &str) -> Option<Recipe> {
    if !is_rev(rev) {
        return None;
    }
    serde_json::from_slice(&std::fs::read(recipe_path(dir, rev)).ok()?).ok()
}

/// Les parties d'un état gardé dont on a les octets en main, par taille : une
/// partie inchangée se reconnaît en comparant la mémoire, sans recalculer
/// l'empreinte de dizaines de mégaoctets de figures.
struct Near<'a>(HashMap<usize, Vec<(String, &'a [u8])>>);

impl<'a> Near<'a> {
    fn of(dir: &Path, rev: &str, bytes: &'a [u8]) -> Near<'a> {
        let mut map: HashMap<usize, Vec<(String, &[u8])>> = HashMap::new();
        if let Some(recipe) = read_recipe(dir, rev).filter(|r| r.len == bytes.len() as u64) {
            let mut at = 0usize;
            for piece in recipe.pieces {
                match piece {
                    Piece::Part { p, n } => {
                        let end = at + n as usize;
                        let Some(slice) = bytes.get(at..end) else { break };
                        map.entry(slice.len()).or_default().push((p, slice));
                        at = end;
                    }
                    Piece::Plain { b } => at += BASE64.decode(b).map(|b| b.len()).unwrap_or(0),
                }
            }
        }
        Near(map)
    }

    fn print(&self, slice: &[u8]) -> Option<String> {
        self.0.get(&slice.len())?.iter().find(|(_, s)| *s == slice).map(|(p, _)| p.clone())
    }
}

/// Parties déjà relues par ce programme : elles contiennent bien ce que leur
/// nom promet.
static SOUND: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

fn vouched(p: &Path) -> bool {
    SOUND.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|s| s.contains(p))
}

fn vouch(p: &Path) {
    let mut s = SOUND.lock().unwrap_or_else(|e| e.into_inner());
    let s = s.get_or_insert_with(HashSet::new);
    if s.len() > 20_000 {
        s.clear();
    }
    s.insert(p.to_path_buf());
}

/// La partie est-elle là, et intacte ? Tous les états partagent leurs
/// figures : elle est relue une fois par programme, puis crue sur sa taille.
fn sound(p: &Path, slice: &[u8]) -> bool {
    let ok = size(p) == slice.len() as u64 && (vouched(p) || std::fs::read(p).is_ok_and(|b| b == slice));
    if ok {
        vouch(p);
    }
    ok
}

/// Met la partie à l'abri si elle n'y est pas, ou si le disque l'a abîmée.
fn put(folder: &Path, print: &str, slice: &[u8]) -> Result<()> {
    let p = folder.join(print);
    if !sound(&p, slice) {
        write_atomic_as(&p, slice, false)?;
        vouch(&p);
    }
    Ok(())
}

/// L'état `rev`, dont on a les octets, se relirait-il en entier ? Une coupure
/// de courant a pu laisser vide ou tronquée sa recette, ou l'une de ses parties.
fn stands(dir: &Path, rev: &str, bytes: &[u8]) -> bool {
    if size(&whole(dir, rev)) == bytes.len() as u64 {
        return true;
    }
    let Some(recipe) = read_recipe(dir, rev) else { return false };
    let folder = dir.join(PARTS);
    let mut rest = bytes;
    let mut next = |n: usize| rest.split_at_checked(n).map(|(head, tail)| {
        rest = tail;
        head
    });
    let intact = recipe.pieces.iter().all(|piece| match piece {
        Piece::Part { p, n } => next(*n as usize).is_some_and(|slice| sound(&folder.join(p), slice)),
        Piece::Plain { b } => BASE64.decode(b).is_ok_and(|b| next(b.len()) == Some(&b[..])),
    });
    intact && rest.is_empty()
}

/// Garde l'état `rev` (`bytes`), ou le refait s'il est abîmé. `near` : un état
/// déjà gardé dont on a aussi les octets (celui d'avant). `durable` : forcé
/// sur le disque (version arrivée de l'extérieur, version nommée) ; sinon
/// l'état double le document, déjà forcé.
pub(crate) fn keep(dir: &Path, rev: &str, bytes: &[u8], near: Option<(&str, &[u8])>, durable: bool) -> Result<()> {
    if !is_rev(rev) {
        return err("révision illisible");
    }
    if !stands(dir, rev, bytes) {
        let folder = dir.join(PARTS);
        std::fs::create_dir_all(&folder)?;
        std::fs::create_dir_all(dir.join(RECIPES))?;
        let near = near.map(|(r, b)| Near::of(dir, r, b));
        let mut pieces = Vec::new();
        for (range, part) in cut(bytes) {
            let slice = &bytes[range];
            if part {
                let print = near.as_ref().and_then(|n| n.print(slice)).unwrap_or_else(|| print_of(slice));
                put(&folder, &print, slice)?;
                pieces.push(Piece::Part { p: print, n: slice.len() as u64 });
            } else {
                pieces.push(Piece::Plain { b: BASE64.encode(slice) });
            }
        }
        let text = serde_json::to_vec(&Recipe { v: 1, len: bytes.len() as u64, pieces }).map_err(|e| crate::DocxError(format!("historique : {e}")))?;
        write_atomic_as(&recipe_path(dir, rev), &text, false)?;
    }
    if durable { settle(dir, rev) } else { Ok(()) }
}

/// Force un état gardé sur le disque : une coupure ne peut plus l'emporter.
/// Chaque partie d'abord, la recette ensuite.
pub(crate) fn settle(dir: &Path, rev: &str) -> Result<()> {
    let Some(recipe) = read_recipe(dir, rev) else {
        // Copie entière d'avant.
        return Ok(std::fs::File::open(whole(dir, rev))?.sync_all()?);
    };
    let folder = dir.join(PARTS);
    let mut seen = HashSet::new();
    for piece in &recipe.pieces {
        if let Piece::Part { p, .. } = piece
            && seen.insert(p.as_str())
        {
            crate::sync_light(&std::fs::File::open(folder.join(p))?)?;
        }
    }
    // La dernière écriture forcée vide aussi le cache du disque (macOS).
    std::fs::File::open(recipe_path(dir, rev))?.sync_all()?;
    #[cfg(all(unix, not(target_vendor = "apple")))]
    for d in [folder, dir.join(RECIPES), dir.to_path_buf()] {
        if let Ok(d) = std::fs::File::open(d) {
            let _ = d.sync_all();
        }
    }
    Ok(())
}

/// Les octets d'un état gardé, vérifiés.
pub(crate) fn read(dir: &Path, rev: &str) -> Result<Vec<u8>> {
    if !has(dir, rev) {
        return err("version introuvable dans l'historique");
    }
    let sound = |b: &Vec<u8>| revision_of(b) == rev;
    if let Some(b) = std::fs::read(whole(dir, rev)).ok().filter(sound) {
        return Ok(b);
    }
    let recipe = read_recipe(dir, rev);
    let folder = dir.join(PARTS);
    let mut out = Vec::with_capacity(recipe.as_ref().map_or(0, |r| r.len as usize));
    for piece in recipe.into_iter().flat_map(|r| r.pieces) {
        match piece {
            Piece::Part { p, .. } => match std::fs::read(folder.join(&p)) {
                Ok(b) => out.extend_from_slice(&b),
                Err(_) => return err("une partie de cette version manque dans l'historique"),
            },
            Piece::Plain { b } => out.extend(BASE64.decode(b).unwrap_or_default()),
        }
    }
    if sound(&out) { Ok(out) } else { err("cette version est abîmée dans l'historique") }
}

/// Oublie un état ; ses parties partent avec [`sweep`] si plus rien ne les cite.
pub(crate) fn remove(dir: &Path, rev: &str) {
    if is_rev(rev) {
        let _ = std::fs::remove_file(whole(dir, rev));
        let _ = std::fs::remove_file(recipe_path(dir, rev));
    }
}

/// Efface les parties que plus aucun état ne cite, et rend le poids libéré.
/// Une seule recette d'un Atelier plus récent, et rien n'est touché : on ne
/// sait pas ce qu'elle cite.
pub(crate) fn sweep(dir: &Path) -> Result<u64> {
    let mut cited: HashSet<String> = HashSet::new();
    let Ok(recipes) = std::fs::read_dir(dir.join(RECIPES)) else { return Ok(0) };
    for e in recipes {
        let e = e?;
        if !e.file_name().to_str().and_then(|n| n.strip_suffix(".json")).is_some_and(is_rev) {
            continue;
        }
        let text = std::fs::read(e.path())?;
        match serde_json::from_slice::<Recipe>(&text) {
            Ok(r) => cited.extend(r.pieces.into_iter().filter_map(|p| if let Piece::Part { p, .. } = p { Some(p) } else { None })),
            // Même plus du JSON : une coupure de courant l'a emportée, et rien
            // ne la rendra.
            Err(_) if serde_json::from_slice::<serde::de::IgnoredAny>(&text).is_err() => std::fs::remove_file(e.path())?,
            Err(_) => return Ok(0),
        }
    }
    let mut freed = 0;
    for e in std::fs::read_dir(dir.join(PARTS)).into_iter().flatten().flatten() {
        let name = e.file_name();
        if name.to_str().is_some_and(|n| !cited.contains(n)) {
            let len = e.metadata().map(|m| m.len()).unwrap_or(0);
            if std::fs::remove_file(e.path()).is_ok() {
                freed += len;
            }
        }
    }
    Ok(freed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    /// Un paquet avec deux figures lourdes et un texte.
    fn package(text: &str, figures: &[&[u8]]) -> Vec<u8> {
        let mut z = ZipWriter::new(Cursor::new(Vec::new()));
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        z.start_file("[Content_Types].xml", stored).unwrap();
        z.write_all(b"<Types/>").unwrap();
        z.start_file("word/document.xml", SimpleFileOptions::default().compression_method(CompressionMethod::Deflated)).unwrap();
        z.write_all(text.as_bytes()).unwrap();
        for (i, f) in figures.iter().enumerate() {
            z.start_file(format!("word/media/image{i}.png"), stored).unwrap();
            z.write_all(f).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    /// Des octets qui ne se compressent pas.
    fn noise(seed: u64, len: usize) -> Vec<u8> {
        let mut x = seed | 1;
        (0..len)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                x as u8
            })
            .collect()
    }

    fn parts(dir: &Path) -> usize {
        std::fs::read_dir(dir.join(PARTS)).map(|d| d.count()).unwrap_or(0)
    }

    #[test]
    fn a_state_comes_back_byte_for_byte_and_figures_are_kept_once() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let (f1, f2) = (noise(1, 40_000), noise(2, 60_000));
        let text = |n: usize| (0..4000 + n).map(|i| format!("mot{i} ")).collect::<String>();
        let a = package(&text(0), &[&f1, &f2]);
        let b = package(&text(1), &[&f1, &f2]);
        let (ra, rb) = (revision_of(&a), revision_of(&b));
        keep(dir, &ra, &a, None, true).unwrap();
        let first = parts(dir);
        keep(dir, &rb, &b, Some((&ra, &a)), false).unwrap();
        assert_eq!(parts(dir), first + 1, "seul le texte est gardé de nouveau");
        assert_eq!(read(dir, &ra).unwrap(), a);
        assert_eq!(read(dir, &rb).unwrap(), b);
        assert_eq!(all(dir), HashSet::from([ra.clone(), rb.clone()]));

        // Un état oublié ne garde que ce que les autres citent.
        remove(dir, &ra);
        assert!(!has(dir, &ra));
        assert!(sweep(dir).unwrap() > 0);
        assert_eq!(parts(dir), first, "les figures restent : l'autre état les cite");
        assert_eq!(read(dir, &rb).unwrap(), b);
    }

    #[test]
    fn the_print_does_not_depend_on_the_neighbour() {
        let tmp = tempfile::tempdir().unwrap();
        let (near, alone) = (tmp.path().join("a"), tmp.path().join("b"));
        let fig = noise(3, 30_000);
        let (a, b) = (package("un", &[&fig]), package("deux", &[&fig, &fig]));
        keep(&near, &revision_of(&a), &a, None, false).unwrap();
        keep(&near, &revision_of(&b), &b, Some((&revision_of(&a), &a)), false).unwrap();
        keep(&alone, &revision_of(&b), &b, None, false).unwrap();
        let recipe = |d: &Path| std::fs::read(recipe_path(d, &revision_of(&b))).unwrap();
        assert_eq!(recipe(&near), recipe(&alone));
        assert_eq!(parts(&alone), 1, "la même figure deux fois dans le document : une seule partie");
    }

    #[test]
    fn a_damaged_part_is_refused_then_mended_by_the_next_state() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let fig = noise(4, 30_000);
        let a = package("un", &[&fig]);
        let ra = revision_of(&a);
        keep(dir, &ra, &a, None, false).unwrap();
        let p = dir.join(PARTS).join(print_of(&fig));
        let mut bad = fig.clone();
        bad[100] ^= 1;
        std::fs::write(&p, &bad).unwrap();
        assert!(read(dir, &ra).unwrap_err().0.contains("abîmée"), "jamais rendue pour bonne");
        // Un autre lancement du programme : rien n'est encore vérifié.
        *SOUND.lock().unwrap() = None;
        let b = package("deux", &[&fig]);
        keep(dir, &revision_of(&b), &b, Some((&ra, &a)), false).unwrap();
        assert_eq!(read(dir, &ra).unwrap(), a, "la figure refaite répare tous les états qui la citent");
    }

    #[test]
    fn whole_copies_from_before_are_still_read() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let a = package("un", &[&noise(5, 5000)]);
        let ra = revision_of(&a);
        std::fs::write(whole(dir, &ra), &a).unwrap();
        assert!(has(dir, &ra));
        assert_eq!(read(dir, &ra).unwrap(), a);
        settle(dir, &ra).unwrap();
        assert!(all(dir).contains(&ra));
        keep(dir, &ra, &a, None, true).unwrap();
        assert_eq!(parts(dir), 0, "déjà gardée : rien de plus sur le disque");
        remove(dir, &ra);
        assert!(!has(dir, &ra));
    }

    #[test]
    fn a_recipe_from_a_later_atelier_stops_the_sweep() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let a = package("un", &[&noise(6, 5000)]);
        let ra = revision_of(&a);
        keep(dir, &ra, &a, None, false).unwrap();
        let later = recipe_path(dir, "abcdef");
        std::fs::write(&later, br#"{"v":2,"parts":["x"]}"#).unwrap();
        remove(dir, &ra);
        let left = parts(dir);
        assert!(left > 0);
        assert_eq!(sweep(dir).unwrap(), 0);
        assert_eq!(parts(dir), left);
        // Emportée par une coupure, elle n'arrête plus rien.
        std::fs::write(&later, b"").unwrap();
        assert!(sweep(dir).unwrap() > 0);
        assert_eq!((parts(dir), later.exists()), (0, false));
    }

    #[test]
    fn what_a_power_cut_took_is_kept_again() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let fig = noise(8, 30_000);
        let a = package("un", &[&fig]);
        let ra = revision_of(&a);
        let cut = |p: &Path, len: u64| std::fs::OpenOptions::new().write(true).open(p).unwrap().set_len(len).unwrap();
        keep(dir, &ra, &a, None, false).unwrap();
        let part = dir.join(PARTS).join(print_of(&fig));
        for (what, p, len) in [("recette vide", recipe_path(dir, &ra), 0), ("recette tronquée", recipe_path(dir, &ra), 40), ("partie tronquée", part.clone(), 500)] {
            cut(&p, len);
            assert!(read(dir, &ra).is_err(), "{what} : jamais rendue pour bonne");
            assert_eq!(all(dir).contains(&ra), len > 0, "{what}");
            keep(dir, &ra, &a, None, false).unwrap();
            assert_eq!(read(dir, &ra).unwrap(), a, "{what} : refaite dès qu'on a de nouveau ses octets");
        }
        // De la bonne taille, mais vidée ; Atelier a redémarré entre-temps.
        std::fs::write(&part, vec![0; fig.len()]).unwrap();
        SOUND.lock().unwrap().take();
        keep(dir, &ra, &a, None, false).unwrap();
        assert_eq!(read(dir, &ra).unwrap(), a);
        // Une copie entière d'avant, tronquée elle aussi.
        std::fs::write(whole(dir, &ra), &a[..100]).unwrap();
        assert_eq!(read(dir, &ra).unwrap(), a);
    }

    #[test]
    fn only_a_print_names_a_file() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("h");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(tmp.path().join("secret.docx"), b"x").unwrap();
        for rev in ["../secret", "", "..", "a/b", "s18f-3"] {
            assert!(!has(&dir, rev));
            assert!(read(&dir, rev).is_err());
            assert!(keep(&dir, rev, b"x", None, false).is_err());
            remove(&dir, rev);
        }
        assert!(tmp.path().join("secret.docx").is_file());
    }

    #[test]
    fn what_is_not_a_package_is_kept_whole() {
        let tmp = tempfile::tempdir().unwrap();
        let bytes = noise(7, 3000);
        let rev = revision_of(&bytes);
        keep(tmp.path(), &rev, &bytes, None, false).unwrap();
        assert_eq!(read(tmp.path(), &rev).unwrap(), bytes);
        assert_eq!(parts(tmp.path()), 1);
    }
}
