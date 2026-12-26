//! La bibliothèque en mémoire : lue une fois par génération de la base, une
//! requête par table. Une table ou une colonne qu'une vieille base n'a pas
//! vaut « vide » ; une base abîmée est une erreur, jamais une liste vide.

use crate::champs::{self, Champs};
use crate::copie::Erreur;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, Row};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Bibliotheque {
    pub id: i64,
    pub nom: String,
    /// `groupID` de zotero.org ; `None` pour Ma bibliothèque.
    pub groupe: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct Collection {
    pub id: i64,
    pub cle: String,
    pub nom: String,
    pub parent: Option<i64>,
    pub bibliotheque: i64,
}

#[derive(Debug, Clone)]
pub struct Createur {
    pub role: String,
    pub prenom: String,
    pub nom: String,
}

#[derive(Debug, Clone)]
pub struct Note {
    pub cle: String,
    pub titre: String,
    pub html: String,
}

#[derive(Debug, Clone)]
pub struct AnnotationZotero {
    pub cle: String,
    pub type_: i64,
    pub texte: String,
    pub note: String,
    pub couleur: String,
    pub etiquette: String,
    pub ordre: String,
    /// JSON de Zotero : `pageIndex`, `rects`, `nextPageRects`…
    pub position: String,
}

/// Fichier joint à une notice (hors liens web et images de notes).
#[derive(Debug, Clone)]
pub struct Piece {
    pub id: i64,
    pub cle: String,
    pub mode: i64,
    pub pdf: bool,
    pub titre: String,
    /// Nom dans `storage/<clé>/` ; vide si Zotero ne range pas ce fichier.
    pub fichier: String,
    /// Chemin tel que Zotero l'écrit (`storage:…`, `attachments:…`, absolu).
    pub chemin: String,
    /// Page où Zotero s'est arrêté, depuis 1, et quand (secondes, 0 : inconnu).
    pub page: Option<i64>,
    pub lu_le: i64,
    pub pages: i64,
    /// Zotero n'a gardé que le début du texte (100 pages, d'ordinaire).
    pub partiel: bool,
    pub annotations: Vec<AnnotationZotero>,
    adresse: String,
    ajout: String,
}

impl Piece {
    pub fn liee(&self) -> bool {
        self.mode == LIEN_FICHIER
    }

    /// Nom à montrer : celui du fichier, où qu'il soit.
    pub fn nom(&self) -> &str {
        if self.fichier.is_empty() {
            self.chemin.rsplit(['/', '\\', ':']).next().unwrap_or("")
        } else {
            &self.fichier
        }
    }

    pub fn rel(&self) -> String {
        format!("zotero/{}/{}", self.cle, self.fichier)
    }
}

#[derive(Debug, Clone)]
pub struct Notice {
    pub id: i64,
    pub cle: String,
    pub bibliotheque: i64,
    pub type_: String,
    pub ajout: String,
    pub modif: String,
    pub champs: Vec<(&'static str, String)>,
    pub annee: String,
    pub doi: String,
    pub createurs: Vec<Createur>,
    /// Noms des auteurs, ou des directeurs si la notice n'a pas d'auteur.
    pub auteurs: Vec<String>,
    pub directeurs: bool,
    pub tags: Vec<String>,
    pub auto_tags: Vec<String>,
    pub collections: Vec<i64>,
    /// Dans l'ordre où Zotero les ouvre.
    pub pieces: Vec<Piece>,
    pub notes: Vec<Note>,
    pub retiree: bool,
}

impl Notice {
    pub fn champs(&self) -> &Champs {
        &self.champs
    }

    pub fn champ(&self, nom: &str) -> &str {
        champs::champ(&self.champs, nom)
    }

    pub fn titre(&self) -> &str {
        champs::titre(&self.champs)
    }

    pub fn source(&self) -> &str {
        champs::source(&self.champs)
    }

    pub fn pdfs(&self) -> impl Iterator<Item = &Piece> {
        self.pieces.iter().filter(|p| p.pdf)
    }

    /// Les auteurs, ou à défaut les directeurs, dans l'ordre.
    pub fn signataires(&self) -> impl Iterator<Item = &Createur> {
        let auteur = champs::role_auteur(&self.type_);
        let directeurs = !self.createurs.iter().any(|c| c.role == auteur);
        self.createurs.iter().filter(move |c| if directeurs { champs::est_directeur(&c.role) } else { c.role == auteur })
    }

    /// « Solberg 2022 », « Solberg et Nakamura 2022 », « Solberg et al. 2022 ».
    pub fn auteur_annee(&self) -> String {
        let qui = match self.auteurs.as_slice() {
            [] => String::new(),
            [seul] => seul.clone(),
            [un, deux] => format!("{un} et {deux}"),
            [un, ..] => format!("{un} et al."),
        };
        [qui.as_str(), self.annee.as_str()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ")
    }
}

#[derive(Debug, Default)]
pub struct Catalogue {
    pub marque: String,
    pub bibliotheques: Vec<Bibliotheque>,
    pub collections: Vec<Collection>,
    /// Les derniers ajouts d'abord.
    pub notices: Vec<Notice>,
    /// Fichiers rangés dans Zotero sans notice : hors de la liste, mais leurs
    /// annotations se lisent.
    pub isoles: Vec<Piece>,
    par_cle: HashMap<String, Vec<usize>>,
    par_piece: HashMap<String, Vec<(usize, usize)>>,
}

const LIEN_FICHIER: i64 = 2;
const LIEN_WEB: i64 = 3;
const IMAGE_DE_NOTE: i64 = 4;

/// Les deux lectures indépendantes du lecteur de PDF.
#[derive(Clone, Copy)]
pub(crate) enum LecturePdf {
    Position,
    Annotations,
}

impl Catalogue {
    pub fn lire(db: &Connection) -> Result<Self, Erreur> {
        Lecture::new(db)?.tout()
    }

    /// Projection éphémère d'une copie déjà validée. Garder les règles du
    /// catalogue pour les pièces isolées, la corbeille et les clés partagées
    /// entre bibliothèques. Ne jamais publier cette projection comme catalogue.
    pub(crate) fn lire_fichier<T>(
        db: &Connection, cle: &str, besoin: LecturePdf, lire: impl FnOnce(Option<&Piece>) -> T,
    ) -> Result<T, Erreur> {
        let mut source = Lecture::new(db)?;
        let mut cat = Catalogue { bibliotheques: source.bibliotheques()?, ..Default::default() };
        if !source.limiter(&cat.bibliotheques, cle, besoin)? {
            return Ok(lire(None));
        }
        (cat.notices, cat.isoles) = source.notices(&cat.bibliotheques, &[])?;
        cat.indexer();
        Ok(lire(cat.fichier(cle)))
    }

    /// Notices portant cette clé : une par bibliothèque au plus.
    pub fn par_cle<'a>(&'a self, cle: &str) -> impl Iterator<Item = &'a Notice> + 'a {
        self.par_cle.get(cle).into_iter().flatten().map(|i| &self.notices[*i])
    }

    pub fn notice(&self, bibliotheque: i64, cle: &str) -> Option<&Notice> {
        self.par_cle(cle).find(|n| n.bibliotheque == bibliotheque)
    }

    /// Le PDF (ou autre fichier) que désigne sa clé, avec sa notice.
    pub fn piece(&self, cle: &str) -> Option<(&Notice, &Piece)> {
        self.pieces(cle).next()
    }

    pub fn pieces<'a>(&'a self, cle: &str) -> impl Iterator<Item = (&'a Notice, &'a Piece)> + 'a {
        self.par_piece.get(cle).into_iter().flatten().map(|(n, p)| (&self.notices[*n], &self.notices[*n].pieces[*p]))
    }

    /// Un fichier par sa clé, qu'il ait une notice ou non.
    pub fn fichier(&self, cle: &str) -> Option<&Piece> {
        self.piece(cle).map(|(_, p)| p).or_else(|| self.isoles.iter().find(|p| p.cle == cle))
    }

    pub fn bibliotheque(&self, id: i64) -> Option<&Bibliotheque> {
        self.bibliotheques.iter().find(|b| b.id == id)
    }

    /// Ma bibliothèque, celle que visent les clés sans préfixe.
    pub fn mienne(&self) -> i64 {
        self.bibliotheques.iter().find(|b| b.groupe.is_none()).map_or(1, |b| b.id)
    }

    fn indexer(&mut self) {
        for (i, n) in self.notices.iter().enumerate() {
            self.par_cle.entry(n.cle.clone()).or_default().push(i);
            for (j, p) in n.pieces.iter().enumerate() {
                self.par_piece.entry(p.cle.clone()).or_default().push((i, j));
            }
        }
        // Une clé présente dans deux bibliothèques désigne d'abord la mienne.
        let mienne = self.mienne();
        for places in self.par_cle.values_mut() {
            places.sort_by_key(|i| (self.notices[*i].bibliotheque != mienne, self.notices[*i].bibliotheque));
        }
        for places in self.par_piece.values_mut() {
            places.sort_by_key(|(i, _)| (self.notices[*i].bibliotheque != mienne, self.notices[*i].bibliotheque));
        }
    }
}

