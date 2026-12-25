//! La bibliothèque Zotero pour l'agent du chat : chercher un article, y
//! trouver des passages exacts, le lire page par page, relire les
//! annotations. Sert à l'outil `atelier_library` et à la commande
//! `atelier-zotero-passages-rs`. Rien n'est jamais écrit chez Zotero.

use crate::citable;
use crate::pdf::extract_pdf_pages;
use crate::search::{self, Page};
use crate::zotero;
use atelier_zotero::cherche::{meilleurs, trouver, Trouvailles};
use atelier_zotero::index::{self, Index, Origine};
use atelier_zotero::mots::{Morceaux, Requete};
use atelier_zotero::parallele::pour_chacun;
use atelier_zotero::retrouver::{cle_de_citation, retrouver, Cible};
use atelier_zotero::{annots, ancien, champs, Biblio, Catalogue, Erreur, Notice, Piece};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// PDF où l'on cherche des passages quand aucun article n'est nommé.
const FOUILLES: usize = 8;
/// Passages d'un même article dans une recherche qui en couvre plusieurs.
const PAR_ARTICLE: usize = 2;
/// Texte rendu par une lecture ; au-delà, la suite est annoncée. Le pont vers
/// l'agent refuse 128 Ko : la seconde borne compte les octets du JSON.
const LIRE_MAX: usize = 60_000;
const OCTETS_MAX: usize = 100_000;
/// Morceaux d'un texte dont on ignore les pages.
const PARTIE: usize = 4_000;
/// Sans index, la première question le commence, sans faire attendre plus.
const PATIENCE: Duration = Duration::from_secs(20);

pub struct Library {
    biblio: Biblio,
    cache: PathBuf,
}

/// Un passage exact, prêt à citer.
pub struct Trouve<'a> {
    pub notice: &'a Notice,
    pub piece: &'a Piece,
    /// `None` : le texte vient de Zotero, qui ne dit pas les pages.
    pub page: Option<u32>,
    pub quote: String,
    pub context: String,
    pub score: f64,
}

impl Trouve<'_> {
    pub fn lien(&self) -> String {
        lien(self.notice, self.piece, self.page, &self.quote)
    }
}

fn lien(n: &Notice, p: &Piece, page: Option<u32>, quote: &str) -> String {
    let adresse = zotero::passage_link(&n.cle, &p.cle, &p.fichier, page.unwrap_or(0), quote);
    match page {
        Some(page) => format!("[Ouvrir le passage — p. {page}]({adresse})"),
        None => format!("[Ouvrir le passage]({adresse})"),
    }
}

/// Le texte d'un PDF. `numerotees` : ses pages sont de vraies pages.
struct Texte {
    pages: Vec<Page>,
    numerotees: bool,
}

/// Ce que l'agent doit savoir d'un article pour en parler et le citer.
fn fiche(biblio: &Biblio, cat: &Catalogue, n: &Notice) -> Map<String, Value> {
    let mut f = Map::new();
    f.insert("key".into(), json!(cle_de_citation(cat, n)));
    f.insert("article".into(), json!(n.auteur_annee()));
    f.insert("title".into(), json!(n.titre()));
    if !n.source().is_empty() {
        f.insert("source".into(), json!(n.source()));
    }
    f.insert("pdf".into(), json!(n.pdfs().any(|p| biblio.ouvrable(p))));
    if n.retiree {
        f.insert("retracted".into(), json!(true));
    }
    f
}

fn refus(raison: impl Into<String>) -> Value {
    json!({"ok": false, "error": raison.into()})
}

fn en_clair(morceaux: &Morceaux) -> String {
    morceaux.iter().map(|(texte, _)| texte.as_str()).collect()
}

/// Pourquoi l'article ne se lit pas.
fn sans_pdf(cible: &Cible) -> &'static str {
    let mut pdfs = cible.notice.pdfs().peekable();
    if pdfs.peek().is_none() {
        "cet article n'a pas de PDF dans Zotero"
    } else if pdfs.all(Piece::liee) {
        "son PDF est un fichier lié, hors du dossier de Zotero : Atelier ne le lit pas"
    } else {
        "son PDF est annoncé dans Zotero mais absent de l'ordinateur : l'ouvrir une fois dans Zotero le télécharge"
    }
}

