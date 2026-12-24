//! Lecture et retouche chirurgicale des .docx.
//!
//! Principe : le paquet (zip) et chaque partie XML restent identiques à
//! l'octet près, sauf les passages que l'on touche. Les retouches sont des
//! épissures de texte sur le XML d'origine (positions données par roxmltree),
//! jamais une resérialisation : styles, champs Zotero, figures, équations,
//! espaces de noms et attributs inconnus traversent l'aller-retour intacts.
//! Les entrées du zip non modifiées sont recopiées brutes (`raw_copy_file`).
//!
//! - [`model`] : vue du document (paragraphes, segments, suivis, commentaires).
//! - [`lists`] : numéros et puces des listes, comptés comme Word ;
//!   [`list_edit`] : les mettre, les retirer, changer de niveau.
//! - [`review`] : accepter ou refuser un suivi.
//! - [`edit`] : remplacer un passage, en suivi ou non.
//! - [`comments`] : ajouter, répondre, résoudre, supprimer un commentaire.
//! - [`drafts`] : brouillons de réponse de l'agent, hors du document.
//! - [`feedback`] : retour d'un relecteur posé sur le .tex dont le .docx est issu.
//! - [`structure`] : Entrée et retour arrière entre paragraphes.
//! - [`erase`] : effacer d'un geste des paragraphes et des tableaux.
//! - [`format`] : police, taille, gras…, style et alignement.
//! - [`ops`] : une retouche en JSON (panneau et agent), et le texte pour l'agent.
//! - `batch` : un lot de retouches, sans relire tout le document à chacune.
//! - [`objects`] : appels de note insérés, images lues, remplacées, effacées.
//! - [`picture`] : images posées dans le texte, ou déplacées dans une ligne.
//! - [`place`] : où se pose un objet, image ou équation, et comment il se déplace.
//! - [`table`] : lignes (en suivi) et colonnes de tableau.
//! - [`tables`] : forme des tableaux (fusions, bordures, largeurs) pour le panneau.
//! - [`math`] : équations (OMML) ↔ LaTeX.
//! - [`equation`] : équations posées dans le texte, corrigées, déplacées.
//! - `gesture` : les suivis d'une image ou d'une équation, réunis par geste.
//! - `field` : champs de Word et signets (numéros, renvois, tables) : lus, écrits.
//! - [`crossref`] : renvois à une figure, un tableau ou une équation.
//! - [`paste`] : collage riche (mise en forme de base, équations).
//! - [`story`] : corps, notes, en-têtes et pieds de page, chacun dans sa partie.
//! - [`check`] : contrôle à chaque écriture (ce que Word refuserait).
//! - [`history`] : versions reçues et annuler / rétablir, sur disque.
//! - `states` : chaque état du document, gardé par parties (une figure n'y
//!   pèse qu'une fois) ; [`trail`] : le fil de ces états, lu en versions.
//! - [`compare`] : ce qu'une version a changé, montré dans son texte ; `gist` :
//!   la même chose en quelques mots.
//! - [`versions`] : copies à côté du document (nouvelle, reçue, d'avant).
//! - [`identity`] : famille, dernier enregistrement et signatures d'un
//!   document, sans l'ouvrir en entier.
//! - [`triage`] : tri des suivis par nature (fond, nombres, ponctuation, espaces).
//! - `views` : ce que la Lecture et l'Original ne montrent pas.
//! - [`spaces`] : l'espace que Word montre entre deux paragraphes.

mod batch;
pub mod bilan;
mod blend;
pub mod caption;
pub mod caption_edit;
pub mod bookmark;
pub mod chart;
pub mod cite;
pub mod check;
pub mod comments;
pub mod crossref;
pub mod drafts;
pub mod marks;
pub mod edit;
pub mod equation;
pub mod erase;
pub mod feedback;
mod field;
pub mod figure;
pub mod float;
mod gesture;
pub mod layout;
pub mod link;
pub mod list_edit;
pub mod lists;
pub mod math;
mod math_track;
mod mention;
pub mod model;
mod moving;
pub mod new;
pub mod margins;
mod numbered;
mod numbering;
mod recount;
pub mod objects;
pub mod picture;
pub mod place;
pub mod review;
pub mod sections;
pub mod session;
pub mod shapes;
pub mod spaces;
pub mod structure;
pub mod format;
pub mod history;
mod states;
pub mod trail;
mod gist;
mod header_tabs;
pub mod compare;
pub mod identity;
pub mod versions;
pub mod ops;
pub mod paste;
pub mod preview;
pub mod story;
pub mod style_edit;
pub mod table;
mod table_draft;
pub mod table_edit;
pub mod table_move;
pub mod table_style;
pub mod tables;
pub mod toc;
pub mod triage;
pub mod typed;
pub mod unread;
mod views;
mod walk;
mod xml;

use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::SystemTime;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub use model::DocModel;