/// Texte d'une colonne, quel que soit son type : Zotero range parfois un
/// nombre là où l'on attend un mot.
fn texte(r: &Row, i: usize) -> rusqlite::Result<String> {
    Ok(match r.get_ref(i)? {
        ValueRef::Null => String::new(),
        ValueRef::Integer(n) => n.to_string(),
        ValueRef::Real(x) => x.to_string(),
        ValueRef::Text(t) | ValueRef::Blob(t) => String::from_utf8_lossy(t).into_owned(),
    })
}

fn entier(r: &Row, i: usize) -> rusqlite::Result<i64> {
    Ok(match r.get_ref(i)? {
        ValueRef::Integer(n) => n,
        ValueRef::Real(x) => x as i64,
        ValueRef::Text(t) => std::str::from_utf8(t).ok().and_then(|t| t.trim().parse().ok()).unwrap_or(0),
        _ => 0,
    })
}

struct Lecture<'a> {
    db: &'a Connection,
    tables: HashMap<String, HashSet<String>>,
    /// Pour un fichier, seules ces tables et ces lignes alimentent `notices`.
    filtres: Option<HashMap<&'static str, String>>,
}

impl<'a> Lecture<'a> {
    fn new(db: &'a Connection) -> Result<Self, Erreur> {
        let mut tables: HashMap<String, HashSet<String>> = HashMap::new();
        // Une table virtuelle (l'index du texte de Zotero 10) peut demander un
        // module que notre SQLite n'a pas : la nommer ferait tout échouer.
        let sql = "SELECT m.name, c.name FROM sqlite_master m JOIN pragma_table_info(m.name) c
                   WHERE m.type = 'table' AND m.sql NOT LIKE 'CREATE VIRTUAL%'";
        let mut requete = db.prepare(sql)?;
        let mut lignes = requete.query([])?;
        while let Some(r) = lignes.next()? {
            tables.entry(texte(r, 0)?).or_default().insert(texte(r, 1)?);
        }
        for table in ["items", "itemData", "itemDataValues", "fields"] {
            if !tables.contains_key(table) {
                return Err(Erreur::Illisible(format!("table {table} absente")));
            }
        }
        Ok(Self { db, tables, filtres: None })
    }