impl Library {
    pub fn new(biblio: Biblio) -> Self {
        let cache = biblio.app().join("zotero-passages");
        Self { biblio, cache }
    }

    /// Celle des réglages de l'app.
    pub fn reglee() -> Self {
        Self::new(Biblio::reglee(&atelier_integrations::app_dir()))
    }

    pub fn biblio(&self) -> &Biblio {
        &self.biblio
    }

    pub fn catalogue(&self) -> Result<std::sync::Arc<Catalogue>, String> {
        self.biblio.catalogue().map_err(|e| match e {
            Erreur::Introuvable => "bibliothèque Zotero introuvable : son dossier se règle dans Réglages › Intégrations".to_string(),
            _ => "bibliothèque Zotero illisible pour l'instant".to_string(),
        })
    }

    /// L'article demandé, ou de quoi le préciser.
    pub fn article<'a>(&self, cat: &'a Catalogue, demande: &str) -> Result<Cible<'a>, Value> {
        retrouver(&self.biblio, cat, demande).map_err(|candidats| {
            if candidats.is_empty() {
                return refus(format!("aucun article « {demande} » dans la bibliothèque Zotero : cherche avec action=search"));
            }
            let mut r = refus(format!("« {demande} » ne désigne pas un seul article : reprends avec la clé du bon"));
            r["candidates"] = candidats.iter().map(|n| Value::Object(fiche(&self.biblio, cat, n))).collect();
            r
        })
    }

    /// L'index du texte, commencé ici s'il n'existe pas encore.
    fn index(&self) -> Option<Index> {
        Index::ouvrir(self.biblio.app()).or_else(|| {
            let debut = Instant::now();
            index::mettre_a_jour(&self.biblio, || debut.elapsed() < PATIENCE).ok()?;
            Index::ouvrir(self.biblio.app())
        })
    }

    /// Le texte par PDFium, page par page ; sans lui, celui que Zotero garde.
    fn texte(&self, p: &Piece) -> Result<Texte, String> {
        let pdf = self.biblio.chemin(&p.cle, &p.fichier);
        let erreur = match extract_pdf_pages(&pdf, &self.cache) {
            Ok(lu) => return Ok(Texte { pages: lu.pages, numerotees: true }),
            Err(e) => e,
        };
        let brut = index::texte(&self.biblio, &p.cle, Origine::Zotero).filter(|t| !t.trim().is_empty()).ok_or(erreur)?;
        let numerotees = brut.trim_end().contains('\u{c}');
        let pages = search::split_pdf_pages(&brut);
        Ok(Texte { pages: if numerotees { pages } else { en_parties(&pages) }, numerotees })
    }

    /// Passages exacts, dans un article ou dans les PDF qui y répondent le mieux.
    pub fn trouver_passages<'a>(&self, cat: &'a Catalogue, cible: Option<Cible<'a>>, query: &str, limit: usize) -> Result<Vec<Trouve<'a>>, String> {
        let limit = limit.clamp(1, 10);
        let ou: Vec<(&Notice, &Piece)> = match cible {
            Some(c) => c.pdfs(&self.biblio).into_iter().map(|p| (c.notice, p)).collect(),
            None => {
                let mots = search::query_tokens(query).join(" ");
                let trouves = self.index().map(|i| meilleurs(cat, &i, &Requete::lire(&mots), FOUILLES * 2)).unwrap_or_default();
                trouves.into_iter().filter(|(_, p)| self.biblio.ouvrable(p)).take(FOUILLES).collect()
            }
        };
        if let (Some(c), true) = (cible, ou.is_empty()) {
            return Err(sans_pdf(&c).into());
        }
        let par_pdf = if cible.is_some() { limit } else { PAR_ARTICLE };
        let lus = pour_chacun(&ou, 4, |(n, p)| {
            let texte = self.texte(p)?;
            let passages = citable::passages(&texte.pages, query, par_pdf);
            Ok::<_, String>(passages.into_iter().map(|t| Trouve {
                notice: n,
                piece: p,
                page: texte.numerotees.then_some(t.page),
                quote: t.quote,
                context: t.context,
                score: t.score,
            }).collect::<Vec<_>>())
        });
        // Un PDF illisible n'éteint pas les autres ; s'ils le sont tous, la
        // raison vaut mieux que « aucun passage ».
        if let Some(Err(e)) = lus.first().filter(|_| lus.iter().all(Result::is_err)) {
            return Err(e.clone());
        }
        let mut passages: Vec<Trouve> = lus.into_iter().filter_map(Result::ok).flatten().collect();
        // À égalité, ma bibliothèque avant celles des groupes.
        passages.sort_by(|a, b| b.score.total_cmp(&a.score).then((a.notice.bibliotheque != cat.mienne()).cmp(&(b.notice.bibliotheque != cat.mienne()))));
        // Le même article, rangé en double, partagé dans un groupe ou repris
        // dans son supplément, ne se cite qu'une fois.
        let mut vues = HashSet::new();
        passages.retain(|t| vues.insert((t.notice.auteur_annee(), t.quote.clone())));
        passages.truncate(limit);
        Ok(passages)
    }

    /// Où en est l'index, s'il n'a pas tout lu.
    fn avancement(&self, cat: &Catalogue) -> Option<Value> {
        let a = Index::ouvrir(self.biblio.app()).map_or_else(|| index::avancement_nul(cat), |i| i.avancement(cat));
        (a.done < a.total).then(|| json!(a))
    }

    pub fn passages(&self, article: Option<&str>, query: &str, limit: usize) -> Result<Value, String> {
        if query.trim().is_empty() {
            return Err("query manquant : ce que les passages doivent dire".into());
        }
        let cat = self.catalogue()?;
        let cible = match article.map(|a| self.article(&cat, a)).transpose() {
            Ok(c) => c,
            Err(refus) => return Ok(refus),
        };
        let trouves = self.trouver_passages(&cat, cible, query, limit)?;
        let mut r = json!({"ok": true});
        if let Some(c) = cible {
            r["article"] = Value::Object(fiche(&self.biblio, &cat, c.notice));
        } else if let Some(a) = self.avancement(&cat) {
            r["indexing"] = a;
        }
        r["passages"] = trouves.iter().map(|t| {
            let mut p = if cible.is_none() { fiche(&self.biblio, &cat, t.notice) } else { Map::new() };
            p.remove("pdf");
            if let Some(page) = t.page {
                p.insert("page".into(), json!(page));
            }
            p.insert("quote".into(), json!(t.quote));
            p.insert("context".into(), json!(t.context));
            p.insert("markdownLink".into(), json!(t.lien()));
            Value::Object(p)
        }).collect();
        if trouves.is_empty() {
            r["hint"] = json!("aucun passage : reprends avec les mots de l'article, dans sa langue, ou lis-le avec action=read");
        }
        Ok(r)
    }

    /// Notices, annotations et texte, l'article nommé d'abord, puis ceux qui
    /// répondent à plus d'endroits.
    pub fn search(&self, query: &str, limit: usize) -> Result<Value, String> {
        if query.trim().is_empty() {
            return Err("query manquant : un auteur, un titre, ou ce dont l'article parle".into());
        }
        let limit = limit.clamp(1, 25);
        let cat = self.catalogue()?;
        let index = self.index();
        let trouvailles = trouver(&self.biblio, query, 50)?;
        let nomme = retrouver(&self.biblio, &cat, query);

        let mut vus = Vus::default();
        let candidats = nomme.as_ref().map_or_else(|liste| liste.clone(), |c| vec![c.notice]);
        for n in candidats.into_iter().chain(ancien::notices(&cat, query)) {
            vus.noter(n.id, "notice");
        }
        vus.noter_les_textes(&trouvailles);
        // Rien d'exact : les articles qui portent les mots, même épars.
        if vus.ordre.len() < limit {
            let mots = Requete::lire(&search::query_tokens(query).join(" "));
            for (n, _) in index.iter().flat_map(|i| meilleurs(&cat, i, &mots, limit)) {
                if !vus.par_id.contains_key(&n.id) {
                    vus.noter(n.id, "words");
                }
            }
        }
        let premier = nomme.ok().map(|c| c.notice.id);
        vus.ordre.sort_by_key(|id| (Some(*id) != premier, std::cmp::Reverse(vus.par_id[id].ou.len())));
        let par_id: HashMap<i64, &Notice> = cat.notices.iter().map(|n| (n.id, n)).collect();
        let results: Vec<Value> = vus.ordre.iter().take(limit).filter_map(|id| {
            let (n, vu) = (par_id.get(id)?, &vus.par_id[id]);
            let mut f = fiche(&self.biblio, &cat, n);
            f.insert("in".into(), json!(vu.ou));
            f.extend(vu.extraits.iter().map(|(nom, texte)| ((*nom).to_string(), json!(texte))));
            Some(Value::Object(f))
        }).collect();
        let mut r = json!({"ok": true, "found": vus.ordre.len().max(trouvailles.text_total).max(trouvailles.annotations_total), "results": results});
        if let Some(a) = self.avancement(&cat) {
            r["indexing"] = a;
        }
        Ok(r)
    }

    /// Le texte d'un PDF, page par page.
    pub fn read(&self, article: &str, pages: Option<&str>) -> Result<Value, String> {
        let cat = self.catalogue()?;
        let cible = match self.article(&cat, article) {
            Ok(c) => c,
            Err(refus) => return Ok(refus),
        };
        let voulues = etendue(pages.unwrap_or(""))?;
        let mut r = json!({"ok": true, "article": fiche(&self.biblio, &cat, cible.notice)});
        let pdfs = cible.pdfs(&self.biblio);
        // Le premier qui se lit : une numérisation sans texte laisse sa place.
        let mut raison = None;
        let lu = pdfs.iter().enumerate().find_map(|(i, p)| self.texte(p).map(|t| (i, t)).map_err(|e| raison.get_or_insert(e)).ok());
        let Some((choisi, texte)) = lu else {
            // Sans texte, le résumé vaut mieux que rien, et il se nomme.
            r["ok"] = json!(false);
            r["error"] = json!(raison.unwrap_or_else(|| sans_pdf(&cible).into()));
            let resume = cible.notice.champ("abstractNote");
            if !resume.is_empty() {
                r["abstract"] = json!(resume);
            }
            return Ok(r);
        };
        let derniere = texte.pages.last().map_or(0, |p| p.page);
        if *voulues.start() > derniere {
            return Err(format!("page {} : ce PDF finit à la page {derniere}", voulues.start()));
        }
        let nom = if texte.numerotees { "page" } else { "part" };
        let (mut rendues, mut caracteres, mut octets) = (Vec::new(), 0, 0);
        for p in texte.pages.iter().filter(|p| voulues.contains(&p.page)) {
            let cout = json!(p.text).to_string().len();
            caracteres += p.text.chars().count();
            octets += cout;
            if !rendues.is_empty() && (caracteres > LIRE_MAX || octets > OCTETS_MAX) {
                r["next"] = json!(format!("{}-", p.page));
                break;
            }
            // Une page démesurée (une affiche, un tableau) se coupe.
            let coupee: String = p.text.chars().take(if cout > OCTETS_MAX { LIRE_MAX / 4 } else { LIRE_MAX }).collect();
            let mut page = json!({nom: p.page, "text": coupee});
            if coupee.len() < p.text.len() {
                page["cut"] = json!(true);
            }
            rendues.push(page);
        }
        r["pdfFile"] = json!(pdfs[choisi].fichier);
        r[if texte.numerotees { "lastPage" } else { "lastPart" }] = json!(derniere);
        r["pages"] = json!(rendues);
        if pdfs.len() > 1 {
            let autres = pdfs.iter().enumerate().filter(|(i, _)| *i != choisi);
            r["otherPdfs"] = autres.map(|(_, p)| json!({"article": p.cle, "pdfFile": p.fichier})).collect();
        }
        Ok(r)
    }

    /// Surlignages et notes d'un article, d'Atelier et de Zotero.
    pub fn annotations(&self, article: &str) -> Result<Value, String> {
        let cat = self.catalogue()?;
        let Cible { notice: n, piece } = match self.article(&cat, article) {
            Ok(c) => c,
            Err(refus) => return Ok(refus),
        };
        let marques = self.biblio.marques();
        let (mut octets, mut total) = (0, 0);
        let mut garder = |v: Value| {
            total += 1;
            octets += v.to_string().len();
            (octets < OCTETS_MAX).then_some(v)
        };
        let mut notees = Vec::new();
        for p in n.pdfs().filter(|p| piece.is_none_or(|voulu| voulu.cle == p.cle)) {
            for a in annots::d_un_pdf(p, &marques) {
                let mut v = json!(a);
                if self.biblio.ouvrable(p) {
                    v["markdownLink"] = json!(lien(n, p, u32::try_from(a.page).ok().filter(|page| *page > 0), &a.text));
                }
                notees.extend(garder(v));
            }
        }
        let notes: Vec<Value> =
            n.notes.iter().filter_map(|note| garder(json!({"title": note.titre, "text": champs::texte_brut(&note.html)}))).collect();
        let mut r = json!({"ok": true, "article": fiche(&self.biblio, &cat, n)});
        if total > notees.len() + notes.len() {
            r["omitted"] = json!(total - notees.len() - notes.len());
        }
        r["annotations"] = json!(notees);
        r["notes"] = json!(notes);
        Ok(r)
    }
}