pub const DOCUMENT: &str = "word/document.xml";
pub const COMMENTS: &str = "word/comments.xml";
pub const COMMENTS_EXT: &str = "word/commentsExtended.xml";
pub(crate) const NUMBERING: &str = "word/numbering.xml";
pub(crate) const STYLES: &str = "word/styles.xml";
pub(crate) const SETTINGS: &str = "word/settings.xml";
pub(crate) const THEME: &str = "word/theme/theme1.xml";
pub(crate) const CONTENT_TYPES: &str = "[Content_Types].xml";

#[derive(Debug)]
pub struct DocxError(pub String);

impl fmt::Display for DocxError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for DocxError {}

impl From<zip::result::ZipError> for DocxError {
    fn from(e: zip::result::ZipError) -> Self {
        DocxError(format!("zip : {e}"))
    }
}

impl From<std::io::Error> for DocxError {
    fn from(e: std::io::Error) -> Self {
        DocxError(format!("fichier : {e}"))
    }
}

pub type Result<T> = std::result::Result<T, DocxError>;

pub(crate) fn err<T>(msg: impl Into<String>) -> Result<T> {
    Err(DocxError(msg.into()))
}

/// Auteur et date d'une retouche (suivi ou commentaire).
#[derive(Clone, Debug)]
pub struct Signature {
    pub author: String,
    pub initials: String,
    /// Comme Word : l'heure LOCALE suivie de « Z » (`2026-10-19T14:00:00Z`
    /// à Montréal pour 19 h UTC). Word l'affiche telle quelle : une vraie
    /// heure UTC paraîtrait décalée de 4 ou 5 h chez le relecteur.
    pub date: String,
    /// La vraie heure UTC, pour les parties qui la demandent
    /// (`commentsExtensible.xml`).
    pub date_utc: String,
}

impl Signature {
    pub fn now(author: &str) -> Self {
        Signature { author: author.to_string(), initials: initials(author), date: word_now(), date_utc: iso_now() }
    }
}

pub fn initials(name: &str) -> String {
    let s: String = name.split_whitespace().filter_map(|w| w.chars().find(|c| c.is_alphabetic())).collect();
    if s.is_empty() { "?".into() } else { s.to_uppercase() }
}