    /// La clé est unique par bibliothèque. Chercher tous les candidats une
    /// fois, puis ne lire que leurs parents et, sur demande, leurs annotations.
    /// Seuls des identifiants entiers entrent dans le SQL des filtres.
    fn limiter(&mut self, bibliotheques: &[Bibliotheque], cle: &str, besoin: LecturePdf) -> Result<bool, Erreur> {
        if !self.tables.contains_key("itemAttachments") {
            return Ok(false);
        }
        let mut sql = String::from("SELECT itemID FROM items WHERE key = ?1");
        if self.tables["items"].contains("libraryID") {
            // Utilise l'index de Zotero sur (libraryID, key).
            let ids = bibliotheques.iter().map(|b| b.id.to_string()).collect::<Vec<_>>().join(",");
            sql.push_str(&format!(" AND libraryID IN ({ids})"));
        }
        let mut requete = self.db.prepare(&sql)?;
        let ids = requete.query_map([cle], |r| Ok(entier(r, 0)?.to_string()))?.collect::<rusqlite::Result<Vec<_>>>()?;
        if ids.is_empty() {
            return Ok(false);
        }
        let ids = ids.join(",");
        let fichiers = format!("WHERE itemID IN ({ids})");
        let mut items = format!("{fichiers} OR itemID IN (SELECT parentItemID FROM itemAttachments {fichiers})");
        let mut filtres = HashMap::from([("itemTypes", String::new()), ("itemAttachments", fichiers.clone())]);
        match besoin {
            LecturePdf::Position => {
                // L'index de Zotero commence par le nom COMPLET du réglage.
                // En extraire les huit derniers caractères lirait toutes les
                // positions de la bibliothèque à chaque ouverture d'article.
                let groupes = bibliotheques.iter().filter_map(|b|
                    b.groupe.map(|g| format!("WHEN {} THEN 'lastPageIndex_g{g}_'", b.id))
                ).collect::<Vec<_>>().join(" ");
                let prefixe = if groupes.is_empty() || !self.tables["items"].contains("libraryID") {
                    "'lastPageIndex_u_'".to_owned()
                } else {
                    format!("CASE libraryID {groupes} ELSE 'lastPageIndex_u_' END")
                };
                filtres.insert("syncedSettings", format!(
                    "WHERE setting IN (SELECT {prefixe} || key FROM items {fichiers})"
                ));
                filtres.insert("fulltextItems", fichiers);
            }
            LecturePdf::Annotations if self.tables.contains_key("itemAnnotations") => {
                let annotations = format!("WHERE parentItemID IN ({ids})");
                items.push_str(&format!(" OR itemID IN (SELECT itemID FROM itemAnnotations {annotations})"));
                filtres.insert("itemAnnotations", annotations);
            }
            LecturePdf::Annotations => {}
        }
        filtres.insert("items", items.clone());
        filtres.insert("deletedItems", items);
        self.filtres = Some(filtres);
        Ok(true)
    }

