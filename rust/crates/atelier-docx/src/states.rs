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
use std::io::{Cursor, Read};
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
#[serde(deny_unknown_fields)]
struct Recipe {
    v: u32,
    /// Taille du fichier entier.
    len: u64,
    pieces: Vec<Piece>,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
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

// Format v1 : les noms de parties viennent exclusivement de print_of.
// Les noms de révision plus anciens restent acceptés par is_rev.
fn is_print(name: &str) -> bool {
    name.len() == 32 && name.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl Piece {
    fn len(&self) -> Option<usize> {
        match self {
            Self::Part { p, n } if is_print(p) && *n != 0 => usize::try_from(*n).ok(),
            Self::Plain { b } if b.len() % 4 == 0 => {
                let padding = if b.ends_with("==") { 2 } else { usize::from(b.ends_with('=')) };
                (b.len() / 4 * 3).checked_sub(padding)
            }
            _ => None,
        }
    }
}

impl Recipe {
    // Ne jamais réserver de mémoire sur la seule foi de len. Même les
    // recettes qui répètent une figure doivent tomber exactement au bout.
    fn checked_len(&self) -> Option<usize> {
        let len = usize::try_from(self.len).ok()?;
        let total = self.pieces.iter().try_fold(0usize, |at, piece| at.checked_add(piece.len()?))?;
        (len == total && len <= isize::MAX as usize - 2).then_some(len)
    }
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
    if is_rev(rev) { size(&whole(dir, rev)) } else { 0 }
}

/// Poids de toutes les parties gardées.
pub(crate) fn weight(dir: &Path) -> u64 {
    std::fs::read_dir(dir.join(PARTS)).into_iter().flatten().flatten().filter_map(|e| Some(e.metadata().ok()?.len())).fold(0, u64::saturating_add)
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

// Une recette tronquée se refait avec les octets du document. Un JSON
// valide d'un format inconnu reste en place, même si ses champs ressemblent
// à ceux de la v1.
fn parse_recipe(text: &[u8]) -> Result<Option<Recipe>> {
    match serde_json::from_slice::<Recipe>(text) {
        Ok(r) if r.v == 1 => Ok(Some(r)),
        Err(_) if serde_json::from_slice::<serde::de::IgnoredAny>(text).is_err() => Ok(None),
        _ => err("format de recette inconnu dans l'historique"),
    }
}

fn read_recipe(dir: &Path, rev: &str) -> Result<Option<Recipe>> {
    if !is_rev(rev) {
        return err("révision illisible");
    }
    match std::fs::read(recipe_path(dir, rev)) {
        Ok(text) => parse_recipe(&text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// Les parties d'un état gardé dont on a les octets en main, par taille : une
/// partie inchangée se reconnaît en comparant la mémoire, sans recalculer
/// l'empreinte de dizaines de mégaoctets de figures.
struct Near<'a>(HashMap<usize, Vec<(String, &'a [u8])>>);

impl<'a> Near<'a> {
    fn of(dir: &Path, rev: &str, bytes: &'a [u8]) -> Near<'a> {
        let mut map: HashMap<usize, Vec<(String, &[u8])>> = HashMap::new();
        // Un nom plausible dans une recette modifiée ne prouve pas que
        // cette partie contient la tranche. À froid on recalcule l'empreinte.
        if is_rev(rev) && vouched(&recipe_path(dir, rev))
            && let Ok(Some(recipe)) = read_recipe(dir, rev)
            && recipe.checked_len() == Some(bytes.len())
        {
            let mut at = 0usize;
            for piece in recipe.pieces {
                let Some(end) = piece.len().and_then(|n| at.checked_add(n)) else { return Near(HashMap::new()) };
                let Some(slice) = bytes.get(at..end) else { return Near(HashMap::new()) };
                if let Piece::Part { p, .. } = piece {
                    map.entry(slice.len()).or_default().push((p, slice));
                }
                at = end;
            }
        }
        Near(map)
    }

    fn print(&self, slice: &[u8]) -> Option<String> {
        self.0.get(&slice.len())?.iter().find(|(_, s)| *s == slice).map(|(p, _)| p.clone())
    }
}

// Le nom et la taille ne suffisent pas : une réécriture en place peut
// même remettre la date de modification d'origine. Sous Unix, surveiller
// aussi la date de changement de l'inode, et son remplacement. Ailleurs,
// relire si cette information manque.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Mark {
    len: u64,
    modified: std::time::SystemTime,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
}

fn mark(path: &Path) -> Option<Mark> {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    Some(Mark {
        len: meta.len(),
        modified: meta.modified().ok()?,
        #[cfg(unix)]
        identity: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()),
    })
}

// Au plus 1 Mio de noms. Un chemin long reste admis, sans être mémorisé.
const MAX_MARKS: usize = 2048;
const MAX_PATH_BYTES: usize = 512;
type Marks = HashMap<PathBuf, Mark>;
static SOUND: Mutex<Option<Marks>> = Mutex::new(None);

fn remember(marks: &mut Marks, path: &Path, mark: Mark) {
    if path.as_os_str().len() > MAX_PATH_BYTES {
        return;
    }
    if marks.len() >= MAX_MARKS && !marks.contains_key(path) {
        marks.clear();
    }
    marks.insert(path.to_path_buf(), mark);
}

fn known(path: &Path, current: Mark) -> bool {
    cfg!(unix) && SOUND.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|s| s.get(path)) == Some(&current)
}

fn vouched(path: &Path) -> bool {
    mark(path).is_some_and(|m| known(path, m))
}

fn vouch(path: &Path) {
    if let Some(m) = mark(path) {
        remember(SOUND.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Marks::new), path, m);
    }
}

/// À froid, comparer par blocs au lieu d'allouer une deuxième figure.
fn sound(p: &Path, slice: &[u8], trusted: bool) -> bool {
    let Some(before) = mark(p) else { return false };
    if before.len != slice.len() as u64 {
        return false;
    }
    // Une recette inconnue pourrait désigner une AUTRE partie intacte,
    // de même taille. Dans ce cas, comparer même si la partie est en cache.
    if trusted && known(p, before) {
        return true;
    }
    let Ok(mut file) = std::fs::File::open(p) else { return false };
    let mut block = [0; 32 * 1024];
    for chunk in slice.chunks(block.len()) {
        let buf = &mut block[..chunk.len()];
        if file.read_exact(buf).is_err() || buf != chunk {
            return false;
        }
    }
    if !matches!(file.read(&mut [0]), Ok(0)) {
        return false;
    }
    remember(SOUND.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Marks::new), p, before);
    true
}