/// Date UTC courante, ISO 8601 sans fraction.
pub fn iso_now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Date courante telle que Word l'écrit dans `w:date` : heure locale, « Z ».
pub fn word_now() -> String {
    chrono::Local::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Un .docx ouvert en mémoire. Les parties lues sont gardées en cache ;
/// seules les parties modifiées sont réécrites à l'enregistrement.
#[derive(Clone)]
pub struct Docx {
    /// Le paquet tel qu'ouvert, partagé entre les copies (états gardés
    /// pour annuler dans une séance du panneau).
    bytes: Arc<Vec<u8>>,
    /// Empreinte de `bytes`, calculée une fois pour toutes les copies : des
    /// figures en font des dizaines de mégaoctets.
    digest: Arc<OnceLock<String>>,
    /// Compteur de retouches effectives (une partie qui change vraiment).
    edits: u64,
    names: Vec<String>,
    parts: BTreeMap<String, String>,
    dirty: BTreeSet<String>,
    /// Parties binaires ajoutées (images insérées), partagées entre les copies.
    binaries: BTreeMap<String, Arc<Vec<u8>>>,
    /// Styles, thème et listes déjà lus ; oubliés quand l'un d'eux change.
    sheet: Option<Arc<model::Sheet>>,
    /// Dans l'extrait où se joue un lot ([`batch`]) : les identifiants pris
    /// dans le reste du paquet.
    census: Option<Box<batch::Census>>,
    /// La suite des numéros du corps ([`recount::trace`]), et la retouche où
    /// elle a été lue : une frappe ne relit que ce qu'elle laisse.
    counted: Option<(u64, Option<u64>)>,
    /// De même, ce que regardent nos tables des matières ([`toc::trace`]).
    listed: Option<(u64, Option<u64>)>,
}

impl Docx {
    pub fn open(path: &Path) -> Result<Self> {
        Self::from_bytes(std::fs::read(path)?)
    }

    pub fn from_bytes(bytes: Vec<u8>) -> Result<Self> {
        Self::from_shared(Arc::new(bytes))
    }

    /// [`Docx::from_bytes`], sans recopier un paquet que d'autres tiennent.
    pub(crate) fn from_shared(bytes: Arc<Vec<u8>>) -> Result<Self> {
        let archive = ZipArchive::new(Cursor::new(bytes.as_slice()))?;
        let names: Vec<String> = archive.file_names().map(str::to_string).collect();
        if !names.iter().any(|n| n == DOCUMENT) {
            return err("ce fichier n'est pas un document Word (.docx) : word/document.xml manque");
        }
        let mut docx = Docx {
            bytes,
            digest: Arc::default(),
            edits: 0,
            names,
            parts: BTreeMap::new(),
            dirty: BTreeSet::new(),
            binaries: BTreeMap::new(),
            sheet: None,
            census: None,
            counted: None,
            listed: None,
        };
        docx.load(DOCUMENT)?;
        Ok(docx)
    }

    /// Empreinte du fichier tel qu'ouvert : sert à refuser une retouche
    /// calculée sur une version que Word ou l'agent a remplacée depuis.
    pub fn revision(&self) -> String {
        self.digest.get_or_init(|| revision_of(&self.bytes)).clone()
    }

    /// Révision qu'aurait le paquet enregistré tel qu'il est maintenant.
    pub(crate) fn revision_of_bytes(&self) -> Result<String> {
        if self.is_dirty() { Ok(revision_of(&self.to_bytes()?)) } else { Ok(self.revision()) }
    }

    pub fn has_part(&self, name: &str) -> bool {
        self.parts.contains_key(name) || self.binaries.contains_key(name) || self.names.iter().any(|n| n == name)
    }

    /// Octets d'une partie (image…), ou `None` si elle n'existe pas.
    pub fn binary(&self, name: &str) -> Result<Option<Vec<u8>>> {
        if let Some(b) = self.binaries.get(name) {
            return Ok(Some(b.to_vec()));
        }
        if !self.names.iter().any(|n| n == name) {
            return Ok(None);
        }
        let mut archive = ZipArchive::new(Cursor::new(self.bytes.as_slice()))?;
        let mut file = archive.by_name(name)?;
        let mut raw = Vec::new();
        file.read_to_end(&mut raw)?;
        Ok(Some(raw))
    }

    pub(crate) fn add_binary(&mut self, name: &str, bytes: Arc<Vec<u8>>) {
        self.edits += 1;
        self.binaries.insert(name.to_string(), bytes);
    }

    /// Ajoute une relation depuis `part` (`word/document.xml`…) et rend son
    /// identifiant ; `target` est relatif au dossier de la partie.
    pub(crate) fn add_rel(&mut self, part: &str, rel_type: &str, target: &str) -> Result<String> {
        let rels_name = rels_of(part);
        let rels = self.part(&rels_name)?.unwrap_or_else(|| {
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>"#
                .to_string()
        });
        let mut n = 1;
        while rels.contains(&format!("Id=\"rIdAtelier{n}\"")) {
            n += 1;
        }
        let id = format!("rIdAtelier{n}");
        let rel = format!(r#"<Relationship Id="{id}" Type="{rel_type}" Target="{}"/>"#, xml::escape_attr(target));
        let close = rels.rfind("</Relationships>").ok_or_else(|| DocxError(format!("{rels_name} illisible")))?;
        self.set_part(&rels_name, format!("{}{rel}{}", &rels[..close], &rels[close..]));
        Ok(id)
    }

    /// Relation de `part` vers une adresse hors du paquet : celle qui y mène
    /// déjà, sinon une neuve.
    pub(crate) fn add_address(&mut self, part: &str, rel_type: &str, url: &str) -> Result<String> {
        if let Some(rels) = self.part(&rels_of(part))? {
            let doc = xml::parse(&rels)?;
            let same = |n: &roxmltree::Node| n.attribute("Target") == Some(url) && n.attribute("Type") == Some(rel_type) && n.attribute("TargetMode") == Some("External");
            if let Some(id) = doc.root_element().children().find(same).and_then(|n| n.attribute("Id")) {
                return Ok(id.to_string());
            }
        }
        let id = self.add_rel(part, rel_type, url)?;
        let name = rels_of(part);
        let rels = self.part(&name)?.unwrap_or_default().replacen(&format!("<Relationship Id=\"{id}\""), &format!("<Relationship Id=\"{id}\" TargetMode=\"External\""), 1);
        self.set_part(&name, rels);
        Ok(id)
    }

    /// Cible (chemin dans le paquet) de la relation `id` de `part`.
    pub(crate) fn rel_target(&mut self, part: &str, id: &str) -> Result<Option<String>> {
        let Some(rels) = self.part(&rels_of(part))? else { return Ok(None) };
        let doc = xml::parse(&rels)?;
        let Some(r) = doc.descendants().find(|n| n.tag_name().name() == "Relationship" && n.attribute("Id") == Some(id)) else {
            return Ok(None);
        };
        if r.attribute("TargetMode") == Some("External") {
            return Ok(None);
        }
        let target = r.attribute("Target").unwrap_or("");
        Ok(Some(resolve(part, target)))
    }

    /// Contenu de ce que ces parties citent (images, graphiques) : partie,
    /// relation → empreinte et taille, telles que le paquet les donne.
    pub(crate) fn rel_prints(&mut self, parts: &[String]) -> Result<HashMap<String, HashMap<String, (u32, u64)>>> {
        let mut out = HashMap::new();
        for part in parts {
            let Some(rels) = self.part(&rels_of(part))? else { continue };
            let doc = xml::parse(&rels)?;
            let mut archive = ZipArchive::new(Cursor::new(self.bytes.as_slice()))?;
            let mut prints = HashMap::new();
            for r in doc.descendants().filter(|n| n.tag_name().name() == "Relationship" && n.attribute("TargetMode") != Some("External")) {
                let (Some(id), Some(target)) = (r.attribute("Id"), r.attribute("Target")) else { continue };
                if let Ok(f) = archive.by_name(&resolve(part, target)) {
                    prints.insert(id.to_string(), (f.crc32(), f.size()));
                }
            }
            out.insert(part.clone(), prints);
        }
        Ok(out)
    }

    /// Déclare un type de contenu par extension s'il manque (`png`…).
    pub(crate) fn ensure_default_type(&mut self, ext: &str, content_type: &str) -> Result<()> {
        let ct = self.part(CONTENT_TYPES)?.ok_or_else(|| DocxError("[Content_Types].xml manque".into()))?;
        if ct.to_ascii_lowercase().contains(&format!("extension=\"{}\"", ext.to_ascii_lowercase())) {
            return Ok(());
        }
        let close = ct.rfind("</Types>").ok_or_else(|| DocxError("[Content_Types].xml illisible".into()))?;
        let tag = format!(r#"<Default Extension="{ext}" ContentType="{content_type}"/>"#);
        self.set_part(CONTENT_TYPES, format!("{}{tag}{}", &ct[..close], &ct[close..]));
        Ok(())
    }

    /// Noms des entrées du paquet (lues et ajoutées).
    pub(crate) fn entry_names(&self) -> Vec<String> {
        let mut v = self.names.clone();
        v.extend(self.binaries.keys().cloned());
        v.extend(self.parts.keys().filter(|k| !self.names.contains(k)).cloned());
        v
    }

    fn load(&mut self, name: &str) -> Result<Option<&String>> {
        if !self.parts.contains_key(name) {
            if !self.names.iter().any(|n| n == name) {
                return Ok(None);
            }
            let mut archive = ZipArchive::new(Cursor::new(self.bytes.as_slice()))?;
            let mut file = archive.by_name(name)?;
            let mut raw = Vec::new();
            file.read_to_end(&mut raw)?;
            let text = String::from_utf8(raw).map_err(|_| DocxError(format!("{name} n'est pas en UTF-8")))?;
            self.parts.insert(name.to_string(), text);
        }
        Ok(self.parts.get(name))
    }

    /// Texte d'une partie XML, ou `None` si elle n'existe pas.
    pub fn part(&mut self, name: &str) -> Result<Option<String>> {
        Ok(self.load(name)?.cloned())
    }

    pub fn document_xml(&self) -> &str {
        &self.parts[DOCUMENT]
    }

    /// Une partie XML telle qu'elle est, sans la garder en mémoire.
    pub(crate) fn glance(&self, name: &str) -> Option<Cow<'_, str>> {
        if let Some(t) = self.parts.get(name) {
            return Some(Cow::Borrowed(t));
        }
        String::from_utf8(self.binary(name).ok()??).ok().map(Cow::Owned)
    }

    pub(crate) fn set_part(&mut self, name: &str, text: String) {
        if self.parts.get(name) != Some(&text) {
            self.edits += 1;
            self.parts.insert(name.to_string(), text);
            self.dirty.insert(name.to_string());
            if [STYLES, THEME, NUMBERING].contains(&name) {
                self.sheet = None;
            }
        }
    }

    /// Styles, thème et listes, lus une seule fois tant qu'ils ne changent
    /// pas : ce sont les mêmes d'une retouche du texte à l'autre.
    pub(crate) fn sheet(&mut self) -> Result<Arc<model::Sheet>> {
        if let Some(s) = &self.sheet {
            return Ok(s.clone());
        }
        let (styles, theme, numbering) = (self.part(STYLES)?, self.part(THEME)?, self.part(NUMBERING)?);
        let sheet = Arc::new(model::Sheet::read(styles.as_deref(), theme.as_deref(), numbering.as_deref()));
        self.sheet = Some(sheet.clone());
        Ok(sheet)
    }

    /// Reprend les styles, le thème et les listes que `other` a déjà lus, si
    /// ce sont les mêmes à la lettre (document relu après une écriture).
    pub(crate) fn share_sheet(&mut self, other: &mut Docx) -> Result<()> {
        if self.sheet.is_none() && other.sheet.is_some() {
            for name in [STYLES, THEME, NUMBERING] {
                other.load(name)?;
                if self.load(name)? != other.parts.get(name) {
                    return Ok(());
                }
            }
            self.sheet = other.sheet.clone();
        }
        Ok(())
    }

    /// Les deux copies ont-elles les mêmes styles, déjà lus ?
    pub(crate) fn same_sheet(&self, other: &Docx) -> bool {
        matches!((&self.sheet, &other.sheet), (Some(a), Some(b)) if Arc::ptr_eq(a, b))
    }

    /// Nombre de retouches effectives depuis l'ouverture : deux valeurs
    /// égales = rien n'a changé entre-temps.
    pub fn edits(&self) -> u64 {
        self.edits
    }

    /// Octets du paquet tel qu'ouvert.
    pub fn original_bytes(&self) -> &[u8] {
        &self.bytes
    }

    pub fn is_dirty(&self) -> bool {
        !self.dirty.is_empty() || !self.binaries.is_empty()
    }

    /// Ajoute une partie absente (commentaires) avec son type de contenu et
    /// sa relation depuis document.xml.
    pub(crate) fn create_part(&mut self, name: &str, content_type: &str, rel_type: &str, text: String) -> Result<()> {
        if self.has_part(name) {
            self.set_part(name, text);
            return Ok(());
        }
        let target = name.strip_prefix("word/").unwrap_or(name);
        let ct = self.part(CONTENT_TYPES)?.ok_or_else(|| DocxError("[Content_Types].xml manque".into()))?;
        let override_tag = format!(r#"<Override PartName="/{name}" ContentType="{content_type}"/>"#);
        let close = ct.rfind("</Types>").ok_or_else(|| DocxError("[Content_Types].xml illisible".into()))?;
        self.set_part(CONTENT_TYPES, format!("{}{override_tag}{}", &ct[..close], &ct[close..]));

        self.add_rel(DOCUMENT, rel_type, target)?;
        self.set_part(name, text);
        Ok(())
    }

    /// Ajoute une partie de paquet (`docProps/custom.xml`…) : type de
    /// contenu et relation depuis `_rels/.rels`.
    pub(crate) fn create_package_part(&mut self, name: &str, content_type: &str, rel_type: &str, text: String) -> Result<()> {
        if self.has_part(name) {
            self.set_part(name, text);
            return Ok(());
        }
        let ct = self.part(CONTENT_TYPES)?.ok_or_else(|| DocxError("[Content_Types].xml manque".into()))?;
        if !ct.contains(&format!("PartName=\"/{name}\"")) {
            let override_tag = format!(r#"<Override PartName="/{name}" ContentType="{content_type}"/>"#);
            let close = ct.rfind("</Types>").ok_or_else(|| DocxError("[Content_Types].xml illisible".into()))?;
            self.set_part(CONTENT_TYPES, format!("{}{override_tag}{}", &ct[..close], &ct[close..]));
        }
        let rels = self.part("_rels/.rels")?.unwrap_or_default();
        if !rels.contains(rel_type) {
            self.add_rel("", rel_type, name)?;
        }
        self.set_part(name, text);
        Ok(())
    }

    /// Le paquet complet : entrées intactes recopiées brutes, parties
    /// modifiées recompressées à leur place, parties nouvelles à la fin.
    pub fn to_bytes(&self) -> Result<Vec<u8>> {
        let mut archive = ZipArchive::new(Cursor::new(self.bytes.as_slice()))?;
        let mut out = ZipWriter::new(Cursor::new(Vec::with_capacity(self.bytes.len() + 4096)));
        for i in 0..archive.len() {
            let file = archive.by_index_raw(i)?;
            let name = file.name().to_string();
            if self.dirty.contains(&name) {
                let mut options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
                if let Some(t) = file.last_modified() {
                    options = options.last_modified_time(t);
                }
                drop(file);
                out.start_file(name.as_str(), options)?;
                out.write_all(self.parts[&name].as_bytes())?;
            } else {
                out.raw_copy_file(file)?;
            }
        }
        for name in self.dirty.iter().filter(|n| !self.names.contains(n)) {
            out.start_file(name.as_str(), SimpleFileOptions::default().compression_method(CompressionMethod::Deflated))?;
            out.write_all(self.parts[name].as_bytes())?;
        }
        for (name, bytes) in &self.binaries {
            // Images déjà compressées : stockées telles quelles, comme Word.
            out.start_file(name.as_str(), SimpleFileOptions::default().compression_method(CompressionMethod::Stored))?;
            out.write_all(bytes)?;
        }
        Ok(out.finish()?.into_inner())
    }

    /// Le paquet sans ses images ni ses autres parties binaires : de quoi en
    /// relire le texte plus tard, cent fois plus léger. À ne pas ouvrir dans
    /// Word.
    pub fn text_only(&self) -> Result<Vec<u8>> {
        let mut archive = ZipArchive::new(Cursor::new(self.bytes.as_slice()))?;
        let mut out = ZipWriter::new(Cursor::new(Vec::new()));
        for i in 0..archive.len() {
            let file = archive.by_index_raw(i)?;
            if file.name().ends_with(".xml") || file.name().ends_with(".rels") {
                out.raw_copy_file(file)?;
            }
        }
        Ok(out.finish()?.into_inner())
    }

    /// Le paquet tel qu'il s'écrirait, relu et contrôlé contre celui d'où il
    /// part : un défaut ajouté le fait refuser.
    pub fn proof(&self) -> Result<(Docx, DocModel)> {
        prepare(self, &self.bytes, &self.revision())
    }

    /// Écrit à côté puis renomme : jamais de .docx à moitié écrit. Sans
    /// retouche, le fichier garde sa révision.
    pub fn save(&self, path: &Path) -> Result<()> {
        if self.is_dirty() { write_atomic(path, &self.to_bytes()?) } else { write_atomic(path, &self.bytes) }
    }

    /// Famille du document, et qui l'a enregistré en dernier.
    pub fn identity(&mut self) -> Result<identity::Identity> {
        let (settings, core) = (self.part("word/settings.xml")?, self.part("docProps/core.xml")?);
        let packed_at = identity::packed(&mut ZipArchive::new(Cursor::new(self.bytes.as_slice()))?);
        Ok(identity::Identity { packed_at, ..identity::describe(&settings.unwrap_or_default(), &core.unwrap_or_default()) })
    }

    pub fn model(&mut self) -> Result<DocModel> {
        let (digest, bytes) = (self.digest.clone(), self.bytes.clone());
        std::thread::scope(|s| {
            // L'empreinte d'un paquet plein de figures se calcule pendant
            // la lecture du texte.
            if digest.get().is_none() {
                s.spawn(|| digest.get_or_init(|| revision_of(&bytes)));
            }
            model::build(self)
        })
    }
}

pub const CONFLICT: &str = "conflit : le document a changé depuis (Word, l'agent ou un autre onglet) ; recharger puis refaire la retouche";
const OPEN_IN_WORD: &str = "Word a ce document ouvert : ferme-le dans Word avant de le retoucher ici (Word écraserait ces retouches à son prochain enregistrement). Si Word est déjà fermé, supprime le fichier « ~$… » resté à côté du document.";

impl DocxError {
    /// La retouche visait une version remplacée depuis : rien n'a été écrit.
    pub fn is_conflict(&self) -> bool {
        self.0 == CONFLICT
    }

    /// Word a le fichier ouvert : rien n'a été écrit.
    pub fn is_open_in_word(&self) -> bool {
        self.0 == OPEN_IN_WORD
    }
}

/// Word pose `~$` + la fin du nom à côté d'un document ouvert (il garde les
/// derniers caractères des noms longs) ; enregistrer dans Word écraserait
/// alors toute retouche faite ailleurs.
pub fn open_in_word(path: &Path) -> bool {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name().and_then(|n| n.to_str())) else { return false };
    let dir = if dir.as_os_str().is_empty() { Path::new(".") } else { dir };
    let tail: String = name.chars().skip(2).collect();
    let Ok(entries) = std::fs::read_dir(dir) else { return false };
    entries.flatten().any(|e| {
        let n = e.file_name();
        let n = n.to_string_lossy();
        n.starts_with("~$") && (n[2..] == *name || (!tail.is_empty() && n.ends_with(&tail)))
    })
}

pub(crate) fn refuse_if_open_in_word(path: &Path) -> Result<()> {
    if open_in_word(path) { err(OPEN_IN_WORD) } else { Ok(()) }
}

/// Ouvre `path`, applique `f` et enregistre, sous un verrou exclusif : le
/// panneau (serveur de la galerie) et l'agent (runtime) sont deux processus.
/// `expected` = révision sur laquelle la retouche a été calculée ; si le
/// fichier a changé depuis, rien n'est écrit ([`DocxError::is_conflict`]).
/// Rend le résultat de `f` et la nouvelle révision.
pub fn edit_file<T>(path: &Path, expected: Option<&str>, f: impl FnOnce(&mut Docx) -> Result<T>) -> Result<(T, String)> {
    edit_file_as(path, expected, &history::Origin::UNKNOWN, f)
}

/// Comme [`edit_file`], en notant qui a fait la retouche dans l'historique.
///
/// Avant d'écrire : refus si Word a le fichier ouvert, relecture complète
/// du paquet produit et contrôle qu'il n'introduit aucun défaut que Word
/// refuserait ([`check`]). Après : la version d'avant rejoint l'historique
/// sur disque ([`history`]) ; la première fois, l'original reçu y est copié.
pub fn edit_file_as<T>(path: &Path, expected: Option<&str>, origin: &history::Origin, f: impl FnOnce(&mut Docx) -> Result<T>) -> Result<(T, String)> {
    let (value, rev, _, _) = edit_locked(path, expected, origin, f)?;
    Ok((value, rev))
}

/// Comme [`edit_file_as`], et rend aussi le document tel qu'enregistré et
/// son modèle : celui que le contrôle vient de construire en relisant le
/// paquet produit, sans rouvrir le fichier.
pub fn edit_file_model<T>(path: &Path, expected: Option<&str>, origin: &history::Origin, f: impl FnOnce(&mut Docx) -> Result<T>) -> Result<(T, String, Docx, DocModel)> {
    let (value, rev, mut docx, model) = edit_locked(path, expected, origin, f)?;
    let model = match model {
        Some(m) => m,
        None => docx.model()?,
    };
    Ok((value, rev, docx, model))
}

fn edit_locked<T>(path: &Path, expected: Option<&str>, origin: &history::Origin, f: impl FnOnce(&mut Docx) -> Result<T>) -> Result<(T, String, Docx, Option<DocModel>)> {
    let lock = lock_file(path)?;
    lock.lock()?;
    refuse_if_open_in_word(path)?;
    // Une séance du panneau a peut-être des retouches pas encore écrites
    // (dans un autre processus, ou laissées par un arrêt brutal) : elles
    // passent d'abord.
    session::settle(path)?;
    let (bytes, seen) = read_stamped(path)?;
    let mut docx = Docx::from_shared(bytes.clone())?;
    let before_rev = docx.revision();
    if expected.is_some_and(|e| e != before_rev) {
        return err(CONFLICT);
    }
    let value = f(&mut docx)?;
    if !docx.is_dirty() {
        return Ok((value, before_rev, docx, None));
    }
    let before = Seen { bytes: &bytes, rev: &before_rev, stamp: &seen };
    let (rev, fresh, model) = commit(path, &docx, before, origin)?;
    Ok((value, rev, fresh, Some(model)))
}

/// Le document tel qu'il est vraiment : les retouches d'une séance du
/// panneau pas encore écrites passent d'abord (lecture par l'agent).
pub fn open_settled(path: &Path) -> Result<Docx> {
    let lock = lock_file(path)?;
    lock.lock()?;
    session::settle(path)?;
    Docx::open(path)
}

/// Enregistre `docx` (retouché depuis `before`) à la place de `path`, sous le
/// verrou déjà pris : relit le paquet produit, refuse tout défaut ajouté,
/// écrit d'un seul geste et note le pas dans l'historique. Rend la révision,
/// le document relu et son modèle.
fn commit(path: &Path, docx: &Docx, before: Seen, origin: &history::Origin) -> Result<(String, Docx, DocModel)> {
    let (fresh, model) = prepare(docx, before.bytes, before.rev)?;
    let rev = fresh.revision();
    write_known(path, &fresh, before, |old| vec![history::Chained { bytes: &fresh.bytes, rev: rev.clone(), origin: origin.clone(), gist: gist::between(old, docx) }])?;
    Ok((rev, fresh, model))
}

/// Écrit `fresh` à la place du document `before`, en gardant l'un et l'autre :
/// une version arrivée de l'extérieur AVANT de la remplacer, puis chaque pas
/// (`steps`, calculés depuis le document d'avant). L'historique ne fait
/// jamais échouer une retouche. Rend l'identité du fichier écrit. Sous le
/// verrou du document.
pub(crate) fn write_known<'a>(path: &Path, fresh: &Docx, before: Seen, steps: impl FnOnce(&Docx) -> Vec<history::Chained<'a>>) -> Result<Option<Stamp>> {
    let untold = |e: DocxError| eprintln!("atelier-docx : historique non tenu pour {} : {e}", path.display());
    history::arrive(path, before.bytes, before.rev, true).unwrap_or_else(untold);
    let own = before.replace(path, &fresh.bytes)?;
    Docx::from_shared(before.bytes.clone()).and_then(|old| history::record(path, before.bytes, before.rev, &steps(&old), None)).unwrap_or_else(untold);
    Ok(own)
}

/// Le paquet de `docx`, relu et contrôlé contre la version `before`
/// (révision `before_rev`) qu'il doit remplacer : un paquet illisible, ou
/// qui ajoute un défaut, ne remplace jamais l'original.
pub(crate) fn prepare(docx: &Docx, before: &[u8], before_rev: &str) -> Result<(Docx, DocModel)> {
    let bytes = docx.to_bytes()?;
    let mut fresh = Docx::from_bytes(bytes)?;
    let mut checked = fresh.clone();
    // La relecture et le contrôle ne dépendent pas l'un de l'autre.
    let (model, guard) = std::thread::scope(|s| {
        let guard = s.spawn(|| check::guard(before, before_rev, &mut checked));
        (fresh.model(), guard.join())
    });
    guard.unwrap_or_else(|_| err("contrôle interrompu : le fichier n'a pas été touché"))?;
    Ok((fresh, model?))
}

/// Verrou dans le dossier temporaire, nommé d'après le chemin : rien ne
/// s'ajoute à côté du document de l'utilisateur.
pub(crate) fn lock_file(path: &Path) -> Result<std::fs::File> {
    let canon = path.canonicalize()?;
    let name = format!("atelier-docx-{}.lock", hex::encode(&Sha256::digest(canon.to_string_lossy().as_bytes())[..8]));
    Ok(std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(std::env::temp_dir().join(name))?)
}

/// Identité d'un fichier sur le disque : un autre écrivain la change.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Stamp {
    len: u64,
    modified: Option<SystemTime>,
    ino: u64,
}

pub(crate) fn stamp(path: &Path) -> Option<Stamp> {
    let m = std::fs::metadata(path).ok()?;
    #[cfg(unix)]
    let ino = std::os::unix::fs::MetadataExt::ino(&m);
    #[cfg(not(unix))]
    let ino = 0;
    Some(Stamp { len: m.len(), modified: m.modified().ok(), ino })
}

/// Lit un document, et l'identité de son fichier D'ABORD : dans l'autre
/// ordre, un enregistrement venu entre les deux passerait pour lu, et le
/// suivant d'Atelier l'effacerait.
pub(crate) fn read_stamped(path: &Path) -> Result<(Arc<Vec<u8>>, Option<Stamp>)> {
    let seen = stamp(path);
    Ok((Arc::new(std::fs::read(path)?), seen))
}

/// Le document qu'une écriture remplace, tel qu'on l'a lu.
#[derive(Clone, Copy)]
pub(crate) struct Seen<'a> {
    pub bytes: &'a Arc<Vec<u8>>,
    pub rev: &'a str,
    pub stamp: &'a Option<Stamp>,
}