    /// Lit des colonnes d'une table. Table absente : rien ; colonne absente :
    /// sa valeur par défaut, donnée après le signe « = ».
    fn lire(&self, table: &str, colonnes: &[&str], suite: &str, mut ligne: impl FnMut(&Row) -> rusqlite::Result<()>) -> Result<(), Erreur> {
        let Some(presentes) = self.tables.get(table) else { return Ok(()) };
        let suite = match &self.filtres {
            Some(filtres) => match filtres.get(table) {
                Some(filtre) => filtre.as_str(),
                None => return Ok(()),
            },
            None => suite,
        };
        let liste: Vec<&str> = colonnes
            .iter()
            .map(|c| {
                let (nom, defaut) = c.split_once('=').unwrap_or((c, "NULL"));
                // « table.colonne » : jointe, et déjà vérifiée.
                if nom.contains('.') || presentes.contains(nom) { nom } else { defaut }
            })
            .collect();
        let sql = format!("SELECT {} FROM {table} {suite}", liste.join(", "));
        let mut requete = self.db.prepare(&sql)?;
        let mut lignes = requete.query([])?;
        while let Some(r) = lignes.next()? {
            ligne(r)?;
        }
        Ok(())
    }

    fn noms(&self, table: &str, id: &str, nom: &str) -> Result<HashMap<i64, String>, Erreur> {
        let mut noms = HashMap::new();
        self.lire(table, &[id, nom], "", |r| {
            noms.insert(entier(r, 0)?, texte(r, 1)?);
            Ok(())
        })?;
        Ok(noms)
    }

    fn ids(&self, table: &str, id: &str) -> Result<HashSet<i64>, Erreur> {
        let mut ids = HashSet::new();
        self.lire(table, &[id], "", |r| {
            ids.insert(entier(r, 0)?);
            Ok(())
        })?;
        Ok(ids)
    }

    fn tout(&self) -> Result<Catalogue, Erreur> {
        let mut cat = Catalogue { bibliotheques: self.bibliotheques()?, ..Default::default() };
        let ouvertes: HashSet<i64> = cat.bibliotheques.iter().map(|b| b.id).collect();
        cat.collections = self.collections(&ouvertes)?;
        (cat.notices, cat.isoles) = self.notices(&cat.bibliotheques, &cat.collections)?;
        cat.indexer();
        Ok(cat)
    }

