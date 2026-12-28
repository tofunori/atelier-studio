//! Annotations d'Atelier et de Zotero, lues de la même façon partout : ce que
//! la bibliothèque compte est ce que le serveur d'annotations liste.

use crate::catalogue::{AnnotationZotero, Catalogue, Notice, Piece};
use crate::marques::Marques;
use serde::Serialize;
use serde_json::Value;
use std::cmp::Ordering;
use std::collections::HashMap;

/// Tampons du lecteur (`STAMPS` de `gallery/src/browser/pdf_tools.ts`).
pub const TAMPONS: [(&str, &str); 6] = [
    ("verif", "À vérifier"),
    ("imp", "Important"),
    ("ok", "D'accord"),
    ("no", "Désaccord"),
    ("cite", "À citer"),
    ("def", "Définition"),
];

/// Couleurs des lecteurs d'Atelier et de Zotero, par leur nom ; vide pour une
/// couleur que ni l'un ni l'autre ne propose.
pub fn nom_de_couleur(couleur: &str) -> &'static str {
    const NOMS: [(&str, &str); 14] = [
        ("255,213,74", "jaune"),
        ("#ffd400", "jaune"),
        ("120,220,140", "vert"),
        ("#5fb236", "vert"),
        ("120,170,255", "bleu"),
        ("#2ea8e5", "bleu"),
        ("255,140,160", "rose"),
        ("255,160,80", "orange"),
        ("185,150,255", "violet"),
        ("#ff6666", "rouge"),
        ("#e56eee", "magenta"),
        ("#a28ae5", "violet"),
        ("#f19837", "orange"),
        ("#aaaaaa", "gris"),
    ];
    let serree = couleur.split_whitespace().collect::<String>().to_lowercase();
    NOMS.iter().find(|(valeur, _)| serree.contains(valeur)).map_or("", |(_, nom)| nom)
}

/// Annotation du lecteur d'Atelier, réduite à ce qui se lit.
#[derive(Debug, Clone, PartialEq)]
pub struct Atelier {
    pub id: String,
    /// `hl` (défaut), `ul`, `st`, `note`, `area`, `text`, `stamp`, `comment`.
    pub genre: String,
    pub page: String,
    pub passage: String,
    pub note: String,
    pub tampon: &'static str,
    pub couleur: String,
    /// Part de la page au-dessus de l'annotation.
    pub haut: f64,
    pub claude: bool,
}