impl Seen<'_> {
    /// Met `bytes` à sa place, et rend l'identité du fichier écrit. Si un
    /// autre programme l'a enregistré depuis (Word, un script, une
    /// synchronisation), rien n'est remplacé : c'est un conflit.
    pub(crate) fn replace(&self, path: &Path, bytes: &[u8]) -> Result<Option<Stamp>> {
        put(path, bytes, true, || stamp(path) == *self.stamp || std::fs::read(path).is_ok_and(|b| revision_of(&b) == self.rev))
    }
}

/// Écrit à côté, force l'écriture sur le disque, recopie droits et
/// attributs étendus (étiquettes du Finder…) de l'original, puis remplace
/// d'un seul geste : après une coupure, on retrouve l'ancien fichier ou le
/// nouveau, jamais un fichier vide ou à moitié écrit.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    write_atomic_as(path, bytes, true)
}

/// `durable = false` : même remplacement d'un seul geste, sans forcer le
/// disque (copies de l'historique qui doublent un fichier déjà forcé).
pub(crate) fn write_atomic_as(path: &Path, bytes: &[u8], durable: bool) -> Result<()> {
    put(path, bytes, durable, || true).map(drop)
}

/// Le geste de [`write_atomic`]. `unchanged` est demandé une fois tout sur le
/// disque, juste avant de remplacer : contrôler puis écrire un document prend
/// assez de temps pour qu'un autre l'enregistre. L'identité rendue est relevée
/// avant le renommage, qui la garde : après, ce serait parfois celle d'un
/// enregistrement venu aussitôt, pris alors pour le nôtre.
///
/// Un seul `sync_all` par écriture forcée : sur macOS c'est un
/// `F_FULLFSYNC` (le cache du disque entier), et APFS valide le renommage
/// dans une transaction : une coupure rend l'ancien fichier ou le nouveau.
/// Ailleurs, le dossier est aussi forcé (un `fsync` y est bon marché).
fn put(path: &Path, bytes: &[u8], durable: bool, unchanged: impl FnOnce() -> bool) -> Result<Option<Stamp>> {
    let dir = path.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("document.docx");
    let tmp = dir.join(format!(".{name}.atelier-tmp"));
    let result = (|| -> Result<Option<Stamp>> {
        let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).open(&tmp)?;
        f.write_all(bytes)?;
        if durable {
            f.sync_all()?;
        }
        drop(f);
        if let Ok(meta) = std::fs::metadata(path) {
            let _ = std::fs::set_permissions(&tmp, meta.permissions());
            copy_xattrs(path, &tmp);
        }
        let own = stamp(&tmp);
        if !unchanged() {
            return err(CONFLICT);
        }
        std::fs::rename(&tmp, path)?;
        // Le renommage lui-même doit survivre à une coupure.
        #[cfg(all(unix, not(target_vendor = "apple")))]
        if durable && let Ok(d) = std::fs::File::open(dir) {
            let _ = d.sync_all();
        }
        Ok(own)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// Force un fichier vers le disque à petit prix (journaux, parties d'un état).
/// Sur macOS, `fsync` simple (le contenu part vers le disque ; survit à
/// l'arrêt d'Atelier ou du système) plutôt que `F_FULLFSYNC`, qui viderait le
/// cache du disque entier à chaque frappe.
pub(crate) fn sync_light(f: &std::fs::File) -> std::io::Result<()> {
    #[cfg(target_vendor = "apple")]
    {
        use std::os::fd::AsRawFd;
        if unsafe { libc::fsync(f.as_raw_fd()) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }
    #[cfg(not(target_vendor = "apple"))]
    f.sync_data()
}

/// Recopie les attributs étendus (étiquettes et commentaires du Finder,
/// provenance) : un fichier neuf les perdrait au renommage.
#[cfg(unix)]
fn copy_xattrs(from: &Path, to: &Path) {
    let Ok(names) = xattr::list(from) else { return };
    for name in names {
        if let Ok(Some(value)) = xattr::get(from, &name) {
            let _ = xattr::set(to, &name, &value);
        }
    }
}

#[cfg(not(unix))]
fn copy_xattrs(_: &Path, _: &Path) {}

/// `word/document.xml` → `word/_rels/document.xml.rels`.
pub(crate) fn rels_of(part: &str) -> String {
    match part.rsplit_once('/') {
        Some((dir, f)) => format!("{dir}/_rels/{f}.rels"),
        None => format!("_rels/{part}.rels"),
    }
}

/// Résout une cible de relation relative au dossier de `part`.
pub(crate) fn resolve(part: &str, target: &str) -> String {
    if let Some(abs) = target.strip_prefix('/') {
        return abs.to_string();
    }
    let mut segs: Vec<&str> = part.rsplit_once('/').map(|(d, _)| d.split('/').collect()).unwrap_or_default();
    for s in target.split('/') {
        match s {
            ".." => {
                segs.pop();
            }
            "." | "" => {}
            s => segs.push(s),
        }
    }
    segs.join("/")
}

pub fn revision_of(bytes: &[u8]) -> String {
    hex::encode(&Sha256::digest(bytes)[..12])
}