    /// Les flux RSS sont des bibliothèques pour Zotero ; pas pour nous.
    fn bibliotheques(&self) -> Result<Vec<Bibliotheque>, Erreur> {
        let mut groupes: HashMap<i64, (i64, String)> = HashMap::new();
        self.lire("groups", &["libraryID", "groupID", "name"], "", |r| {
            groupes.insert(entier(r, 0)?, (entier(r, 1)?, texte(r, 2)?));
            Ok(())
        })?;
        let mut liste = Vec::new();
        self.lire("libraries", &["libraryID", "type"], "ORDER BY libraryID", |r| {
            let id = entier(r, 0)?;
            if texte(r, 1)? == "feed" {
                return Ok(());
            }
            liste.push(match groupes.get(&id) {
                Some((groupe, nom)) => Bibliotheque { id, nom: nom.clone(), groupe: Some(*groupe) },
                None => Bibliotheque { id, nom: "Ma bibliothèque".into(), groupe: None },
            });
            Ok(())
        })?;
        if liste.is_empty() {
            liste.push(Bibliotheque { id: 1, nom: "Ma bibliothèque".into(), groupe: None });
        }
        Ok(liste)
    }

    fn collections(&self, ouvertes: &HashSet<i64>) -> Result<Vec<Collection>, Erreur> {
        let effacees = self.ids("deletedCollections", "collectionID")?;
        let mut toutes: HashMap<i64, Collection> = HashMap::new();
        self.lire("collections", &["collectionID", "key", "collectionName", "parentCollectionID", "libraryID=1"], "", |r| {
            let parent = entier(r, 3)?;
            let c = Collection {
                id: entier(r, 0)?,
                cle: texte(r, 1)?,
                nom: texte(r, 2)?,
                parent: (parent != 0).then_some(parent),
                bibliotheque: entier(r, 4)?,
            };
            if ouvertes.contains(&c.bibliotheque) {
                toutes.insert(c.id, c);
            }
            Ok(())
        })?;
        // Effacer une collection emporte tout ce qu'elle contient.
        let vivante = |id: i64| {
            let mut courante = Some(id);
            for _ in 0..=toutes.len() {
                match courante {
                    None => return true,
                    Some(id) if effacees.contains(&id) => return false,
                    Some(id) => courante = toutes.get(&id).and_then(|c| c.parent),
                }
            }
            false
        };
        let mut liste: Vec<Collection> = toutes.values().filter(|c| vivante(c.id)).cloned().collect();
        liste.sort_by_cached_key(|c| (c.bibliotheque, crate::mots::plier(&c.nom), c.id));
        Ok(liste)
    }