/// Met la partie à l'abri si elle n'y est pas, ou si le disque l'a abîmée.
fn put(folder: &Path, print: &str, slice: &[u8]) -> Result<()> {
    let p = folder.join(print);
    if !sound(&p, slice, true) {
        write_atomic_as(&p, slice, false)?;
        vouch(&p);
    }
    Ok(())
}

/// L'état `rev`, dont on a les octets, se relirait-il en entier ? Une coupure
/// de courant a pu laisser vide ou tronquée sa recette, ou l'une de ses parties.
fn stands(dir: &Path, rev: &str, bytes: &[u8], recipe: &Recipe) -> bool {
    if recipe.checked_len() != Some(bytes.len()) {
        return false;
    }
    let path = recipe_path(dir, rev);
    let trusted = vouched(&path);
    let folder = dir.join(PARTS);
    let mut rest = bytes;
    for piece in &recipe.pieces {
        let Some((slice, tail)) = piece.len().and_then(|n| rest.split_at_checked(n)) else { return false };
        let ok = match piece {
            Piece::Part { p, .. } => sound(&folder.join(p), slice, trusted),
            Piece::Plain { b } => BASE64.decode(b).is_ok_and(|data| data == slice),
        };
        if !ok {
            return false;
        }
        rest = tail;
    }
    if !trusted {
        vouch(&path);
    }
    rest.is_empty()
}