fn mot(v: &Value, cle: &str) -> String {
    match v.get(cle) {
        Some(Value::String(s)) => s.trim().to_owned(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn d_un_trait(texte: &str) -> String {
    texte.split_whitespace().collect::<Vec<_>>().join(" ")
}

impl Atelier {
    /// `None` : rien à lire (une zone capturée sans note, par exemple).
    pub fn lire(a: &Value) -> Option<Self> {
        let genre = Some(mot(a, "kind")).filter(|k| !k.is_empty()).unwrap_or_else(|| "hl".into());
        // Un marquage garde sa note dans `memo` ; son champ `note` est celui du
        // chat. Un passage annoté, une note libre et une zone n'ont que `note`
        // (`noteField` du lecteur), et le texte d'une zone de texte est ce que
        // le lecteur a écrit sur la page.
        let note = match genre.as_str() {
            "comment" | "note" | "area" => Some(mot(a, "note")).filter(|n| !n.is_empty()).unwrap_or_else(|| mot(a, "memo")),
            "text" => mot(a, "text"),
            _ => mot(a, "memo"),
        };
        let tampon = if genre == "stamp" {
            let id = mot(a, "stamp");
            TAMPONS.iter().find(|(k, _)| *k == id).unwrap_or(&TAMPONS[0]).1
        } else {
            ""
        };
        // Un trait d'union conditionnel en fin de ligne (« al\u{ad} bedo »)
        // disparaît avec l'espace qui le suit.
        let passage = if genre == "text" { String::new() } else { mot(a, "text") };
        let passage = d_un_trait(&passage.replace("\u{ad} ", "").replace('\u{ad}', ""));
        if passage.is_empty() && note.is_empty() && tampon.is_empty() {
            return None;
        }
        let haut = a.pointer("/rects/0/1").or_else(|| a.pointer("/pin/1")).and_then(Value::as_f64).unwrap_or(0.0);
        Some(Self {
            id: mot(a, "id"),
            genre,
            page: mot(a, "page"),
            passage,
            note,
            tampon,
            couleur: mot(a, "color"),
            haut,
            claude: mot(a, "by") == "claude",
        })
    }
}

/// `zotero/<clé>/<fichier>.pdf` → clé de la pièce jointe.
pub fn cle_de(rel: &str) -> Option<&str> {
    let (cle, _) = rel.strip_prefix("zotero/")?.split_once('/')?;
    (cle.len() == 8 && cle.bytes().all(|c| c.is_ascii_alphanumeric())).then_some(cle)
}

/// Le store `pdf_annots.json`, rangé par clé de PDF.
pub fn par_pdf(store: &serde_json::Map<String, Value>) -> HashMap<String, Vec<Atelier>> {
    let mut rangees: HashMap<String, Vec<Atelier>> = HashMap::new();
    for (rel, liste) in store {
        let Some(cle) = cle_de(rel) else { continue };
        let lues = liste.as_array().into_iter().flatten().filter_map(Atelier::lire);
        rangees.entry(cle.to_owned()).or_default().extend(lues);
    }
    rangees
}

impl AnnotationZotero {
    /// Passage et commentaire ; `None` : rien à lire (un trait de crayon).
    pub fn lisible(&self) -> Option<(String, String)> {
        let (passage, note) = (d_un_trait(&self.texte), self.note.trim().to_owned());
        (!passage.is_empty() || !note.is_empty()).then_some((passage, note))
    }

    fn position(&self) -> Value {
        serde_json::from_str(&self.position).unwrap_or(Value::Null)
    }

    /// Page depuis 1 : celle de `position`, sinon le début de `sortIndex`.
    fn page(&self, position: &Value) -> i64 {
        let page = position.get("pageIndex").and_then(Value::as_i64);
        page.or_else(|| self.ordre.split('|').next()?.parse().ok()).unwrap_or(0) + 1
    }

    /// Part de la page au-dessus. `sortIndex` finit par la distance au haut,
    /// en points ; le haut du premier rectangle donne le reste de la page.
    fn haut(&self, position: &Value) -> f64 {
        let dessus: f64 = self.ordre.rsplit('|').next().and_then(|t| t.parse().ok()).unwrap_or(0.0);
        let dessous = position.pointer("/rects/0/3").and_then(Value::as_f64).unwrap_or(0.0);
        if dessus + dessous > 0.0 { dessus / (dessus + dessous) } else { 0.0 }
    }

    /// Même vocabulaire que les annotations d'Atelier.
    fn genre(&self) -> &'static str {
        match self.type_ {
            2 => "note",
            3 => "area",
            4 => "ink",
            5 => "ul",
            6 => "text",
            _ => "hl",
        }
    }
}

/// Annotation d'un article, quelle que soit son origine.
#[derive(Debug, Clone, Serialize)]
pub struct Annotation {
    pub id: String,
    pub from: &'static str,
    pub pdf: String,
    pub file: String,
    pub page: i64,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub label: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub text: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub note: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub color: String,
    pub kind: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub claude: bool,
    #[serde(skip)]
    haut: f64,
}

impl Annotation {
    fn d_atelier(a: Atelier, pdf: &str, fichier: &str) -> Self {
        Self {
            from: "atelier",
            pdf: pdf.to_owned(),
            file: fichier.to_owned(),
            page: a.page.parse().unwrap_or(1),
            label: String::new(),
            note: match (a.tampon, a.note.as_str()) {
                ("", note) => note.to_owned(),
                (tampon, "") => tampon.to_owned(),
                (tampon, note) => format!("{tampon} : {note}"),
            },
            id: a.id,
            text: a.passage,
            color: a.couleur,
            kind: a.genre,
            claude: a.claude,
            haut: a.haut,
        }
    }
}

fn dans_l_ordre(mut liste: Vec<Annotation>) -> Vec<Annotation> {
    liste.sort_by(|a, b| a.page.cmp(&b.page).then(a.haut.partial_cmp(&b.haut).unwrap_or(Ordering::Equal)));
    liste
}

/// Annotations faites dans Atelier sur des PDF que Zotero n'a plus, par clé
/// de PDF : l'article est parti, ce qu'on y a noté reste.
pub fn sans_pdf(cat: &Catalogue, marques: &Marques) -> Vec<(String, Vec<Annotation>)> {
    let perdues = marques.annotations.iter().filter(|(cle, liste)| !liste.is_empty() && cat.fichier(cle).is_none());
    let mut rangees: Vec<(String, Vec<Annotation>)> = perdues
        .map(|(cle, liste)| (cle.clone(), dans_l_ordre(liste.iter().cloned().map(|a| Annotation::d_atelier(a, cle, "")).collect())))
        .collect();
    rangees.sort_by(|a, b| a.0.cmp(&b.0));
    rangees
}

/// Annotations lisibles d'un PDF, dans l'ordre de la page.
pub fn d_un_pdf(piece: &Piece, marques: &Marques) -> Vec<Annotation> {
    let atelier = marques.annotations.get(&piece.cle).into_iter().flatten().cloned();
    let mut liste: Vec<Annotation> = atelier.map(|a| Annotation::d_atelier(a, &piece.cle, &piece.fichier)).collect();
    liste.extend(piece.annotations.iter().filter_map(|a| {
        let (text, note) = a.lisible()?;
        let position = a.position();
        let page = a.page(&position);
        Some(Annotation {
            id: a.cle.clone(),
            from: "zotero",
            pdf: piece.cle.clone(),
            file: piece.fichier.clone(),
            page,
            // L'étiquette ne dit rien de plus quand c'est le numéro de page.
            label: if a.etiquette == page.to_string() { String::new() } else { a.etiquette.clone() },
            text,
            note,
            color: a.couleur.clone(),
            kind: a.genre().into(),
            claude: false,
            haut: a.haut(&position),
        })
    }));
    dans_l_ordre(liste)
}

/// Nombre d'annotations lisibles d'une notice, tous PDF réunis.
pub fn compter(notice: &Notice, marques: &Marques) -> usize {
    let zotero = |p: &Piece| p.annotations.iter().filter(|a| !(a.texte.trim().is_empty() && a.note.trim().is_empty())).count();
    notice.pdfs().map(|p| marques.annotations.get(&p.cle).map_or(0, Vec::len) + zotero(p)).sum()
}

/// Annotation Zotero à dessiner sur la page, en points PDF.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Dessin {
    pub id: String,
    pub page: i64,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub label: String,
    #[serde(rename = "type")]
    pub type_: &'static str,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub text: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub note: String,
    pub color: String,
    pub rects: Vec<[f64; 4]>,
}

/// Toutes les annotations Zotero d'un PDF, même muettes. Un passage à cheval
/// sur deux pages en donne deux, de même `id`.
pub fn dessins(piece: &Piece) -> Vec<Dessin> {
    let mut liste = Vec::new();
    for a in &piece.annotations {
        let position = a.position();
        let page = a.page(&position);
        let mut poser = |page: i64, rects: Vec<[f64; 4]>| {
            if rects.is_empty() {
                return;
            }
            liste.push(Dessin {
                id: a.cle.clone(),
                page,
                label: a.etiquette.clone(),
                type_: match a.type_ {
                    2 => "note",
                    3 => "image",
                    4 => "ink",
                    5 => "underline",
                    6 => "text",
                    _ => "highlight",
                },
                text: d_un_trait(&a.texte),
                note: a.note.trim().to_owned(),
                color: a.couleur.clone(),
                rects,
            });
        };
        let mut ici = cadres(position.get("rects"));
        if ici.is_empty() {
            ici.extend(cadre_des_traits(&position));
        }
        poser(page, ici);
        poser(page + 1, cadres(position.get("nextPageRects")));
    }
    liste
}

fn cadres(rects: Option<&Value>) -> Vec<[f64; 4]> {
    let cadre = |r: &Value| {
        let r: Vec<f64> = r.as_array()?.iter().filter_map(Value::as_f64).collect();
        let [a, b, c, d] = *<&[f64; 4]>::try_from(r.as_slice()).ok()?;
        Some([a.min(c), b.min(d), a.max(c), b.max(d)])
    };
    rects.and_then(Value::as_array).into_iter().flatten().filter_map(cadre).collect()
}

/// Un dessin à la main n'a pas de cadre, seulement des traits
/// (`paths` : `[x, y, x, y, …]`) et leur épaisseur.
fn cadre_des_traits(position: &Value) -> Option<[f64; 4]> {
    let mut cadre: Option<[f64; 4]> = None;
    for trait_ in position.get("paths")?.as_array()? {
        let points: Vec<f64> = trait_.as_array()?.iter().filter_map(Value::as_f64).collect();
        for p in points.chunks_exact(2) {
            let c = cadre.get_or_insert([p[0], p[1], p[0], p[1]]);
            *c = [c[0].min(p[0]), c[1].min(p[1]), c[2].max(p[0]), c[3].max(p[1])];
        }
    }
    let marge = position.get("width").and_then(Value::as_f64).unwrap_or(1.0) / 2.0;
    cadre.map(|c| [c[0] - marge, c[1] - marge, c[2] + marge, c[3] + marge])
}