    fn notices(&self, bibliotheques: &[Bibliotheque], collections: &[Collection]) -> Result<(Vec<Notice>, Vec<Piece>), Erreur> {
        let ouvertes: HashSet<i64> = bibliotheques.iter().map(|b| b.id).collect();
        let types = self.noms("itemTypes", "itemTypeID", "typeName")?;
        let jetes = self.ids("deletedItems", "itemID")?;

        // Notices, et de quoi raccrocher pièces, notes et annotations.
        struct Autre {
            cle: String,
            ajout: String,
            bibliotheque: i64,
        }
        let mut notices: Vec<Notice> = Vec::new();
        let mut places: HashMap<i64, usize> = HashMap::new();
        let mut autres: HashMap<i64, Autre> = HashMap::new();
        self.lire("items", &["itemID", "itemTypeID", "libraryID=1", "key", "dateAdded", "dateModified"], "", |r| {
            let id = entier(r, 0)?;
            let bibliotheque = entier(r, 2)?;
            if jetes.contains(&id) || !ouvertes.contains(&bibliotheque) {
                return Ok(());
            }
            let type_ = types.get(&entier(r, 1)?).map_or("", String::as_str);
            let (cle, ajout) = (texte(r, 3)?, texte(r, 4)?);
            if matches!(type_, "attachment" | "note" | "annotation") {
                autres.insert(id, Autre { cle, ajout, bibliotheque });
                return Ok(());
            }
            places.insert(id, notices.len());
            notices.push(Notice {
                id,
                cle,
                bibliotheque,
                type_: type_.to_owned(),
                ajout,
                modif: texte(r, 5)?,
                champs: Vec::new(),
                annee: String::new(),
                doi: String::new(),
                createurs: Vec::new(),
                auteurs: Vec::new(),
                directeurs: false,
                tags: Vec::new(),
                auto_tags: Vec::new(),
                collections: Vec::new(),
                pieces: Vec::new(),
                notes: Vec::new(),
                retiree: false,
            });
            Ok(())
        })?;

        // Champs des notices ; titre et adresse des pièces jointes.
        let champs_utiles: HashMap<i64, &'static str> =
            self.noms("fields", "fieldID", "fieldName")?.into_iter().filter_map(|(id, nom)| Some((id, champs::connu(&nom)?))).collect();
        let mut des_pieces: HashMap<i64, (String, String)> = HashMap::new();
        self.lire("itemData", &["itemID", "fieldID", "itemDataValues.value"], "JOIN itemDataValues USING (valueID)", |r| {
            let id = entier(r, 0)?;
            let Some(nom) = champs_utiles.get(&entier(r, 1)?).copied() else { return Ok(()) };
            if let Some(place) = places.get(&id) {
                let valeur = texte(r, 2)?;
                if !valeur.trim().is_empty() {
                    notices[*place].champs.push((nom, valeur));
                }
            } else if autres.contains_key(&id) {
                match nom {
                    "title" => des_pieces.entry(id).or_default().0 = texte(r, 2)?,
                    "url" => des_pieces.entry(id).or_default().1 = texte(r, 2)?,
                    _ => {}
                }
            }
            Ok(())
        })?;

        self.createurs(&mut notices, &places)?;
        self.tags(&mut notices, &places)?;

        let vivantes: HashSet<i64> = collections.iter().map(|c| c.id).collect();
        self.lire("collectionItems", &["collectionID", "itemID"], "", |r| {
            let (collection, id) = (entier(r, 0)?, entier(r, 1)?);
            if let Some(place) = places.get(&id).filter(|_| vivantes.contains(&collection)) {
                notices[*place].collections.push(collection);
            }
            Ok(())
        })?;
        self.lire("itemNotes", &["itemID", "parentItemID", "title", "note"], "", |r| {
            if let (Some(note), Some(place)) = (autres.get(&entier(r, 0)?), places.get(&entier(r, 1)?)) {
                notices[*place].notes.push(Note { cle: note.cle.clone(), titre: texte(r, 2)?, html: texte(r, 3)? });
            }
            Ok(())
        })?;
        self.lire("retractedItems", &["itemID", "flag=0"], "", |r| {
            // 1 : l'utilisateur a masqué l'avertissement dans Zotero.
            if let Some(place) = places.get(&entier(r, 0)?).filter(|_| entier(r, 1).is_ok_and(|f| f != 1)) {
                notices[*place].retiree = true;
            }
            Ok(())
        })?;

        // Pièces jointes, avec page lue, nombre de pages et annotations.
        let mut pages = HashMap::new();
        self.lire("fulltextItems", &["itemID", "totalPages", "indexedPages"], "", |r| {
            let (total, gardees) = (entier(r, 1)?, entier(r, 2)?);
            pages.insert(entier(r, 0)?, (total, gardees > 0 && gardees < total));
            Ok(())
        })?;
        let lues = self.pages_lues()?;
        let groupes: HashMap<i64, Option<i64>> = bibliotheques.iter().map(|b| (b.id, b.groupe)).collect();
        let mut annotations: HashMap<i64, Vec<AnnotationZotero>> = HashMap::new();
        let colonnes = ["itemID", "parentItemID", "type=1", "text", "comment", "color", "pageLabel", "sortIndex", "position"];
        self.lire("itemAnnotations", &colonnes, "", |r| {
            // Absente des autres : jetée, ou d'une bibliothèque écartée.
            let Some(item) = autres.get(&entier(r, 0)?) else { return Ok(()) };
            annotations.entry(entier(r, 1)?).or_default().push(AnnotationZotero {
                cle: item.cle.clone(),
                type_: entier(r, 2)?,
                texte: texte(r, 3)?,
                note: texte(r, 4)?,
                couleur: texte(r, 5)?,
                etiquette: texte(r, 6)?,
                ordre: texte(r, 7)?,
                position: texte(r, 8)?,
            });
            Ok(())
        })?;
        let mut isoles = Vec::new();
        let colonnes = ["itemID", "parentItemID", "linkMode=0", "contentType", "path", "lastRead"];
        self.lire("itemAttachments", &colonnes, "", |r| {
            let (id, parent, mode) = (entier(r, 0)?, entier(r, 1)?, entier(r, 2)?);
            let Some(item) = autres.get(&id).filter(|_| !matches!(mode, LIEN_WEB | IMAGE_DE_NOTE)) else { return Ok(()) };
            let pieces = match places.get(&parent) {
                Some(place) => &mut notices[*place].pieces,
                None if parent == 0 => &mut isoles,
                // Sa notice est à la corbeille.
                None => return Ok(()),
            };
            let chemin = texte(r, 4)?;
            let type_ = texte(r, 3)?;
            let range = chemin.strip_prefix("storage:").filter(|f| !f.contains(['/', '\\']) && !matches!(*f, "" | "." | ".."));
            let (titre, adresse) = des_pieces.remove(&id).unwrap_or_default();
            let groupe = groupes.get(&item.bibliotheque).copied().flatten();
            let (pages, partiel) = pages.get(&id).copied().unwrap_or_default();
            let mut siennes = annotations.remove(&id).unwrap_or_default();
            siennes.sort_by(|a, b| a.ordre.cmp(&b.ordre).then_with(|| a.cle.cmp(&b.cle)));
            pieces.push(Piece {
                id,
                cle: item.cle.clone(),
                mode,
                pdf: type_ == "application/pdf" || (type_.is_empty() && chemin.to_ascii_lowercase().ends_with(".pdf")),
                titre,
                fichier: range.filter(|_| mode != LIEN_FICHIER).unwrap_or("").to_owned(),
                chemin,
                page: lues.get(&(groupe, item.cle.clone())).copied(),
                lu_le: entier(r, 5)?,
                pages,
                partiel,
                annotations: siennes,
                adresse,
                ajout: item.ajout.clone(),
            });
            Ok(())
        })?;

        for n in &mut notices {
            finir(n);
        }
        notices.sort_by(|a, b| b.ajout.cmp(&a.ajout).then(b.id.cmp(&a.id)));
        Ok((notices, isoles))
    }