/// Garde l'état `rev` (`bytes`), ou le refait s'il est abîmé. `near` : un état
/// déjà gardé dont on a aussi les octets (celui d'avant). `durable` : forcé
/// sur le disque (version arrivée de l'extérieur, version nommée) ; sinon
/// l'état double le document, déjà forcé.
pub(crate) fn keep(dir: &Path, rev: &str, bytes: &[u8], near: Option<(&str, &[u8])>, durable: bool) -> Result<()> {
    if !is_rev(rev) {
        return err("révision illisible");
    }
    let old = whole(dir, rev);
    if !bytes.is_empty() && sound(&old, bytes, true) {
        if durable {
            std::fs::File::open(old)?.sync_all()?;
        }
        return Ok(());
    }
    if !read_recipe(dir, rev)?.is_some_and(|recipe| stands(dir, rev, bytes, &recipe)) {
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
        let path = recipe_path(dir, rev);
        write_atomic_as(&path, &text, false)?;
        vouch(&path);
    }
    if durable { settle(dir, rev) } else { Ok(()) }
}

/// Force un état gardé sur le disque : une coupure ne peut plus l'emporter.
/// Chaque partie d'abord, la recette ensuite.
pub(crate) fn settle(dir: &Path, rev: &str) -> Result<()> {
    let Some(recipe) = read_recipe(dir, rev)? else {
        // Copie entière d'avant.
        return Ok(std::fs::File::open(whole(dir, rev))?.sync_all()?);
    };
    if recipe.checked_len().is_none() {
        return err("cette version est abîmée dans l'historique");
    }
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
    let old = whole(dir, rev);
    if let Ok(b) = std::fs::read(&old) {
        if revision_of(&b) == rev {
            return Ok(b);
        }
        if let Some(marks) = SOUND.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            marks.remove(&old);
        }
    }
    const DAMAGED: &str = "cette version est abîmée dans l'historique";
    let Some(recipe) = read_recipe(dir, rev)? else { return err(DAMAGED) };
    let Some(len) = recipe.checked_len() else { return err(DAMAGED) };
    let folder = dir.join(PARTS);
    // Vérifier aussi les tailles réelles avant la réservation : len et n
    // peuvent être tous deux faux, même si la somme semble cohérente.
    for piece in &recipe.pieces {
        if let Piece::Part { p, n } = piece {
            let Ok(meta) = std::fs::symlink_metadata(folder.join(p)) else {
                return err("une partie de cette version manque dans l'historique");
            };
            if !meta.is_file() || meta.len() != *n {
                return err(DAMAGED);
            }
        }
    }
    let mut out = Vec::new();
    // decode_vec peut réserver jusqu'à deux octets de bourrage en plus.
    // Laisser aussi une place pour le contrôle de fin de read_to_end.
    if out.try_reserve_exact(len + 2).is_err() {
        return err("cette version est trop volumineuse pour être relue");
    }
    for piece in &recipe.pieces {
        match piece {
            Piece::Part { p, n } => {
                let file = std::fs::File::open(folder.join(p))?;
                if file.take(*n).read_to_end(&mut out)? as u64 != *n {
                    return err(DAMAGED);
                }
            }
            Piece::Plain { b } => {
                if BASE64.decode_vec(b, &mut out).is_err() {
                    return err(DAMAGED);
                }
            }
        }
    }
    if out.len() == len && revision_of(&out) == rev {
        return Ok(out);
    }
    // Même si le système de fichiers arrondit les dates, ne plus faire
    // confiance aux parties d'un état dont la révision vient d'échouer.
    if let Some(marks) = SOUND.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        marks.remove(&recipe_path(dir, rev));
        for piece in recipe.pieces {
            if let Piece::Part { p, .. } = piece {
                marks.remove(&folder.join(p));
            }
        }
    }
    err(DAMAGED)
}

/// Oublie un état ; ses parties partent avec [`sweep`] si plus rien ne les cite.
pub(crate) fn remove(dir: &Path, rev: &str) {
    if !is_rev(rev) {
        return;
    }
    let recipe = recipe_path(dir, rev);
    match read_recipe(dir, rev) {
        Ok(Some(r)) if r.checked_len().is_some() => {}
        Ok(None) if size(&recipe) == 0 => {}
        _ => return, // conserver le format inconnu, comme dans sweep
    }
    let _ = std::fs::remove_file(whole(dir, rev));
    let _ = std::fs::remove_file(recipe);
}