/// Articles trouvés, dans l'ordre où ils se présentent.
#[derive(Default)]
struct Vus {
    ordre: Vec<i64>,
    par_id: HashMap<i64, Vu>,
}

#[derive(Default)]
struct Vu {
    ou: Vec<&'static str>,
    extraits: Vec<(&'static str, String)>,
}

impl Vus {
    fn noter(&mut self, id: i64, ou: &'static str) -> &mut Vu {
        let ordre = &mut self.ordre;
        let vu = self.par_id.entry(id).or_insert_with(|| {
            ordre.push(id);
            Vu::default()
        });
        if !vu.ou.contains(&ou) {
            vu.ou.push(ou);
        }
        vu
    }

    fn noter_les_textes(&mut self, t: &Trouvailles) {
        for dans in &t.annotations {
            let extrait = dans.hits.first().map(|h| format!("p. {} : {}", h.page, en_clair(&h.parts)));
            self.noter(dans.id, "annotations").extraits.extend(extrait.map(|e| ("annotation", e)));
        }
        for dans in &t.text {
            self.noter(dans.id, "text").extraits.push(("extract", en_clair(&dans.parts)));
        }
    }
}

/// Un long texte sans pages, en parties coupées aux mots.
fn en_parties(pages: &[Page]) -> Vec<Page> {
    let mut parties = vec![String::new()];
    for morceau in pages.iter().flat_map(|p| p.text.split_inclusive(char::is_whitespace)) {
        if parties.last().is_some_and(|p| p.len() >= PARTIE) {
            parties.push(String::new());
        }
        if let Some(p) = parties.last_mut() {
            p.push_str(morceau);
        }
    }
    parties.into_iter().zip(1..).map(|(text, page)| Page { page, text }).collect()
}

/// « 5 », « 3-7 », « 12- » ; vide : tout.
fn etendue(pages: &str) -> Result<std::ops::RangeInclusive<u32>, String> {
    let lire = |s: &str, sinon: u32| match s.trim() {
        "" => Ok(sinon),
        s => s.parse::<u32>().ok().filter(|n| *n > 0).ok_or_else(|| format!("pages « {pages} » : écris « 5 », « 3-7 » ou « 12- »")),
    };
    match pages.split_once(['-', '–']) {
        Some((de, a)) => Ok(lire(de, 1)?..=lire(a, u32::MAX)?),
        None if pages.trim().is_empty() => Ok(1..=u32::MAX),
        None => lire(pages, 1).map(|n| n..=n),
    }
}