    fn createurs(&self, notices: &mut [Notice], places: &HashMap<i64, usize>) -> Result<(), Erreur> {
        let roles = self.noms("creatorTypes", "creatorTypeID", "creatorType")?;
        let mut noms: HashMap<i64, (String, String)> = HashMap::new();
        self.lire("creators", &["creatorID", "firstName", "lastName"], "", |r| {
            noms.insert(entier(r, 0)?, (texte(r, 1)?, texte(r, 2)?));
            Ok(())
        })?;
        self.lire("itemCreators", &["itemID", "creatorID", "creatorTypeID", "orderIndex"], "ORDER BY itemID, orderIndex", |r| {
            if let (Some(place), Some((prenom, nom))) = (places.get(&entier(r, 0)?), noms.get(&entier(r, 1)?)) {
                // Vieille base sans rôles : ce sont des auteurs.
                let role = roles.get(&entier(r, 2)?).map_or("author", String::as_str);
                notices[*place].createurs.push(Createur { role: role.to_owned(), prenom: prenom.clone(), nom: nom.clone() });
            }
            Ok(())
        })
    }

    fn tags(&self, notices: &mut [Notice], places: &HashMap<i64, usize>) -> Result<(), Erreur> {
        let noms = self.noms("tags", "tagID", "name")?;
        self.lire("itemTags", &["itemID", "tagID", "type=0"], "", |r| {
            if let (Some(place), Some(nom)) = (places.get(&entier(r, 0)?), noms.get(&entier(r, 1)?)) {
                let notice = &mut notices[*place];
                let liste = if entier(r, 2)? == 1 { &mut notice.auto_tags } else { &mut notice.tags };
                liste.push(nom.clone());
            }
            Ok(())
        })
    }