/// Efface les parties que plus aucun état ne cite, et rend le poids libéré.
/// Une seule recette d'un Atelier plus récent, et rien n'est touché : on ne
/// sait pas ce qu'elle cite.
pub(crate) fn sweep(dir: &Path) -> Result<u64> {
    let mut cited: HashSet<String> = HashSet::new();
    let Ok(recipes) = std::fs::read_dir(dir.join(RECIPES)) else { return Ok(0) };
    let mut torn = Vec::new();
    for e in recipes {
        let e = e?;
        let name = e.file_name();
        let Some(name) = name.to_str() else { return Ok(0) };
        let Some(rev) = name.strip_suffix(".json") else { continue };
        if !is_rev(rev) || !e.file_type()?.is_file() {
            return Ok(0);
        }
        let text = std::fs::read(e.path())?;
        match parse_recipe(&text) {
            Ok(Some(r)) if r.checked_len().is_some() => {
                cited.extend(r.pieces.into_iter().filter_map(|p| if let Piece::Part { p, .. } = p { Some(p) } else { None }));
            }
            // Une recette vide ne garde rien. Un fichier non vide illisible
            // peut en revanche appartenir à un format que l'on ne connaît pas.
            Ok(None) if text.is_empty() => torn.push(e.path()),
            _ => return Ok(0),
        }
    }
    // Ne retirer les recettes tronquées qu'une fois le tour complet fait.
    for path in torn {
        std::fs::remove_file(path)?;
    }
    let mut freed = 0u64;
    for e in std::fs::read_dir(dir.join(PARTS)).into_iter().flatten().flatten() {
        let name = e.file_name();
        if name.to_str().is_some_and(|n| is_print(n) && !cited.contains(n)) && e.file_type()?.is_file() {
            let len = e.metadata().map(|m| m.len()).unwrap_or(0);
            if std::fs::remove_file(e.path()).is_ok() {
                freed = freed.saturating_add(len);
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
    fn impossible_lengths_and_invalid_parts_never_drive_an_allocation_or_a_path() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let bytes = b"abc";
        let rev = revision_of(bytes);
        let print = print_of(bytes);
        keep(dir, &rev, bytes, None, false).unwrap();
        let path = recipe_path(dir, &rev);
        std::fs::write(dir.join("foreign"), bytes).unwrap();
        for (len, pieces) in [
            (u64::MAX, serde_json::json!([{"p":print,"n":3}])),
            (3, serde_json::json!([{"b":"YQ=="},{"p":print,"n":u64::MAX}])),
            (1 << 45, serde_json::json!([{"p":print,"n":1u64<<45}])),
            (3, serde_json::json!([{"p":"../foreign","n":3}])),
            (3, serde_json::json!([{"p":print,"n":2}])),
            (3, serde_json::json!([{"b":"!!!!"}])),
        ] {
            let bad = serde_json::json!({"v":1,"len":len,"pieces":pieces});
            std::fs::write(&path, bad.to_string()).unwrap();
            vouch(&path); // exercer aussi les calculs du voisin à chaud
            assert!(Near::of(dir, &rev, bytes).0.is_empty());
            assert!(read(dir, &rev).is_err());
            keep(dir, &rev, bytes, None, true).unwrap();
            assert_eq!(read(dir, &rev).unwrap(), bytes);
        }
        assert_eq!(std::fs::read(dir.join("foreign")).unwrap(), bytes);
    }

    #[test]
    fn a_cached_part_changed_without_resizing_is_repaired_in_the_same_process() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let bytes = noise(13, 100_000);
        let rev = revision_of(&bytes);
        keep(dir, &rev, &bytes, None, false).unwrap();
        let part = dir.join(PARTS).join(print_of(&bytes));
        let damaged = vec![0; bytes.len()];
        std::fs::write(&part, &damaged).unwrap();
        std::fs::File::open(&part).unwrap().set_modified(std::time::UNIX_EPOCH).unwrap();
        keep(dir, &rev, &bytes, None, false).unwrap();
        assert_eq!(read(dir, &rev).unwrap(), bytes);

        // Date trop grossière pour déceler un changement : la révision reste
        // obligatoire et son échec retire la marque sans redémarrage.
        std::fs::write(&part, &damaged).unwrap();
        vouch(&part);
        assert!(read(dir, &rev).is_err());
        keep(dir, &rev, &bytes, None, true).unwrap();
        assert_eq!(read(dir, &rev).unwrap(), bytes);
    }

    #[test]
    fn a_changed_recipe_cannot_borrow_another_states_cached_figure() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let (a, b) = (noise(15, 4096), noise(17, 4096));
        let (ra, rb) = (revision_of(&a), revision_of(&b));
        keep(dir, &ra, &a, None, false).unwrap();
        keep(dir, &rb, &b, None, false).unwrap();
        let path = recipe_path(dir, &ra);
        std::fs::copy(recipe_path(dir, &rb), &path).unwrap();
        std::fs::File::open(&path).unwrap().set_modified(std::time::UNIX_EPOCH).unwrap();
        assert!(Near::of(dir, &ra, &a).0.is_empty());
        keep(dir, &ra, &a, None, true).unwrap();
        assert_eq!(read(dir, &ra).unwrap(), a);
        assert_eq!(read(dir, &rb).unwrap(), b);
    }

    #[test]
    fn a_legacy_copy_of_the_right_size_still_needs_the_right_contents() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let bytes = b"legacy";
        let rev = revision_of(bytes);
        let path = whole(dir, &rev);
        std::fs::write(&path, b"broken").unwrap();
        vouch(&path);
        assert!(read(dir, &rev).is_err());
        keep(dir, &rev, bytes, None, true).unwrap();
        assert_eq!(read(dir, &rev).unwrap(), bytes);
    }

    #[test]
    fn unknown_formats_stop_cleanup_even_when_they_look_like_version_one() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let a = noise(21, 4096);
        let rev = revision_of(&a);
        keep(dir, &rev, &a, None, false).unwrap();
        let torn = recipe_path(dir, "abc");
        std::fs::write(&torn, b"").unwrap();
        let path = recipe_path(dir, &rev);
        for json in [
            r#"{"v":2,"len":0,"pieces":[]}"#,
            r#"{"v":1,"len":0,"pieces":[],"other":[]}"#,
            r#"{"v":1,"len":0,"pieces":[{"b":"","other":true}]}"#,
        ] {
            std::fs::write(&path, json).unwrap();
            assert!(read(dir, &rev).is_err());
            assert!(keep(dir, &rev, &a, None, false).is_err());
            assert!(settle(dir, &rev).is_err());
            remove(dir, &rev);
            assert_eq!(sweep(dir).unwrap(), 0);
            assert_eq!(std::fs::read_to_string(&path).unwrap(), json);
            assert!(torn.exists());
            assert_eq!(parts(dir), 1);
        }
        std::fs::write(&path, b"foreign format").unwrap();
        remove(dir, &rev);
        assert_eq!(sweep(dir).unwrap(), 0);
        assert_eq!(std::fs::read(&path).unwrap(), b"foreign format");
        let foreign = recipe_path(dir, "manifest");
        std::fs::rename(&path, &foreign).unwrap();
        assert_eq!(sweep(dir).unwrap(), 0);
        std::fs::remove_file(foreign).unwrap();
        let note = dir.join(PARTS).join("note.txt");
        std::fs::write(&note, b"keep").unwrap();
        assert_eq!(sweep(dir).unwrap(), a.len() as u64);
        assert!(note.exists());
    }

    #[test]
    fn the_validation_cache_bounds_both_count_and_path_lengths() {
        let tmp = tempfile::NamedTempFile::new().unwrap();
        let mut marks = Marks::new();
        let m = mark(tmp.path()).unwrap();
        remember(&mut marks, Path::new(&"x".repeat(MAX_PATH_BYTES + 1)), m);
        assert!(marks.is_empty());
        for i in 0..MAX_MARKS {
            let name = format!("{i:0width$}", width = MAX_PATH_BYTES);
            remember(&mut marks, Path::new(&name), m);
            assert!(marks.len() <= MAX_MARKS);
        }
        assert_eq!(marks.len(), MAX_MARKS);
        assert!(marks.keys().map(|k| k.as_os_str().len()).sum::<usize>() <= 1024 * 1024);
        remember(&mut marks, Path::new("extra"), m);
        assert!(marks.len() <= MAX_MARKS);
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
