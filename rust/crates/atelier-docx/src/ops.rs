//! Une retouche décrite en JSON, appliquée par le panneau comme par l'agent.
//!
//! Le panneau parle en positions (caractères du texte courant d'un
//! paragraphe) ; l'agent parle en passages cités (`find`), avec ou sans
//! paragraphe : sans paragraphe, le passage doit être unique dans le document.

use crate::erase::{Erased, delete_range};
use crate::float::{self, Wrap};
use crate::format::{self, ParaProps, RunProps};
use crate::list_edit::{self, ListSet};
use crate::lists::ListFormat;
use crate::margins::{self, Margins};
use crate::review::{self, Decision};
use crate::model::{DocModel, Segment};
use crate::picture::{self, Picture};
use crate::place::{Place, Shift};
use crate::table_edit::{self, Pen, Preset, Side};
use crate::typed::{self, Automated};
use crate::{Docx, Result, Signature, caption_edit, caption_style, comments, crossref, edit, equation, err, hidden, link, recount, sections, structure, style_edit, toc};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fmt::Write as _;

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    Accept { id: u32 },
    Reject { id: u32 },
    AcceptAll { author: Option<String> },
    RejectAll { author: Option<String> },
    /// Remplace un passage cité (`with` vide = supprimer).
    Replace { paragraph: Option<String>, find: String, occurrence: Option<usize>, with: String },
    /// Remplace les caractères [start, end) (frappe, retour arrière, Suppr).
    /// `props` : mise en forme choisie avant de taper (⌘B sans sélection),
    /// posée sur le seul texte ajouté.
    ReplaceRange { paragraph: String, start: usize, end: usize, with: String, #[serde(default)] props: Option<RunProps> },
    /// Efface de `start` dans `paragraph` à `end` dans `to`, par-dessus les
    /// paragraphes et les tableaux, puis écrit `with` (`\n` : un paragraphe
    /// de plus, `\u{b}` : à la ligne) ou le collage `paragraphs`.
    DeleteRange {
        paragraph: String,
        start: usize,
        to: String,
        end: usize,
        #[serde(default)]
        with: String,
        #[serde(default)]
        paragraphs: Vec<Vec<crate::paste::RunIn>>,
    },
    Insert { paragraph: String, at: usize, with: String, #[serde(default)] props: Option<RunProps> },
    /// Entrée : coupe le paragraphe à la position `at`.
    Split { paragraph: String, at: usize },
    /// Retour arrière en début de paragraphe : le recolle au précédent.
    Join { paragraph: String },
    /// Nouveau paragraphe après `after` (même style que lui, ou le style
    /// suivant d'un titre), contenant `text`.
    InsertParagraph { after: String, text: String },
    Comment { paragraph: Option<String>, find: String, occurrence: Option<usize>, text: String },
    CommentRange { paragraph: String, start: usize, end: usize, text: String },
    Reply { parent: u32, text: String },
    /// Réécrit un commentaire ou une réponse de l'auteur qui signe.
    EditComment { id: u32, text: String },
    Resolve { id: u32, done: Option<bool> },
    DeleteComment { id: u32 },
    FormatRange { paragraph: String, start: usize, end: usize, props: RunProps },
    FormatText { paragraph: Option<String>, find: String, occurrence: Option<usize>, props: RunProps },
    FormatParagraph { paragraph: String, props: ParaProps },
    /// Change la définition d'un style de paragraphe : tous ceux qui le portent
    /// suivent.
    StyleSet { style: String, #[serde(default)] para: ParaProps, #[serde(default)] run: RunProps },
    /// Le style du paragraphe prend l'allure qu'on lui a donnée à la main ; pour
    /// les caractères, celle du `at`-ième.
    StyleAdopt { paragraph: String, at: usize },
    /// Puces et numéros des paragraphes : les mettre (`bullet`, `number`),
    /// les retirer (`off` ; `unmark` laisse le texte en retrait), changer de
    /// niveau (`in`, `out`), repartir de 1 (`restart`) ou reprendre le compte
    /// de la liste précédente (`continue`).
    List { paragraphs: Vec<String>, set: ListSet },
    /// Format des numéros ou des puces des paragraphes, `all` : de toute leur
    /// liste.
    ListFormat { paragraphs: Vec<String>, format: ListFormat, #[serde(default)] all: bool },
    /// Lien sur les caractères [start, end), ou à cette position avec le
    /// texte `text` ; sur un lien, le change. `url` vide : le retire. Un lien
    /// ne se suit pas, son texte si.
    Link { paragraph: String, start: usize, end: usize, url: String, #[serde(default)] text: Option<String> },
    LinkText { paragraph: Option<String>, find: String, occurrence: Option<usize>, url: String, #[serde(default)] text: Option<String> },
    /// Marges de la page, en points (jamais en suivi : une section n'a pas de
    /// place où montrer son ancien état).
    /// Celles de la section de `paragraph`, et des sections de même page.
    PageMargins { #[serde(default)] paragraph: Option<String>, margins: Margins },
    /// Tourne les pages (`landscape`), règle leurs marges et leurs numéros de
    /// ligne, de `from` à `to` : jusqu'à la fin sans `to`, tout le document sans
    /// `from`. Jamais en suivi.
    PageSetup { #[serde(default)] from: Option<String>, #[serde(default)] to: Option<String>, #[serde(default)] landscape: Option<bool>, #[serde(default)] margins: Option<Margins>, #[serde(default)] lines: Option<sections::Lines> },
    /// Ce qui suit la position `at` commence la feuille suivante.
    PageBreak { paragraph: String, at: usize },
    /// Un cran de retrait de plus (`by` = 1) ou de moins (-1) : le niveau
    /// d'un élément de liste, sinon le taquet par défaut suivant.
    Indent { paragraphs: Vec<String>, by: i8 },
    /// Lignes vides au-dessus ou en dessous de celle du paragraphe (cellule).
    InsertRow { paragraph: String, #[serde(default)] above: bool, #[serde(default = "one")] count: usize },
    /// La ligne du paragraphe, et celles jusqu'à la cellule de `to`.
    DeleteRow { paragraph: String, to: Option<String> },
    /// Tout le tableau de la cellule `paragraph`.
    DeleteTable { paragraph: String },
    /// Colonnes vides à gauche ou à droite (jamais en suivi).
    InsertColumn { paragraph: String, #[serde(default)] left: bool, #[serde(default = "one")] count: usize },
    /// La colonne du paragraphe, et celles jusqu'à la cellule de `to`.
    DeleteColumn { paragraph: String, to: Option<String> },
    /// Tableau vide à la position `at` du paragraphe, large comme le texte.
    InsertTable { paragraph: String, at: usize, rows: usize, cols: usize },
    /// Réunit les cellules, de celle du paragraphe à celle de `to`. Comme les
    /// retouches qui suivent, jamais en suivi : Word n'en garde pas la trace.
    MergeCells { paragraph: String, to: String },
    /// Fractionne une cellule ; sans `rows` ni `cols`, défait sa fusion.
    SplitCell { paragraph: String, rows: Option<usize>, cols: Option<usize> },
    /// Bordures de tout le tableau, ou des cellules jusqu'à celle de `to` :
    /// d'un coup (`preset`), ou bord par bord (`sides`, tracés si `on`).
    TableBorders {
        paragraph: String,
        to: Option<String>,
        preset: Option<Preset>,
        #[serde(default)]
        sides: Vec<Side>,
        #[serde(default = "yes")]
        on: bool,
        #[serde(default)]
        line: Pen,
    },
    /// Répète les `rows` premières lignes en haut de chaque page.
    TableHeader { paragraph: String, rows: usize },
    /// Largeur de chaque colonne de la grille, et de combien le tableau va
    /// vers la droite, en points.
    ColumnWidths { paragraph: String, widths: Vec<f32>, #[serde(default)] shift: f32 },
    /// Style de tableau, par son identifiant ou son nom.
    TableStyle { paragraph: String, style: String },
    /// Appel de note à la position `at`, et la note qui porte `text`.
    InsertNote { paragraph: String, at: usize, text: String, #[serde(default)] endnote: bool },
    /// Image à la position `at` : dans la ligne, ou seule dans son paragraphe
    /// (`place`). L'appelant en charge les octets ([`picture::fill`]).
    InsertImage { paragraph: String, at: usize, #[serde(default)] place: Place, #[serde(flatten)] picture: Picture },
    /// Plusieurs images d'un geste, l'une après l'autre ; `over` : à la place
    /// du texte qui va de `at` jusque-là.
    InsertImages { paragraph: String, at: usize, #[serde(default)] place: Place, images: Vec<Picture>, #[serde(default)] over: Option<Until> },
    /// Remplace la `index`-ième figure (depuis 0) du paragraphe : même place,
    /// même largeur, même paragraphe (et donc même style). En suivi, l'ancienne
    /// barrée et la nouvelle ajoutée. `alt` vide : celui de l'ancienne.
    ReplaceImage { paragraph: String, index: usize, #[serde(flatten)] picture: Picture },
    /// Porte la `index`-ième figure du paragraphe à un autre endroit du texte,
    /// dans une ligne ou seule. Une figure seule dans son paragraphe se déplace
    /// plutôt avec lui et sa légende : [`Op::MoveFigure`].
    MoveImage { paragraph: String, index: usize, #[serde(flatten)] to: Shift },
    /// Efface la `index`-ième figure (depuis 0) du paragraphe d'un bloc.
    DeleteImage { paragraph: String, index: usize },
    /// Déplace la figure du paragraphe `paragraph`, avec sa légende, devant
    /// le paragraphe `to` (ou juste après lui, avec `after`). En suivi :
    /// l'ancienne place barrée et la nouvelle ajoutée, comme un
    /// couper-coller dans Word, à accepter ou refuser d'un seul geste.
    MoveFigure { paragraph: String, to: String, #[serde(default)] after: bool },
    /// Déplace le tableau où est `paragraph`, avec sa légende, devant le
    /// paragraphe `to`, ou juste après lui (`after`).
    MoveTable { paragraph: String, to: String, #[serde(default)] after: bool },
    /// Largeur (en pixels à 96 ppp) de la `index`-ième figure du
    /// paragraphe, proportions gardées. Jamais en suivi : Word ne suit pas
    /// la taille d'une image.
    ResizeImage { paragraph: String, index: usize, width: u32 },
    /// Habillage de la `index`-ième figure : dans la ligne, le texte autour,
    /// au-dessus et au-dessous, devant ou derrière ; et sa place. Une figure
    /// garde sa légende avec elle. Jamais en suivi, comme dans Word.
    WrapImage { paragraph: String, index: usize, #[serde(flatten)] ask: Wrap },
    /// Légende neuve, « Figure 2. », sous une image ou au-dessus du tableau de
    /// `paragraph`. Son numéro et ceux d'après suivent.
    InsertCaption { paragraph: String, #[serde(flatten)] ask: caption_edit::Ask },
    /// Le mot d'une légende : « Figure 2 » devient « Tableau 1 ».
    CaptionLabel { paragraph: String, label: String },
    /// Une légende au-dessus de son image ou de son tableau, ou au-dessous.
    CaptionSide { paragraph: String, side: caption_edit::Side },
    /// La même allure et la même forme à toutes les légendes du document : celles de
    /// Word, ou de son gabarit. Jamais en suivi, comme un style.
    CaptionStyle { #[serde(flatten)] rule: caption_style::Rule },
    /// Renvoi à la légende du paragraphe `to`, à la position `at` : « Figure 2 »,
    /// « Fig. 2 » ou « 2 », qui reste au bon numéro ; « page 3 » (`page`, que donne la
    /// page de l'éditeur) ou « ci-dessus », qui la suivent. `over` : à la place du
    /// texte qui va de `at` jusque-là.
    InsertRef { paragraph: String, at: usize, to: String, #[serde(default)] form: crossref::Form, #[serde(default)] page: Option<String>, #[serde(default)] over: Option<Until> },
    /// Table des matières, ou liste des figures ou des tableaux, à la position `at` :
    /// une ligne par titre jusqu'au niveau `levels`, ou par légende. Jamais en suivi.
    InsertToc { paragraph: String, at: usize, #[serde(default)] of: toc::Of, #[serde(default)] levels: Option<u8> },
    /// Met à jour la table où est `paragraph`, et change ses niveaux s'ils sont donnés.
    UpdateToc { paragraph: String, #[serde(default)] levels: Option<u8> },
    /// Retire la table où est `paragraph`, avec son titre.
    DeleteToc { paragraph: String },
    /// Les pages où sont maintenant les titres de nos tables, et de celle où est
    /// `paragraph`, celle qu'on vient de demander : elles suivent le geste d'avant,
    /// sans en être un de plus ([`Op::trails`]).
    TocPages { #[serde(default)] paragraph: Option<String>, pages: HashMap<String, String> },
    /// Texte de remplacement de la `index`-ième figure (hors suivi).
    SetImageAlt { paragraph: String, index: usize, alt: String },
    /// Corrige la `index`-ième équation (depuis 0) du paragraphe d'après son
    /// LaTeX ; en suivi, seuls les signes qui changent sont barrés ou ajoutés.
    /// `display` la centre sur sa ligne, ou la rend au texte ; `numbered` lui donne
    /// un numéro contre la marge, ou le lui ôte.
    ReplaceMath { paragraph: String, index: usize, latex: String, #[serde(flatten)] stand: equation::Stand },
    /// Nouvelle équation, écrite en LaTeX, à la position `at` du paragraphe :
    /// dans la ligne, centrée sur la sienne (`display`), ou centrée avec un numéro
    /// contre la marge (`numbered`). `over` : à la place du texte qui va de `at`
    /// jusque-là.
    InsertMath {
        paragraph: String,
        #[serde(default)]
        at: usize,
        latex: String,
        #[serde(default)]
        display: bool,
        #[serde(default)]
        numbered: bool,
        #[serde(default)]
        over: Option<Until>,
    },
    /// Porte la `index`-ième équation du paragraphe à un autre endroit du texte.
    MoveMath { paragraph: String, index: usize, #[serde(flatten)] to: Shift },
    /// Collage riche : morceaux mis en forme et équations, un paragraphe
    /// par élément de `paragraphs`.
    InsertRuns { paragraph: String, at: usize, paragraphs: Vec<Vec<crate::paste::RunIn>> },
    /// Citation Zotero vivante à la position `at` (champ du module Zotero de
    /// Word) ; les notices sont chargées par l'appelant (`cite::fill`).
    InsertCitation { paragraph: String, at: usize, items: Vec<crate::cite::CiteItem> },
    /// Réécrit la citation `citation` (`items` vide = la retirer).
    EditCitation { citation: String, items: Vec<crate::cite::CiteItem> },
    /// Bibliographie Zotero après le paragraphe `after` (hors suivi).
    InsertBibliography { after: String },
    /// Style de citation du document ; tout est remis à jour (hors suivi).
    SetCitationStyle { style: crate::cite::StyleRef },
    /// Remet à jour les citations et la bibliographie (hors suivi).
    RefreshCitations {},
    /// Plusieurs retouches d'un seul geste (sélection sur plusieurs
    /// paragraphes, collage de plusieurs lignes) : tout ou rien, un seul
    /// enregistrement, une seule annulation.
    Batch { ops: Vec<Op> },
}

/// La fin d'un passage : un paragraphe, et une position dans son texte.
#[derive(Clone, Debug, Deserialize)]
pub struct Until {
    pub to: String,
    pub end: usize,
}

fn one() -> usize {
    1
}

fn yes() -> bool {
    true
}

impl Op {
    /// Nom court pour le journal et les messages d'erreur.
    pub fn label(&self) -> &'static str {
        match self {
            Op::Accept { .. } => "accepter",
            Op::Reject { .. } => "refuser",
            Op::AcceptAll { .. } => "tout accepter",
            Op::RejectAll { .. } => "tout refuser",
            Op::Replace { .. } | Op::ReplaceRange { .. } | Op::DeleteRange { .. } | Op::Insert { .. } => "retouche",
            Op::Split { .. } | Op::Join { .. } | Op::InsertParagraph { .. } => "paragraphe",
            Op::Comment { .. } | Op::CommentRange { .. } | Op::Reply { .. } | Op::EditComment { .. } => "commentaire",
            Op::Resolve { .. } => "résolution",
            Op::DeleteComment { .. } => "suppression de commentaire",
            Op::FormatRange { .. } | Op::FormatText { .. } | Op::FormatParagraph { .. } | Op::Indent { .. } => "mise en forme",
            Op::StyleSet { .. } | Op::StyleAdopt { .. } => "style",
            Op::List { .. } | Op::ListFormat { .. } => "liste",
            Op::Link { .. } | Op::LinkText { .. } => "lien",
            Op::PageMargins { .. } => "marges",
            Op::PageSetup { margins: Some(_), landscape: None, .. } => "marges",
            Op::PageSetup { lines: Some(_), landscape: None, .. } => "numéros de ligne",
            Op::PageSetup { .. } => "mise en page",
            Op::PageBreak { .. } => "saut de page",
            Op::InsertNote { .. } => "note",
            Op::InsertRow { .. } | Op::DeleteRow { .. } | Op::DeleteTable { .. } | Op::InsertColumn { .. } | Op::DeleteColumn { .. } => "tableau",
            Op::InsertTable { .. } | Op::MergeCells { .. } | Op::SplitCell { .. } | Op::TableBorders { .. } => "tableau",
            Op::TableHeader { .. } | Op::ColumnWidths { .. } | Op::TableStyle { .. } => "tableau",
            Op::InsertImage { .. } | Op::InsertImages { .. } | Op::ReplaceImage { .. } | Op::DeleteImage { .. } => "image",
            Op::MoveFigure { .. } => "déplacement de figure",
            Op::MoveImage { .. } => "déplacement d'image",
            Op::MoveTable { .. } => "déplacement de tableau",
            Op::ResizeImage { .. } => "taille d'image",
            Op::WrapImage { .. } => "habillage d'image",
            Op::InsertCaption { .. } | Op::CaptionLabel { .. } | Op::CaptionSide { .. } => "légende",
            Op::CaptionStyle { .. } => "style des légendes",
            Op::InsertRef { .. } => "renvoi",
            Op::InsertToc { .. } | Op::UpdateToc { .. } | Op::DeleteToc { .. } | Op::TocPages { .. } => "table des matières",
            Op::SetImageAlt { .. } => "texte de remplacement",
            Op::ReplaceMath { .. } | Op::InsertMath { .. } => "équation",
            Op::MoveMath { .. } => "déplacement d'équation",
            Op::InsertRuns { .. } => "collage",
            Op::InsertCitation { .. } | Op::EditCitation { .. } => "citation",
            Op::InsertBibliography { .. } | Op::SetCitationStyle { .. } | Op::RefreshCitations {} => "bibliographie",
            Op::Batch { .. } => "retouches groupées",
        }
    }

    /// Complète-t-elle la retouche d'avant, au lieu d'en être une ? Un seul ⌘Z défait
    /// alors les deux.
    pub(crate) fn trails(&self) -> bool {
        matches!(self, Op::TocPages { .. })
    }

    /// Celle qui complète une retouche déjà écrite dans le fichier n'a plus lieu
    /// d'être, sauf si l'on a demandé ces pages : ⌘Z les défait alors à part.
    pub(crate) fn lapses(&self) -> bool {
        matches!(self, Op::TocPages { paragraph: None, .. })
    }

    /// Peut-il laisser une page sans rien ?
    fn takes_away(&self) -> bool {
        matches!(
            self,
            Op::Accept { .. } | Op::Reject { .. } | Op::AcceptAll { .. } | Op::RejectAll { .. } | Op::DeleteRange { .. } | Op::DeleteRow { .. } | Op::DeleteTable { .. } | Op::DeleteImage { .. }
                | Op::MoveFigure { .. } | Op::MoveTable { .. } | Op::MoveImage { .. } | Op::Batch { .. }
        )
    }

    /// Le commentaire ou le suivi que vise une retouche désignée par son
    /// identifiant (résoudre, répondre, réécrire ou supprimer un
    /// commentaire ; accepter ou refuser un suivi) : `(est un suivi, id)`.
    fn aimed_at(&self) -> Option<(bool, u32)> {
        match self {
            Op::Resolve { id, .. } | Op::EditComment { id, .. } | Op::DeleteComment { id } => Some((false, *id)),
            Op::Reply { parent, .. } => Some((false, *parent)),
            Op::Accept { id } | Op::Reject { id } => Some((true, *id)),
            _ => None,
        }
    }
}

/// Une retouche calculée sur une révision dépassée (l'agent, Word ou un
/// autre panneau a écrit entre-temps, séance refermée puis rouverte) garde
/// son sens si elle vise un commentaire ou un suivi par son identifiant et
/// que cette cible est toujours la même : `raw.expect` porte l'auteur et le
/// texte (et la date, s'il y en a une) tels que le panneau les a vus. On
/// l'applique alors sur la révision courante au lieu de la jeter (409) :
/// une résolution ou une réponse ne se perd plus parce que l'agent a écrit
/// une autre bulle pendant ce temps.
pub fn still_aimed(model: &DocModel, raw: &Value) -> bool {
    let Ok(op) = serde_json::from_value::<Op>(raw.clone()) else { return false };
    if let Op::Batch { .. } = op {
        // Plusieurs décisions d'un geste : chacune doit viser toujours la même cible.
        return raw.get("ops").and_then(Value::as_array).is_some_and(|ops| !ops.is_empty() && ops.iter().all(|o| still_aimed(model, o)));
    }
    let Some((change, id)) = op.aimed_at() else { return false };
    let Some(expect) = raw.get("expect") else { return false };
    let s = |k: &str| expect.get(k).and_then(Value::as_str);
    let (Some(author), Some(text)) = (s("author"), s("text")) else { return false };
    let date_ok = |d: &str| s("date").is_none_or(|e| e == d);
    if change {
        model.changes.iter().any(|c| c.id == id && c.author == author && c.text == text && date_ok(&c.date) && s("kind").is_none_or(|k| k == c.kind))
    } else {
        model.comments.iter().any(|c| c.id == id && c.author == author && c.text.trim() == text.trim() && date_ok(&c.date))
    }
}

/// Paragraphe où se trouve `find` : celui donné, sinon l'unique paragraphe
/// qui le contient (avec `occurrence`, la n-ième apparition dans le document).
fn locate(docx: &mut Docx, paragraph: Option<&str>, find: &str, occurrence: Option<usize>) -> Result<(String, Option<usize>)> {
    if let Some(p) = paragraph.filter(|p| !p.is_empty()) {
        return Ok((p.to_string(), occurrence));
    }
    if find.is_empty() {
        return err("passage vide : citer le texte à retoucher");
    }
    let model = docx.model()?;
    let mut hits: Vec<(String, usize)> = Vec::new();
    for p in model.all_paragraphs() {
        let n = p.text.matches(find).count();
        for k in 1..=n {
            hits.push((p.id.clone(), k));
        }
    }
    match (hits.len(), occurrence) {
        (0, _) => err(format!("« {find} » introuvable dans le document")),
        (1, None) => Ok((hits[0].0.clone(), Some(1))),
        (n, None) => {
            let ids: Vec<&str> = hits.iter().map(|(p, _)| p.as_str()).collect();
            err(format!("« {find} » apparaît {n} fois ({}) : préciser le paragraphe ou l'occurrence", ids.join(", ")))
        }
        (n, Some(k)) if k == 0 || k > n => err(format!("« {find} » n'apparaît que {n} fois")),
        (_, Some(k)) => Ok((hits[k - 1].0.clone(), Some(hits[k - 1].1))),
    }
}

/// `r` désigne-t-il ce paragraphe ? Par son identifiant (`p3`, `n1.p0`), son
/// `w14:paraId` nu ou la forme `id:<paraId>` du panneau.
fn designates(p: &crate::model::Para, r: &str) -> bool {
    let pid = r.strip_prefix("id:").unwrap_or(r);
    p.id == r || (!pid.is_empty() && p.para_id.as_deref().is_some_and(|v| v.eq_ignore_ascii_case(pid)))
}

/// Où est le passage `find` : son paragraphe, son début et sa fin.
pub fn place_of(docx: &mut Docx, paragraph: Option<&str>, find: &str, occurrence: Option<usize>) -> Result<(String, usize, usize)> {
    let (p, occ) = locate(docx, paragraph, find, occurrence)?;
    let model = docx.model()?;
    let Some(para) = model.all_paragraphs().find(|x| designates(x, &p)) else {
        return err(format!("paragraphe {p} introuvable"));
    };
    let (start, end) = edit::find_in(&para.text, find, occ, &p)?;
    Ok((para.id.clone(), start, end))
}

/// Position juste après `find` (agent : « appel de note après tel mot ») ;
/// la première fois, si le paragraphe donné le porte plusieurs fois.
pub fn place_after(docx: &mut Docx, paragraph: Option<&str>, find: &str, occurrence: Option<usize>) -> Result<(String, usize)> {
    let first = paragraph.filter(|p| !p.is_empty()).map(|_| 1);
    place_of(docx, paragraph, find, occurrence.or(first)).map(|(p, _, end)| (p, end))
}

/// Applique `op` ; `tracked` = suivi des modifications, signé `sig`. Les numéros
/// de figures, de tableaux et d'équations qu'elle décale suivent, et leurs
/// renvois avec eux.
pub fn apply(docx: &mut Docx, op: &Op, tracked: bool, sig: &Signature) -> Result<Value> {
    // Un extrait n'a qu'un bloc du document : son lot recompte à la fin.
    if docx.census.is_some() {
        return play(docx, op, tracked, sig);
    }
    let (listed, bare) = (toc::trace(docx), if op.takes_away() { sections::hollow(docx) } else { 0 });
    let entries = hidden::seen(docx);
    let mut result = counted(docx, op, tracked, sig)?;
    hidden::follow(docx, &entries)?;
    // Ce qu'une page couchée montrait est parti : elle aussi.
    if op.takes_away() && sections::hollow(docx) > bare {
        sections::tidy(docx)?.into_iter().for_each(|shift| tell(&mut result, shift));
    }
    sections::wake(docx)?;
    // Nos tables des matières aussi, sauf celle que ce geste vient d'écrire.
    let own = matches!(op, Op::InsertToc { .. } | Op::UpdateToc { .. } | Op::DeleteToc { .. } | Op::TocPages { .. });
    if !own && listed.is_some() && toc::trace(docx) != listed {
        for shift in toc::follow(docx, sig) {
            tell(&mut result, shift);
        }
    }
    Ok(result)
}

/// Le résultat d'un geste, après des lignes ajoutées ou retirées plus haut.
fn tell(told: &mut Value, shift: toc::Shift) {
    move_refs(told, shift);
    if let Some(told) = told.as_object_mut() {
        // Un déplacement dit déjà par oui ou non s'il a eu lieu.
        let all = told.entry("moved").or_insert_with(|| json!([]));
        all.as_array_mut().into_iter().for_each(|all| all.push(json!(shift)));
    }
}

/// Les paragraphes que cite un résultat, décalés par des lignes ajoutées ou retirées
/// plus haut.
fn move_refs(told: &mut Value, shift: toc::Shift) {
    match told {
        Value::Array(all) => all.iter_mut().for_each(|v| move_refs(v, shift)),
        Value::Object(all) => {
            for (key, v) in all.iter_mut() {
                let rank = v.as_str().filter(|_| ["paragraph", "caption", "to"].contains(&key.as_str())).and_then(|v| v.strip_prefix('p')?.parse::<usize>().ok());
                match rank {
                    Some(k) if k >= shift.from => *v = json!(format!("p{}", k as i64 + shift.by)),
                    Some(_) => {}
                    None => move_refs(v, shift),
                }
            }
        }
        _ => {}
    }
}

/// [`play`], et les numéros qui suivent.
fn counted(docx: &mut Docx, op: &Op, tracked: bool, sig: &Signature) -> Result<Value> {
    // Ceux qu'on avait tapés à la main aussi.
    if let Some(done) = typed::through(docx, op, tracked, sig, crate::batch::Following::End)? {
        return Ok(done);
    }
    let before = recount::trace(docx);
    let edits = docx.edits();
    let result = play(docx, op, tracked, sig)?;
    if docx.edits() != edits && recount::trace(docx) != before {
        recount::settle(docx)?;
    }
    Ok(result)
}

/// [`apply`], sans recompter : les étapes d'un lot visent le texte d'avant lui.
pub(crate) fn play(docx: &mut Docx, op: &Op, tracked: bool, sig: &Signature) -> Result<Value> {
    Ok(match op {
        Op::Accept { id } => json!({"decided": review::decide_group(docx, *id, Decision::Accept)?}),
        Op::Reject { id } => json!({"decided": review::decide_group(docx, *id, Decision::Reject)?}),
        Op::AcceptAll { author } => json!(review::decide_all(docx, Decision::Accept, author.as_deref())?),
        Op::RejectAll { author } => json!(review::decide_all(docx, Decision::Reject, author.as_deref())?),
        Op::Replace { paragraph, find, occurrence, with } => {
            let (p, occ) = locate(docx, paragraph.as_deref(), find, *occurrence)?;
            json!({"paragraph": p, "result": edit::replace(docx, &p, find, occ, with, tracked, sig)?})
        }
        Op::ReplaceRange { paragraph, start, end, with, props } => {
            json!(edit::type_over(docx, paragraph, *start, *end, with, props.as_ref(), tracked, sig)?)
        }
        Op::DeleteRange { paragraph, start, to, end, with, paragraphs } => {
            json!(delete_range(docx, paragraph, *start, to, *end, with, paragraphs, tracked, sig)?)
        }
        Op::Insert { paragraph, at, with, props } => json!(edit::type_over(docx, paragraph, *at, *at, with, props.as_ref(), tracked, sig)?),
        Op::Split { paragraph, at } => {
            structure::split(docx, paragraph, *at, tracked, sig)?;
            json!({})
        }
        Op::Join { paragraph } => {
            structure::join(docx, paragraph, tracked, sig)?;
            json!({})
        }
        Op::InsertParagraph { after, text } => {
            let model = docx.model()?;
            let Some(p) = model.all_paragraphs().find(|p| designates(p, after)) else {
                return err(format!("paragraphe {after} introuvable"));
            };
            let end = p.text.chars().count();
            let id = p.id.clone();
            structure::split(docx, &id, end, tracked, sig)?;
            let (prefix, local) = id.rsplit_once('.').map(|(a, b)| (format!("{a}."), b.to_string())).unwrap_or((String::new(), id.clone()));
            let i: usize = local.trim_start_matches('p').parse().unwrap_or(0);
            let new_id = format!("{prefix}p{}", i + 1);
            if !text.is_empty() {
                edit::insert(docx, &new_id, 0, text, tracked, sig)?;
            }
            json!({"paragraph": new_id})
        }
        Op::Comment { paragraph, find, occurrence, text } => {
            let (p, occ) = locate(docx, paragraph.as_deref(), find, *occurrence)?;
            json!(comments::add(docx, &p, find, occ, text, sig)?)
        }
        Op::CommentRange { paragraph, start, end, text } => json!(comments::add_range(docx, paragraph, *start, *end, text, sig)?),
        Op::Reply { parent, text } => json!(comments::reply(docx, *parent, text, sig)?),
        Op::EditComment { id, text } => {
            comments::edit(docx, *id, text, sig)?;
            json!({})
        }
        Op::Resolve { id, done } => {
            comments::resolve(docx, *id, done.unwrap_or(true))?;
            json!({})
        }
        Op::DeleteComment { id } => {
            comments::delete(docx, *id)?;
            json!({})
        }
        Op::FormatRange { paragraph, start, end, props } => {
            json!(format::format_range(docx, paragraph, *start, *end, props, tracked, sig)?)
        }
        Op::FormatText { paragraph, find, occurrence, props } => {
            let (p, occ) = locate(docx, paragraph.as_deref(), find, *occurrence)?;
            json!(format::format_text(docx, &p, find, occ, props, tracked, sig)?)
        }
        Op::FormatParagraph { paragraph, props } => {
            format::format_paragraph(docx, paragraph, props, tracked, sig)?;
            json!({})
        }
        Op::StyleSet { style, para, run } => json!({"changed": style_edit::set_style(docx, style, para, run)?}),
        Op::StyleAdopt { paragraph, at } => json!({"changed": style_edit::adopt(docx, paragraph, *at, sig)?}),
        Op::List { paragraphs, set } => json!({"changed": list_edit::set_list(docx, paragraphs, *set, tracked, sig)?}),
        Op::Link { paragraph, start, end, url, text } => json!(link::set(docx, paragraph, *start, *end, url, text.as_deref(), tracked, sig)?),
        Op::LinkText { paragraph, find, occurrence, url, text } => {
            let (p, start, end) = place_of(docx, paragraph.as_deref(), find, *occurrence)?;
            json!(link::set(docx, &p, start, end, url, text.as_deref(), tracked, sig)?)
        }
        Op::PageMargins { paragraph, margins } => json!({"changed": margins::set_margins(docx, paragraph.as_deref(), margins)?}),
        Op::PageSetup { from, to, landscape, margins, lines } => {
            let ask = sections::Setup { landscape: *landscape, margins: *margins, lines: *lines };
            json!(sections::setup(docx, from.as_deref(), to.as_deref(), &ask)?)
        }
        Op::PageBreak { paragraph, at } => json!(sections::page_break(docx, paragraph, *at, tracked, sig)?),
        Op::ListFormat { paragraphs, format, all } => json!({"changed": list_edit::set_format(docx, paragraphs, *format, *all, tracked, sig)?}),
        Op::Indent { paragraphs, by } => json!({"changed": list_edit::indent(docx, paragraphs, *by, tracked, sig)?}),
        Op::InsertRow { paragraph, above, count } => json!(crate::table::insert_row(docx, paragraph, *above, (*count).clamp(1, 100), tracked, sig)?),
        Op::DeleteRow { paragraph, to } => json!(crate::table::delete_row(docx, paragraph, to.as_deref(), tracked, sig)?),
        Op::DeleteTable { paragraph } => json!(crate::table::delete_table(docx, paragraph, tracked, sig)?),
        Op::InsertColumn { paragraph, left, count } => json!(crate::table::insert_column(docx, paragraph, *left, (*count).max(1))?),
        Op::DeleteColumn { paragraph, to } => json!(crate::table::delete_column(docx, paragraph, to.as_deref(), tracked, sig)?),
        Op::InsertTable { paragraph, at, rows, cols } => json!(table_edit::insert_table(docx, paragraph, *at, *rows, *cols, tracked, sig)?),
        Op::MergeCells { paragraph, to } => json!(table_edit::merge_cells(docx, paragraph, to)?),
        Op::SplitCell { paragraph, rows, cols } => json!(table_edit::split_cell(docx, paragraph, *rows, *cols)?),
        Op::TableBorders { paragraph, to, preset, sides, on, line } => json!(table_edit::table_borders(docx, paragraph, to.as_deref(), *preset, sides, *on, line)?),
        Op::TableHeader { paragraph, rows } => json!(table_edit::table_header(docx, paragraph, *rows)?),
        Op::ColumnWidths { paragraph, widths, shift } => json!(table_edit::column_widths(docx, paragraph, widths, *shift)?),
        Op::TableStyle { paragraph, style } => json!(table_edit::table_style(docx, paragraph, style)?),
        Op::InsertNote { paragraph, at, text, endnote } => json!(crate::objects::insert_note(docx, paragraph, *at, text, *endnote, tracked, sig)?),
        Op::InsertImage { paragraph, at, place, picture } => json!(picture::insert(docx, paragraph, *at, *place, picture, tracked, sig)?),
        Op::InsertImages { paragraph, at, place, images, over } => {
            let from = cleared(docx, paragraph, *at, over.as_ref(), tracked, sig)?;
            json!({"images": picture::insert_all(docx, &from.paragraph, from.at, *place, images, tracked, sig)?, "changes": from.changes})
        }
        Op::ReplaceImage { paragraph, index, picture } => json!(picture::replace(docx, paragraph, *index, picture, tracked, sig)?),
        Op::MoveImage { paragraph, index, to } => picture::shift(docx, paragraph, *index, to, tracked, sig)?,
        Op::DeleteImage { paragraph, index } => json!(crate::objects::delete_image(docx, paragraph, *index, tracked, sig)?),
        Op::MoveFigure { paragraph, to, after } => crate::figure::move_figure(docx, paragraph, to, *after, tracked, sig)?,
        Op::MoveTable { paragraph, to, after } => crate::table_move::move_table(docx, paragraph, to, *after, tracked, sig)?,
        Op::ResizeImage { paragraph, index, width } => crate::figure::resize(docx, paragraph, *index, *width)?,
        Op::WrapImage { paragraph, index, ask } => float::wrap(docx, paragraph, *index, ask, tracked, sig)?,
        Op::InsertCaption { paragraph, ask } => caption_edit::insert(docx, paragraph, ask, tracked, sig)?,
        Op::CaptionLabel { paragraph, label } => caption_edit::relabel(docx, paragraph, label, tracked, sig)?,
        Op::CaptionSide { paragraph, side } => caption_edit::turn(docx, paragraph, *side, tracked, sig)?,
        Op::CaptionStyle { rule } => caption_style::unify(docx, rule, sig)?,
        Op::InsertRef { paragraph, at, to, form, page, over } => crossref::insert(docx, paragraph, *at, over.as_ref(), to, *form, page.as_deref(), tracked, sig)?,
        Op::InsertToc { paragraph, at, of, levels } => toc::insert(docx, paragraph, *at, *of, *levels, sig)?,
        Op::UpdateToc { paragraph, levels } => toc::update(docx, paragraph, *levels, sig)?,
        Op::DeleteToc { paragraph } => toc::remove(docx, paragraph)?,
        Op::TocPages { paragraph, pages } => toc::turn_pages(docx, paragraph.as_deref(), pages)?,
        Op::SetImageAlt { paragraph, index, alt } => crate::figure::set_alt(docx, paragraph, *index, alt)?,
        Op::ReplaceMath { paragraph, index, latex, stand } => {
            let (seat, counted) = equation::replace(docx, paragraph, *index, latex, *stand, tracked, sig)?;
            counted.tell(json!(seat))
        }
        Op::InsertMath { paragraph, at, latex, display, numbered, over } => {
            let from = cleared(docx, paragraph, *at, over.as_ref(), tracked, sig)?;
            let (mut seat, counted) = if *numbered {
                equation::insert_numbered(docx, &from.paragraph, from.at, latex, tracked, sig)?
            } else {
                (equation::insert(docx, &from.paragraph, from.at, latex, *display, tracked, sig)?, Automated::default())
            };
            seat.changes.splice(0..0, from.changes);
            counted.tell(json!(seat))
        }
        Op::MoveMath { paragraph, index, to } => equation::shift(docx, paragraph, *index, to, tracked, sig)?,
        Op::InsertRuns { paragraph, at, paragraphs } => json!(crate::paste::insert_runs(docx, paragraph, *at, paragraphs, tracked, sig)?),
        Op::InsertCitation { paragraph, at, items } => json!(crate::cite::insert_citation(docx, paragraph, *at, items, tracked, sig)?),
        Op::EditCitation { citation, items } => json!(crate::cite::edit_citation(docx, citation, items, tracked, sig)?),
        Op::InsertBibliography { after } => json!({"entries": crate::cite::insert_bibliography(docx, after)?, "tracked": false}),
        Op::SetCitationStyle { style } => json!({"style": crate::cite::set_style(docx, style)?, "tracked": false}),
        Op::RefreshCitations {} => json!({"updated": crate::cite::refresh_all(docx)?, "tracked": false}),
        Op::Batch { ops } => json!({"results": crate::batch::run(docx, ops, tracked, sig)?}),
    })
}

/// Le texte de `at` jusqu'à `over` effacé, pour ce qu'on pose à sa place : où
/// le poser.
pub(crate) fn cleared(docx: &mut Docx, paragraph: &str, at: usize, over: Option<&Until>, tracked: bool, sig: &Signature) -> Result<Erased> {
    match over {
        Some(o) => delete_range(docx, paragraph, at, &o.to, o.end, "", &[], tracked, sig),
        None => Ok(Erased { paragraph: paragraph.into(), at, changes: Vec::new() }),
    }
}

/// Une ligne du texte pour l'agent : identifiant, style, contenu annoté.
/// Zone de texte ou forme dessinée, pour l'agent : `{zone de texte : ligne
/// 1 / ligne 2}`, `{trait}`, `{forme}`.
fn shape_note(sh: &crate::shapes::Shape) -> String {
    let text = sh.text().replace('\n', " / ");
    if text.is_empty() { format!("{{{}}}", sh.label()) } else { format!("{{{} : {text}}}", sh.label()) }
}

/// L'adresse se lit-elle déjà dans le texte du lien ? Les signets que Word
/// pose lui-même (`_Ref…`, `_Toc…`) ne disent rien à personne.
fn told(url: &str, shown: &[Segment]) -> bool {
    let bare = |s: &str| s.trim_start_matches("https://").trim_start_matches("http://").trim_start_matches("mailto:").trim_end_matches('/').to_lowercase();
    url.starts_with("#_") || shown.iter().map(|s| s.text.as_str()).collect::<String>().to_lowercase().contains(&bare(url))
}

/// `held` : le paragraphe de chaque signet cité, son nom en minuscules.
fn para_line(p: &crate::model::Para, held: &HashMap<String, &str>) -> String {
    let mut line = String::new();
    let mut open: Vec<u32> = Vec::new();
    // Équations et figures comptées comme `replace_math` et
    // `replace_image` : celles qui ne sont pas barrées.
    let mut equations = 0;
    let mut figures = 0;
    // Zones de texte et formes sans morceau à elles : devant le segment où
    // elles sont ancrées.
    let drawn = |line: &mut String, at: Option<usize>| {
        for (k, sh) in p.shapes.iter().enumerate() {
            let own = p.segments.iter().any(|s| s.shape == Some(k));
            let here = match at {
                Some(i) => sh.seg == Some(i),
                None => sh.seg.is_none_or(|i| i >= p.segments.len()),
            };
            if !own && here {
                line.push_str(&shape_note(sh));
            }
        }
    };
    for (si, s) in p.segments.iter().enumerate() {
        drawn(&mut line, Some(si));
        for c in open.clone() {
            if !s.comments.contains(&c) {
                let _ = write!(line, "⟦/c{c}⟧");
                open.retain(|x| *x != c);
            }
        }
        for c in &s.comments {
            if !open.contains(c) {
                let _ = write!(line, "⟦c{c}⟧");
                open.push(*c);
            }
        }
        let body = match s.kind {
            "tab" => "\t".to_string(),
            "break" => "↵".to_string(),
            "field" => match s.label.as_deref() {
                Some(_) if s.cite.is_some() => {
                    // Une citation = un seul bloc, même sur plusieurs morceaux.
                    let first = si == 0 || p.segments[si - 1].cite != s.cite;
                    let last = p.segments.get(si + 1).is_none_or(|n| n.cite != s.cite);
                    let head = if first { format!("{{citation {} : ", s.cite.as_deref().unwrap_or("")) } else { String::new() };
                    format!("{head}{}{}", s.text, if last { "}" } else { "" })
                }
                Some("zotero-bibliographie") => format!("{{bibliographie Zotero : {}}}", s.text),
                Some(l) if l.starts_with("zotero") => format!("{{citation : {}}}", s.text),
                // Un renvoi, et la légende qu'il cite.
                _ if s.refers.is_some() => {
                    let to = s.refers.as_ref().and_then(|name| held.get(&name.to_lowercase())).copied().unwrap_or("perdu");
                    let kind = if s.label.as_deref() == Some("pageref") { "page" } else { "renvoi" };
                    format!("{{{kind} {to} : {}}}", s.text)
                }
                Some("seq") => format!("{{numéro {}}}", s.text),
                Some(l) => format!("{{champ {l} : {}}}", s.text),
                None => format!("{{champ : {}}}", s.text),
            },
            // Équation de Word : son LaTeX, et son rang dans le paragraphe
            // pour la corriger (action equation).
            "object" if s.latex.is_some() => {
                let latex = s.latex.as_deref().unwrap_or("");
                if matches!(s.rev, Some("del" | "moveFrom")) {
                    format!("{{équation : {latex}}}")
                } else {
                    equations += 1;
                    let number = s.tag.as_ref().map(|t| format!(", numéro {t}")).unwrap_or_default();
                    format!("{{équation {equations}{number} : {latex}}}")
                }
            }
            "object" => match (s.label.as_deref(), s.number) {
                (Some("note"), Some(k)) => format!("{{note {k} : n{}}}", s.text),
                (Some("note de fin"), Some(k)) => format!("{{note de fin {k} : e{}}}", s.text),
                // Figure : son texte de remplacement ; `images` la montre telle que la page.
                // Numérotée dans le paragraphe pour la remplacer ou l'effacer
                // (actions replace_figure, delete_figure).
                (Some("image"), _) if s.media.is_some() => {
                    let what = if s.chart { "graphique Excel" } else { "image" };
                    let alt = s.alt.as_deref().unwrap_or("sans texte de remplacement");
                    if matches!(s.rev, Some("del" | "moveFrom")) {
                        format!("{{{what} : {alt}}}")
                    } else {
                        figures += 1;
                        format!("{{{what} {figures} : {alt}}}")
                    }
                }
                // Zone de texte ou forme dessinée : son texte, pas un caractère de remplacement.
                _ if s.shape.and_then(|k| p.shapes.get(k)).is_some() => shape_note(&p.shapes[s.shape.unwrap()]),
                (l, _) => format!("{{{} : {}}}", l.unwrap_or("objet"), s.text),
            },
            _ => s.text.clone(),
        };
        match (s.rev, s.change) {
            (Some("ins" | "moveTo"), Some(id)) => { let _ = write!(line, "[+{body}+]#{id}"); }
            (Some(_), Some(id)) => { let _ = write!(line, "[-{body}-]#{id}"); }
            _ => line.push_str(&body),
        }
        if let Some(url) = s.link.as_deref().filter(|_| p.segments.get(si + 1).is_none_or(|n| n.link != s.link)) {
            let first = p.segments[..si].iter().rposition(|x| x.link != s.link).map_or(0, |k| k + 1);
            if !told(url, &p.segments[first..=si]) {
                let _ = write!(line, "{{lien : {url}}}");
            }
        }
    }
    for c in open {
        let _ = write!(line, "⟦/c{c}⟧");
    }
    drawn(&mut line, None);
    let mut head = p.id.clone();
    if let Some(h) = p.heading {
        let _ = write!(head, " [titre {h}]");
    } else if let Some(st) = &p.style
        && st != "Normal" {
            let _ = write!(head, " [{st}]");
        }
    // Le numéro que Word affiche : il n'est écrit nulle part dans le texte.
    if let Some(n) = p.num.as_ref().filter(|n| !n.label.is_empty()) {
        let _ = if n.bullet { write!(head, " [puce") } else { write!(head, " [numéro {}", n.label) };
        if n.level > 0 && p.heading.is_none() {
            let _ = write!(head, ", niveau {}", n.level + 1);
        }
        head.push(']');
    }
    if let Some([t, r, c]) = p.cell {
        let _ = write!(head, " [tableau {t} ligne {r} cellule {c}]");
    }
    if let Some(id) = p.mark_change {
        let _ = write!(head, " [marque de paragraphe #{id}]");
    }
    format!("{head} : {line}\n")
}

/// Le document en texte pour l'agent : un paragraphe par ligne, préfixé de
/// son identifiant, suivis et commentaires marqués en ligne, puis la liste
/// des suivis et des fils de commentaires. `from..to` borne les paragraphes ;
/// au-delà de `max_chars`, la suite est annoncée plutôt que coupée en silence.
pub fn outline(model: &DocModel, from: usize, to: Option<usize>, max_chars: usize) -> String {
    let mut out = String::new();
    let n = model.paragraphs.len();
    let to = to.unwrap_or(n).min(n);
    let by_author: Vec<String> = model.authors.iter().map(|a| format!("{} ({} suivis, {} commentaires)", a.name, a.changes, a.comments)).collect();
    let _ = writeln!(out, "Document : {n} paragraphes, {} suivis, {} commentaires. Auteurs : {}.", model.changes.len(), model.comments.len(), if by_author.is_empty() { "aucun".into() } else { by_author.join(", ") });
    // Figures (corps, notes, en-têtes) : l'agent les regarde au lieu de
    // conclure, d'après un texte de remplacement, qu'il ne peut pas les voir.
    let figures: Vec<&Segment> = model.all_paragraphs().flat_map(|p| p.segments.iter().filter(|s| s.media.is_some())).collect();
    if !figures.is_empty() {
        let charts = figures.iter().filter(|s| s.chart).count();
        let dont = if charts > 0 { format!(", dont {charts} graphique{} Excel", if charts > 1 { "s" } else { "" }) } else { String::new() };
        let _ = writeln!(
            out,
            "Figures : {}{dont}. Tu peux les voir telles que sur la page avec l'action images : regarde-les avant d'en parler, ne dis jamais que tu ne peux pas voir une figure ou un graphique.",
            figures.len()
        );
    }
    // Zones de texte : l'auteur y écrit souvent sa réponse par-dessus une
    // figure ; sans elles, on croit la figure recopiée telle quelle.
    let boxes = model.all_paragraphs().flat_map(|p| p.shapes.iter()).filter(|s| !s.text().is_empty()).count();
    if boxes > 0 {
        let _ = writeln!(
            out,
            "Zones de texte : {boxes}. L'auteur les a posées sur la page, souvent par-dessus une figure pour y écrire ses propres valeurs : leur texte ({{zone de texte : …}}) fait partie du document au même titre que le reste, et l'action images montre chaque figure avec les zones posées dessus."
        );
    }
    if model.all_paragraphs().any(|p| p.num.is_some()) {
        let _ = writeln!(
            out,
            "Listes : [puce] et [numéro 2.1] devant un paragraphe sont écrits par Word, qui les recompte lui-même ; ne jamais les taper dans le texte. Les mettre, les retirer ou changer de niveau : action format, avec paragraph et list."
        );
    }
    if model.all_paragraphs().any(|p| p.segments.iter().any(|s| s.link.is_some())) {
        let _ = writeln!(out, "Liens : {{lien : adresse}} suit un texte qui mène à cette adresse ; elle n'est pas dans le texte. En poser, en changer, en retirer : action link.");
    }
    if model.paragraphs.iter().any(|p| p.legend.is_some()) {
        let _ = writeln!(
            out,
            "Légendes : {{numéro 2}} (figure, tableau) et {{renvoi p14 : Figure 2}} (renvoi à la légende p14) sont tenus par le document et suivent tout seuls : ne jamais taper un numéro à la main. Citer une légende ou une équation numérotée : écrire {{renvoi p14 : Figure 2}}, {{renvoi p14 : Fig. 2}} ou {{renvoi p14 : 2}} dans le texte de edit ou insert_paragraph. Légender une figure ou un tableau : action caption."
        );
    }
    let held: HashMap<String, &str> = model.all_paragraphs().flat_map(|p| p.anchors.iter().map(|a| (a.to_lowercase(), p.id.as_str()))).collect();
    let _ = writeln!(out, "Notation : [+ajout+]#id, [-suppression-]#id, ⟦c#id⟧…⟦/c#id⟧ = passage commenté, {{citation <id> : …}} = citation Zotero vivante (la changer avec l'action cite et son id, jamais à la main), {{équation N : LaTeX}} = équation Word (objet OMML), la N-ième du paragraphe, écrite en LaTeX (la corriger avec l'action equation : paragraph, equation=N, latex) ; {{objet : …}} non retouchable ; {{image N : …}} et {{graphique Excel N : …}} = N-ième figure du paragraphe, à voir avec l'action images, à remplacer (replace_figure : paragraph, image=N, figure) ou effacer (delete_figure) ; {{zone de texte : …}} = texte d'un cadre posé sur la page (lignes séparées par /), non retouchable ici.\n");
    let mut shown = 0;
    let mut cut_at = None;
    for p in model.paragraphs.iter().take(to).skip(from) {
        let entry = para_line(p, &held);
        if shown + entry.len() > max_chars && shown > 0 {
            cut_at = Some(p.id.clone());
            break;
        }
        shown += entry.len();
        out.push_str(&entry);
    }
    // Notes, en-têtes et pieds : avec la fin du corps.
    if cut_at.is_none() && to == n {
        if !model.notes.is_empty() {
            out.push_str("\nNotes (appel {note N : nK} dans le corps ; paragraphes nK.p0…) :\n");
            for note in &model.notes {
                let num = note.number.map(|k| k.to_string()).unwrap_or_else(|| "sans appel".into());
                let kind = if note.kind == "endnote" { "note de fin" } else { "note" };
                let _ = writeln!(out, "[{kind} {num}]");
                for p in &note.paragraphs {
                    out.push_str(&para_line(p, &held));
                }
            }
        }
        if !model.headers.is_empty() {
            out.push_str("\nEn-têtes et pieds de page :\n");
            for h in &model.headers {
                let kind = if h.kind == "header" { "en-tête" } else { "pied de page" };
                let which = match h.which.as_str() { "first" => " (première page)", "even" => " (pages paires)", _ => "" };
                let _ = writeln!(out, "[{kind}{which}]");
                for p in &h.paragraphs {
                    out.push_str(&para_line(p, &held));
                }
            }
        }
    }
    if let Some(id) = cut_at {
        let _ = writeln!(out, "… suite à partir de {id} : relire avec from={}.", id.trim_start_matches('p'));
    }
    if !model.changes.is_empty() {
        out.push_str("\nSuivis :\n");
        for c in &model.changes {
            // Des rangées de tableau ajoutées ou barrées d'un geste, un tableau
            // déplacé, une image et sa ligne : une ligne pour tous ses suivis.
            let lead = c.group.filter(|g| model.changes.iter().any(|x| x.id == *g && x.leads_gesture()));
            if lead.is_some_and(|g| g != c.id) {
                continue;
            }
            let with: Vec<String> = model.changes.iter().filter(|x| lead.is_some() && x.group == lead && x.id != c.id).map(|x| format!("#{}", x.id)).collect();
            let with = if with.is_empty() { String::new() } else { format!(", d'un seul geste avec {}", with.join(" ")) };
            let _ = writeln!(out, "#{} {} {} {}{} « {} »{with}", c.id, c.kind, c.author, c.date.get(..10).unwrap_or(""), c.paragraph.as_deref().map(|p| format!(" ({p})")).unwrap_or_default(), c.text);
        }
    }
    if !model.comments.is_empty() {
        out.push_str("\nCommentaires :\n");
        for c in model.comments.iter().filter(|c| c.parent.is_none()) {
            let state = if c.done { " [résolu]" } else { "" };
            let _ = writeln!(out, "c{} {} {}{}{} sur « {} » : {}", c.id, c.author, c.date.get(..10).unwrap_or(""), c.paragraph.as_deref().map(|p| format!(" ({p})")).unwrap_or_default(), state, c.quote, c.text);
            for r in model.comments.iter().filter(|r| r.parent == Some(c.id)) {
                let _ = writeln!(out, "  ↳ c{} {} : {}", r.id, r.author, r.text);
            }
        }
    }
    if !model.other_parts.is_empty() {
        let parts: Vec<String> = model.other_parts.iter().map(|o| format!("{} ({})", o.part, o.changes)).collect();
        let _ = writeln!(out, "\nSuivis dans des parties non lues, à traiter dans Word : {}.", parts.join(", "));
    }
    out
}