    /// Pages où Zotero s'est arrêté, comptées depuis 1 : réglages
    /// `lastPageIndex_u_<CLÉ>` et `lastPageIndex_g<groupID>_<CLÉ>`, que Zotero
    /// compte depuis 0. Un EPUB y range autre chose qu'un nombre.
    fn pages_lues(&self) -> Result<HashMap<(Option<i64>, String), i64>, Erreur> {
        let mut pages = HashMap::new();
        self.lire("syncedSettings", &["setting", "value"], "WHERE setting LIKE 'lastPageIndex%'", |r| {
            let (reglage, valeur) = (texte(r, 0)?, texte(r, 1)?);
            let Some((qui, cle)) = reglage.strip_prefix("lastPageIndex_").and_then(|s| s.split_once('_')) else { return Ok(()) };
            let groupe = match qui.strip_prefix('g') {
                Some(groupe) => groupe.parse().ok(),
                None => None,
            };
            if let Ok(page) = valeur.trim().trim_matches('"').parse::<i64>() {
                if page >= 0 && (qui == "u" || groupe.is_some()) {
                    pages.insert((groupe, cle.to_owned()), page + 1);
                }
            }
            Ok(())
        })?;
        Ok(pages)
    }
}

/// Ce qui se déduit d'une notice une fois tout lu.
fn finir(n: &mut Notice) {
    n.annee = champs::annee(&n.champs);
    n.doi = champs::doi(&n.champs);
    n.createurs.retain(|c| !c.nom.is_empty() || !c.prenom.is_empty());
    n.auteurs = n.signataires().map(|c| if c.nom.is_empty() { c.prenom.clone() } else { c.nom.clone() }).collect();
    let directeurs = n.signataires().any(|c| c.role != champs::role_auteur(&n.type_));
    n.directeurs = directeurs;
    n.tags.sort_by_cached_key(|t| crate::mots::plier(t));
    n.auto_tags.sort_by_cached_key(|t| crate::mots::plier(t));
    n.collections.sort_unstable();
    n.notes.sort_by(|a, b| a.titre.cmp(&b.titre));
    // L'ordre de Zotero (`getBestAttachments`) : un PDF d'abord, puis celui
    // dont l'adresse est celle de la notice, puis le plus ancien.
    let adresse = champs::champ(&n.champs, "url").to_owned();
    let meme = |p: &Piece| !adresse.is_empty() && p.adresse == adresse;
    n.pieces.sort_by(|a, b| b.pdf.cmp(&a.pdf).then(meme(b).cmp(&meme(a))).then_with(|| a.ajout.cmp(&b.ajout)).then(a.id.cmp(&b.id)));
}

#[test]
fn position_d_une_piece_sans_balayer_les_reglages_de_toute_la_bibliotheque() {
    let dir = tempfile::tempdir().unwrap();
    let base = crate::essai::bibliotheque(dir.path());
    base.executer("WITH RECURSIVE num(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM num WHERE i<5000)
        INSERT INTO syncedSettings(setting, libraryID, value) SELECT printf('lastPageIndex_u_A%07d', i), 1, i FROM num;");
    for (cle, attendu) in [("PDFREGEL", "lastPageIndex_u_PDFREGEL"), ("PDFGROUP", "lastPageIndex_g5550001_PDFGROUP")] {
        let mut lecture = Lecture::new(&base.db).unwrap();
        let bibliotheques = lecture.bibliotheques().unwrap();
        assert!(lecture.limiter(&bibliotheques, cle, LecturePdf::Position).unwrap());
        let filtre = &lecture.filtres.as_ref().unwrap()["syncedSettings"];
        let sql = format!("SELECT setting, value FROM syncedSettings {filtre}");
        let mut requete = base.db.prepare(&sql).unwrap();
        let lus = requete.query_map([], |r| r.get::<_, String>(0)).unwrap().collect::<Result<Vec<_>, _>>().unwrap();
        assert_eq!(lus, [attendu]);
        // Un compteur SQLite reste comparable sur les machines de CI.
        assert_eq!(requete.get_status(rusqlite::StatementStatus::FullscanStep), 0, "{cle}");
    }
}
