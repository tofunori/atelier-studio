//! Vue du document pour l'interface et pour l'agent.

use crate::math::{View, is_m};
use crate::objects::px;
use crate::caption::{self, Legend};
use crate::caption_style::{self, Captions};
use crate::field::Code;
use crate::story::{ENDNOTES, FOOTNOTES, Scope};
use crate::erase::row_rev;
use crate::float::Float;
use crate::format::StyleInfo;
use crate::layout::{Compat, Look, Page, Partial, Ptab, Styles};
use crate::link::Links;
use crate::lists::{Num, Numbers};
use crate::sections::{self, Section};
use crate::shapes::{self, Shape};
use crate::structure::is_idle;
use crate::table_edit::{self, NewTable, TableLook};
use crate::table_move::MOVED;
use crate::table_style::TableStyles;
use crate::tables::{self, Table};
use crate::toc::{self, Toc};
use crate::walk::{self, Fmt, Kind};
use crate::xml::{self, R, W, W14, W15, id_of, is_w, w_attr, w_child};
use crate::{COMMENTS, COMMENTS_EXT, Docx, Result, crossref, figure, gesture, views};
use serde::Serialize;
use std::cell::Cell;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Serialize, Debug, Clone, PartialEq, Default)]
pub struct DocModel {
    pub revision: String,
    /// Format de la page et numéros de ligne de la dernière section.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<Page>,
    /// Les sections du corps, s'il y en a plusieurs ou si leurs pages ne se
    /// numérotent pas simplement 1, 2, 3.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sections: Vec<Section>,
    pub compat: Compat,
    pub paragraphs: Vec<Para>,
    /// Tableaux du corps, au rang que cite [`Para::cell`].
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tables: Vec<Table>,
    /// Styles de tableau à proposer.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub table_styles: Vec<TableLook>,
    pub new_table: NewTable,
    /// Tables des matières et listes de figures du corps.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tocs: Vec<Toc>,
    /// Comment se nomment les légendes de ce document.
    pub words: caption::Words,
    /// L'allure et la forme de ses légendes, s'il en a.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub captions: Option<Captions>,
    /// Notes de bas de page et de fin, dans l'ordre de leurs appels.
    pub notes: Vec<Note>,
    /// En-têtes et pieds de page.
    pub headers: Vec<HeaderFooter>,
    pub changes: Vec<Change>,
    pub comments: Vec<Comment>,
    pub authors: Vec<Author>,
    /// Parties à suivis que le panneau ne montre pas : à traiter dans Word.
    pub other_parts: Vec<OtherPart>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Note {
    /// `n3` (note de bas de page `w:id="3"`) ou `e3` (note de fin) : ses
    /// paragraphes sont `n3.p0`, `n3.p1`…
    pub id: String,
    /// footnote, endnote
    pub kind: &'static str,
    /// Numéro affiché (ordre des appels), absent pour une note sans appel.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<usize>,
    pub paragraphs: Vec<Para>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tables: Vec<Table>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct HeaderFooter {
    /// `header1`, `footer2`… : ses paragraphes sont `header1.p0`…
    pub id: String,
    /// header, footer
    pub kind: &'static str,
    /// default, first (première page), even (pages paires)
    pub which: String,
    pub paragraphs: Vec<Para>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tables: Vec<Table>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Para {
    /// `p<indice>` dans l'ordre de lecture.
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub para_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    /// 0 = titre du document, 1-9 = niveau de titre.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub heading: Option<u8>,
    /// Numéro ou puce, quand le paragraphe (ou son style) est dans une liste.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub num: Option<Num>,
    /// left, center, right, both (justifié)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    /// [tableau, ligne, cellule]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cell: Option<[u32; 3]>,
    /// Absent de la Lecture : barré en entier, ou sa ligne de tableau l'est.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub no_read: bool,
    /// Absent de l'Original : ajouté en entier, ou sa ligne de tableau l'est.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub no_original: bool,
    /// Suivi sur la marque de paragraphe (paragraphe inséré ou fusionné).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mark_change: Option<u32>,
    /// Texte courant : suivis d'insertion compris, suppressions exclues.
    pub text: String,
    pub segments: Vec<Segment>,
    /// Mise en forme de la marque de paragraphe, quand elle n'est pas celle
    /// de la fin du texte : c'est elle que prend la frappe dans un paragraphe
    /// vide, et elle qui fait la hauteur de sa ligne.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mark: Option<Segment>,
    /// Apparence résolue (styles, valeurs par défaut, propriétés directes).
    pub look: Look,
    /// Zones de texte et formes dessinées ancrées à ce paragraphe (lecture
    /// seule : elles se modifient dans Word).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub shapes: Vec<Shape>,
    /// Figure seule dans son paragraphe : elle se déplace d'un bloc, avec
    /// sa légende (corps du document seulement).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub figure: Option<figure::FigureBlock>,
    /// Le cadre qui le tient à côté du texte, seul ou avec ses voisins qui ont
    /// le même : une figure et sa légende.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame: Option<Float>,
    /// La légende qu'il porte (corps du document seulement).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub legend: Option<Legend>,
    /// Les signets qui commencent ici et que le document cite, par un renvoi
    /// ou par un lien.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub anchors: Vec<String>,
    /// La table des matières dont il est, au rang de [`DocModel::tocs`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub toc: Option<usize>,
}

#[derive(Serialize, Debug, Clone, Default, PartialEq)]
pub struct Segment {
    pub text: String,
    /// text, tab, break, field, object
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change: Option<u32>,
    /// ins, del, moveTo, moveFrom
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rev: Option<&'static str>,
    /// Barré, mais ajouté d'abord : l'Original ne le montre pas non plus.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub no_original: bool,
    /// Le suivi de cet ajout.
    #[serde(skip)]
    pub added: Option<u32>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub editable: bool,
    /// Gras et italique : absent, comme le paragraphe (`Para::look`) ; faux,
    /// ils sont retirés là où le paragraphe les donne.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub b: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub i: Option<bool>,
    /// Souligné, y compris par un style.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub u: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub strike: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub sup: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub sub: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    /// Taille en points.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<f32>,
    /// Surlignage de Word (`yellow`, `green`…).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub highlight: Option<String>,
    /// Couleur du texte, `RRGGBB` ; `auto` : l'encre ordinaire dans un
    /// paragraphe en couleur. Absent : celle du paragraphe.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Crénage, ligatures et espacement des caractères, là où ils ne sont pas
    /// ceux du paragraphe (`Look`) ; un crénage de 0 est retiré.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kern: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub liga: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spacing: Option<f32>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub comments: Vec<u32>,
    /// Appel de note : numéro affiché.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<usize>,
    /// Objet ou champ supprimable d'un bloc (figure, note, citation, équation).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub whole: bool,
    /// Citation Zotero : son `citationID` (à passer à `edit_citation`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cite: Option<String>,
    /// Numéro que Word tient (« Figure 2 ») : l'étiquette de sa suite.
    #[serde(skip)]
    pub series: Option<String>,
    /// Renvoi : le signet qu'il cite ([`Para::anchors`]).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refers: Option<String>,
    /// Il montre la page de ce qu'il cite, et la page de l'éditeur le tient à jour
    /// (`toc_pages`).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub turns: bool,
    /// Lien : son adresse, ou `#signet` dans le document.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    /// Tabulation de position : où elle va.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ptab: Option<Ptab>,
    /// Image : relation (`/docx/media?rel=`), taille affichée en pixels.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
    /// Image recadrée dans Word : fractions [gauche, haut, droite, bas] retirées.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crop: Option<[f64; 4]>,
    /// Figure qui est un graphique d'Excel (rendu par `crate::chart`).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub chart: bool,
    /// Image hors du fil du texte : sa place, et ce que font les mots autour.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub float: Option<Float>,
    /// Équation en LaTeX (affichée avec KaTeX, corrigée comme un .tex).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latex: Option<String>,
    /// Équation en display (seule sur sa ligne, centrée).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub display: bool,
    /// Le numéro qu'elle porte contre la marge, « (1) » : la fin de `text`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    /// Objet qui est un dessin : son rang dans `Para::shapes`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shape: Option<usize>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Change {
    pub id: u32,
    /// ins, del, moveTo, moveFrom, paragraph-ins, paragraph-del, row-ins,
    /// row-del, format, cell
    pub kind: String,
    pub author: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub date: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paragraph: Option<String>,
    pub text: String,
    /// Plusieurs suivis d'un seul geste, décidés ensemble : tous portent
    /// l'identifiant de l'un d'eux. Une figure déplacée (ancienne place
    /// barrée, nouvelle ajoutée) : le premier de la nouvelle place. Des
    /// rangées de tableau ajoutées ou barrées, avec leur contenu : celui de
    /// la première rangée, dont `text` dit combien il y en a. Une image
    /// ajoutée seule sur sa ligne : le sien, et `text` est « image ».
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<u32>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Comment {
    pub id: u32,
    pub author: String,
    pub initials: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub date: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<u32>,
    pub done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paragraph: Option<String>,
    /// Passage commenté (texte courant).
    pub quote: String,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Author {
    pub name: String,
    pub changes: usize,
    pub comments: usize,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct OtherPart {
    pub part: String,
    pub changes: usize,
}

impl DocModel {
    /// Tous les paragraphes : corps, puis notes, puis en-têtes et pieds.
    pub fn all_paragraphs(&self) -> impl Iterator<Item = &Para> {
        self.paragraphs.iter().chain(self.notes.iter().flat_map(|n| &n.paragraphs)).chain(self.headers.iter().flat_map(|h| &h.paragraphs))
    }
}

pub(crate) fn change_kind(node: roxmltree::Node) -> Option<String> {
    if node.tag_name().namespace() != Some(W) {
        return None;
    }
    let name = node.tag_name().name();
    let parent = node.parent()?;
    let parent_name = if parent.tag_name().namespace() == Some(W) { parent.tag_name().name() } else { "" };
    match name {
        "ins" | "del" | "moveFrom" | "moveTo" => Some(match parent_name {
            "rPr" if parent.parent().is_some_and(|g| is_w(g, "pPr")) => {
                if name == "ins" || name == "moveTo" { "paragraph-ins".into() } else { "paragraph-del".into() }
            }
            "rPr" => return None, // propriété de run hors marque : rare, ignorée
            "trPr" => if name == "ins" { "row-ins".into() } else { "row-del".into() },
            _ => name.to_string(),
        }),
        "rPrChange" | "pPrChange" | "sectPrChange" | "tblPrChange" | "trPrChange" | "tcPrChange" | "tblGridChange" | "tblPrExChange" | "numberingChange" => {
            Some("format".into())
        }
        "cellIns" | "cellDel" | "cellMerge" => Some("cell".into()),
        _ => None,
    }
}

pub(crate) fn heading_levels(styles_xml: Option<&str>) -> HashMap<String, u8> {
    let mut out = HashMap::new();
    let Some(text) = styles_xml else { return out };
    let Ok(doc) = xml::parse(text) else { return out };
    for st in doc.root_element().children().filter(|n| is_w(*n, "style")) {
        let Some(id) = w_attr(st, "styleId") else { continue };
        let name = w_child(st, "name").and_then(|n| w_attr(n, "val")).unwrap_or("").to_lowercase();
        let lvl = if name == "title" {
            Some(0)
        } else if let Some(n) = name.strip_prefix("heading ") {
            n.trim().parse::<u8>().ok()
        } else {
            w_child(st, "pPr").and_then(|p| w_child(p, "outlineLvl")).and_then(|o| w_attr(o, "val")).and_then(|v| v.parse::<u8>().ok()).filter(|v| *v < 9).map(|v| v + 1)
        };
        if let Some(l) = lvl {
            out.insert(id.to_string(), l);
        }
    }
    out
}

/// Un segment sans texte dans cette mise en forme, style de caractère
/// compris, dans un paragraphe qui a l'apparence `look`.
pub(crate) fn plain_seg(fmt: Fmt, look: &Look, styles: &Styles) -> Segment {
    let Fmt { b, i, u, strike, sup, sub, font, size, highlight, color, kern, liga, spacing, style } = fmt;
    let own = style.as_deref().map(|id| styles.character(id)).unwrap_or_default();
    let given = styles.given(look, &own);
    // Dit par le passage lui-même, ou retiré à ce que donne le paragraphe.
    let says = |direct: Option<bool>, own: Option<bool>, given: Option<bool>, para: Option<bool>| {
        let on = direct.unwrap_or(given == Some(true));
        (if on { direct.or(own).is_some() } else { para == Some(true) }).then_some(on)
    };
    Segment {
        kind: "text",
        b: says(b, own.b, given.b, look.b),
        i: says(i, own.i, given.i, look.i),
        u: u.or(given.u) == Some(true),
        strike,
        sup,
        sub,
        font: font.or(own.font),
        size: size.map(|s| s as f32 / 2.0).or(own.size),
        highlight,
        color: color.or(own.color).filter(|c| c != "auto" || look.color.is_some()),
        kern: kern.map(|k| k as f32 / 2.0).or(own.kern).filter(|k| *k != look.kern.unwrap_or(0.0)),
        liga: liga.or(own.liga).filter(|on| *on != look.liga),
        spacing: spacing.map(|s| s as f32 / 20.0).or(own.spacing).filter(|s| *s != look.spacing.unwrap_or(0.0)),
        ..Segment::default()
    }
}

/// La marque de paragraphe, si sa mise en forme n'est pas celle du dernier
/// texte (sans suppressions).
fn mark_of(ppr: Option<roxmltree::Node>, segments: &[Segment], look: &Look, styles: &Styles) -> Option<Segment> {
    let mark = plain_seg(walk::fmt_of(ppr.and_then(|n| w_child(n, "rPr"))), look, styles);
    let end = segments.iter().rfind(|s| s.kind == "text" && !matches!(s.rev, Some("del" | "moveFrom")));
    let same = match end {
        Some(s) => {
            (s.b, s.i, s.u, s.strike, s.sup, s.sub) == (mark.b, mark.i, mark.u, mark.strike, mark.sup, mark.sub)
                && s.font == mark.font && s.size == mark.size && s.highlight == mark.highlight && s.color == mark.color
        }
        None => mark == Segment { kind: "text", u: look.u, ..Segment::default() },
    };
    (!same).then_some(mark)
}

fn seg_of(p: &walk::Piece, look: &Look, styles: &Styles, links: &Links) -> Segment {
    let (kind, label) = match &p.kind {
        Kind::Text => ("text", None),
        Kind::Tab => ("tab", None),
        Kind::Break => ("break", p.page_break.then(|| "page".to_string())),
        Kind::Field(k) => ("field", Some(k.clone())),
        Kind::Object(k) => ("object", Some(k.clone())),
    };
    let mut fmt = p.fmt.clone();
    // Une table des matières et un renvoi se lisent comme le texte autour :
    // Word y tait l'allure du style des liens.
    if matches!(&p.kind, Kind::Field(k) if k != "hyperlink") && fmt.style.as_deref().is_some_and(|id| styles.is_link(id)) {
        fmt.style = None;
    }
    let code = p.code.as_deref().map(Code::read);
    let named = |names: &[&str]| code.as_ref().filter(|c| names.contains(&c.name())).and_then(|c| c.arg(0)).map(str::to_string);
    Segment {
        text: p.text.clone(),
        kind,
        label,
        change: p.rev.map(|r| r.1),
        rev: p.rev.map(|r| r.0.name()),
        no_original: p.added.is_some(),
        added: p.added,
        editable: p.run.is_some(),
        comments: p.comments.clone(),
        whole: p.unit.is_some(),
        cite: p.cite.clone(),
        series: named(&["SEQ"]),
        refers: named(&["REF", "PAGEREF"]),
        turns: code.as_ref().is_some_and(crate::crossref::turns),
        link: p.link.as_ref().and_then(|l| crate::link::address_of(l, links)),
        ptab: p.ptab.clone().filter(|_| p.kind == Kind::Tab),
        media: p.media.as_ref().map(|m| m.rel.clone()),
        width: p.media.as_ref().filter(|m| m.cx > 0).map(|m| px(m.cx)),
        height: p.media.as_ref().filter(|m| m.cy > 0).map(|m| px(m.cy)),
        alt: p.media.as_ref().map(|m| m.descr.clone()).filter(|d| !d.is_empty()),
        crop: p.media.as_ref().and_then(|m| m.crop),
        chart: p.media.as_ref().is_some_and(|m| m.chart),
        latex: p.math.as_ref().map(|f| f.latex.clone()),
        display: p.math.as_ref().is_some_and(|f| f.display),
        tag: p.math.as_ref().and_then(|f| f.number.as_ref()).map(|n| n.text.clone()),
        ..plain_seg(fmt, look, styles)
    }
}

/// Ce que le modèle tire des styles, du thème et des listes du document.
pub(crate) struct Sheet {
    pub(crate) styles: Styles,
    palette: shapes::Palette,
    /// Niveau de titre de chaque style.
    levels: HashMap<String, u8>,
    /// Styles de légende (identifiants).
    pub(crate) captions: HashSet<String>,
    /// Word donne le français au texte ordinaire.
    french: bool,
    /// Styles de paragraphe à proposer, et celui qui suit chaque style.
    offered: Vec<StyleInfo>,
    next: HashMap<String, String>,
    pub(crate) tables: TableStyles,
}

impl Change {
    /// Parle-t-il pour tout un geste : des rangées de tableau ajoutées ou
    /// barrées ensemble, un tableau déplacé, une image ajoutée avec sa ligne,
    /// une équation ? Tous ses suivis n'en font alors qu'un pour qui les lit.
    pub(crate) fn leads_gesture(&self) -> bool {
        self.kind.starts_with("row-") || gesture::speaks(self)
    }
}

impl Sheet {
    pub(crate) fn read(styles: Option<&str>, theme: Option<&str>, numbering: Option<&str>) -> Sheet {
        let (mut offered, next) = crate::format::offered(styles);
        let resolved = Styles::parse(styles, theme, numbering);
        for s in &mut offered {
            s.look = resolved.received(Some(&s.id), Default::default(), None);
            s.u = s.look.u;
            s.num = resolved.numbering_of_style(&s.id).and_then(|(num, level)| resolved.lists.first_label(num, level as usize));
        }
        Sheet {
            styles: resolved,
            palette: shapes::Palette::read(theme),
            levels: heading_levels(styles),
            captions: figure::caption_styles(styles),
            french: caption::told_french(styles),
            offered,
            next,
            tables: TableStyles::read(styles, &crate::layout::Theme::read(theme)),
        }
    }

    pub(crate) fn styles(&self) -> &Styles {
        &self.styles
    }

    /// La couleur `RRGGBB` d'un nom du thème (`tx2`).
    pub(crate) fn theme_color(&self, name: &str) -> String {
        self.palette.colors.scheme_color(name)
    }

    /// Le niveau de titre du paragraphe `p` : 0 pour le titre du document, 1 à
    /// 9 pour ceux du texte.
    pub(crate) fn level_of(&self, p: roxmltree::Node) -> Option<u8> {
        let ppr = w_child(p, "pPr")?;
        let style = w_child(ppr, "pStyle").and_then(|n| w_attr(n, "val")).and_then(|s| self.levels.get(s).copied());
        style.or_else(|| w_child(ppr, "outlineLvl").and_then(|o| w_attr(o, "val")).and_then(|v| v.parse::<u8>().ok()).filter(|v| *v < 9).map(|v| v + 1))
    }

    /// Le niveau de titre que donne un style.
    pub(crate) fn level_of_style(&self, style: &str) -> Option<u8> {
        self.levels.get(style).copied()
    }

    /// Ce que le style de son tableau donne au texte d'un paragraphe.
    pub(crate) fn around(&self, p: roxmltree::Node) -> Option<Partial> {
        tables::around(p, &self.tables)
    }

    /// Apparence d'un paragraphe, style de son tableau compris.
    pub(crate) fn paragraph(&self, p: roxmltree::Node) -> Look {
        self.styles.paragraph_in(p, self.around(p).as_ref())
    }

    pub(crate) fn offered(&self) -> &[StyleInfo] {
        &self.offered
    }

    pub(crate) fn next_of(&self, style: &str) -> Option<&str> {
        self.next.get(style).map(String::as_str)
    }
}

/// Ce que les histoires partagent pendant la lecture : suivis (numérotés
/// une seule fois), passages commentés et ancrages.
#[derive(Default)]
struct Acc {
    changes: Vec<Change>,
    by_id: HashMap<u32, usize>,
    quotes: BTreeMap<u32, String>,
    anchors: HashMap<u32, String>,
}

/// Paragraphes d'une histoire (corps, note, en-tête), suivis compris, et ses
/// tableaux.
#[allow(clippy::too_many_arguments)]
fn story<'p>(src: &str, doc: &roxmltree::Document, scope: &Scope, prefix: &str, sheet: &Sheet, draw: &shapes::Cx<'p>, sects: &'p [(usize, Section)], links: &Links, flush: bool, acc: &mut Acc) -> Result<(Vec<Para>, Vec<Table>)> {
    let styles = &sheet.styles;
    let Some(root) = crate::story::container(doc, scope) else { return Ok(Default::default()) };
    // Le corps compte aussi les suivis de sections (sectPr hors de body).
    let scan = if *scope == Scope::Body { doc.root_element() } else { root };
    let mut rows = false;
    let mut marks: Vec<(usize, &str)> = Vec::new();
    // Les signets qui n'entourent encore rien : leur identifiant, et leur rang.
    let mut bare: Vec<(Option<&str>, usize)> = Vec::new();
    for node in scan.descendants().filter(|n| n.is_element()) {
        if let Some(name) = w_attr(node, "name").filter(|_| is_w(node, "bookmarkStart")) {
            bare.push((w_attr(node, "id"), marks.len()));
            marks.push((node.range().start, name));
        } else if is_w(node, "bookmarkEnd") {
            // Un renvoi cite ce que son signet entoure : vidé, il ne nomme plus rien.
            if let Some(k) = bare.iter().position(|(id, k)| *id == w_attr(node, "id") && marks[*k].1.starts_with("_Ref")) {
                marks[bare.remove(k).1].1 = "";
            }
        } else if !bare.is_empty() && node.parent().is_some_and(|r| is_w(r, "r") || is_m(r, "r")) && !is_idle(node) {
            bare.clear();
        }
        if let Some(kind) = change_kind(node) {
            rows |= kind.starts_with("row-");
            let id = id_of(node).unwrap_or(0);
            if acc.by_id.contains_key(&id) {
                continue;
            }
            acc.by_id.insert(id, acc.changes.len());
            let text = match kind.as_str() {
                "paragraph-ins" | "paragraph-del" => "¶".into(),
                "row-ins" | "row-del" => "ligne de tableau".into(),
                "format" => "mise en forme".into(),
                "cell" => "cellule".into(),
                _ => String::new(),
            };
            acc.changes.push(Change {
                id,
                kind,
                author: w_attr(node, "author").unwrap_or("").to_string(),
                date: w_attr(node, "date").unwrap_or("").to_string(),
                paragraph: None,
                text,
                group: None,
            });
        }
    }

    let (para_nodes, table_nodes) = walk::blocks_in(doc, scope);
    let para_index: HashMap<roxmltree::NodeId, usize> = para_nodes.iter().enumerate().map(|(i, p)| (p.node.id(), i)).collect();
    // Mises en forme : rattachées à leur paragraphe, avec le texte touché.
    for node in root.descendants().filter(|n| is_w(*n, "rPrChange") || is_w(*n, "pPrChange")) {
        let Some(&i) = id_of(node).and_then(|id| acc.by_id.get(&id)) else { continue };
        // LibreOffice réutilise parfois un identifiant d'un suivi à l'autre.
        if acc.changes[i].kind != "format" {
            continue;
        }
        if let Some(pi) = node.ancestors().find_map(|a| para_index.get(&a.id())) {
            acc.changes[i].paragraph.get_or_insert_with(|| format!("{prefix}p{pi}"));
        }
        if is_w(node, "rPrChange")
            && let Some(run) = node.parent().and_then(|r| r.parent()).filter(|r| is_w(*r, "r")) {
                let t: String = run.children().filter(|c| is_w(*c, "t")).filter_map(|c| c.text()).collect();
                if !t.is_empty() {
                    if acc.changes[i].text == "mise en forme" {
                        acc.changes[i].text.clear();
                    }
                    acc.changes[i].text.push_str(&t);
                }
            }
    }

    // Rangées de tableau : rattachées à leur premier paragraphe.
    for tr in root.descendants().filter(|n| rows && is_w(*n, "tr")) {
        let Some(pi) = tr.descendants().find_map(|n| para_index.get(&n.id())) else { continue };
        for mark in ["ins", "del"].iter().filter_map(|k| row_rev(tr, k)) {
            if let Some(&i) = id_of(mark).and_then(|id| acc.by_id.get(&id)) {
                acc.changes[i].paragraph.get_or_insert_with(|| format!("{prefix}p{pi}"));
            }
        }
    }

    // Le style d'un tableau règle aussi le texte de ses cellules.
    let texts: HashMap<roxmltree::NodeId, Partial> = table_nodes.iter().flat_map(|t| tables::texts(*t, &sheet.tables)).collect();
    // Les signets, au paragraphe où ils commencent, ou devant lequel ils sont ;
    // au bout du texte, au dernier.
    let mut anchors: Vec<Vec<String>> = vec![Vec::new(); para_nodes.len()];
    for (at, name) in marks.into_iter().filter(|(_, name)| !name.is_empty()) {
        let home = para_nodes.partition_point(|p| p.node.range().end <= at).min(para_nodes.len().saturating_sub(1));
        if let Some(home) = anchors.get_mut(home) {
            home.push(name.to_string());
        }
    }
    let mut paragraphs = Vec::new();
    let mut marked = Vec::new();
    let mut spots: Vec<figure::Spot> = Vec::new();
    let mut state = walk::State::default();
    let body = *scope == Scope::Body;
    let page_at = |n: roxmltree::Node| sects.iter().find(|s| s.0 >= n.range().start).map(|s| &s.1.page);
    let (no_read, no_original) = (views::hidden(&para_nodes, View::Now), views::hidden(&para_nodes, View::Before));
    for (index, pref) in para_nodes.into_iter().enumerate() {
        let p = pref.node;
        if body {
            draw.page.set(page_at(p));
        }
        spots.push(figure::Spot { parent: p.parent().map(|n| n.id()), tied: tables::on(w_child(p, "pPr"), "keepNext") });
        let id = format!("{prefix}p{index}");
        // Avant ses zones de texte : elles comptent après lui.
        let num = draw.number(p);
        let inline = walk::inline(src, p, &mut state);
        marked.extend(gesture::marked(&inline.pieces));
        let look = styles.paragraph_in(p, if texts.is_empty() { None } else { tables::cell_of(p).and_then(|tc| texts.get(&tc.id())) });
        let ppr = w_child(p, "pPr");
        let style = ppr.and_then(|n| w_child(n, "pStyle")).and_then(|n| w_attr(n, "val")).map(str::to_string);
        let heading = sheet.level_of(p);
        let mark_change = walk::mark_rev(p).map(|(_, rid, _)| rid);
        if let Some(rid) = mark_change
            && let Some(&i) = acc.by_id.get(&rid) {
                acc.changes[i].paragraph.get_or_insert_with(|| id.clone());
            }
        // Dessins lus d'abord : un dessin dans le fil du texte coupe le
        // segment là où il est ancré.
        let mut drawn: Vec<(Shape, usize, bool)> = Vec::new();
        for d in inline.drawings.iter().filter(|d| !d.removed) {
            if let Some(shape) = doc.get_node(d.node).and_then(|n| shapes::read(n, draw, pref.cell.is_some())) {
                drawn.push((shape, d.piece, d.own));
            }
        }
        let mut text = String::new();
        let mut segments: Vec<Segment> = Vec::new();
        // Segment de chaque morceau.
        let mut seg_at: Vec<usize> = Vec::with_capacity(inline.pieces.len());
        for (pi, piece) in inline.pieces.iter().enumerate() {
            if !piece.inner_revs.is_empty() {
                // Marques dans une équation : chacune avec le texte qu'elle touche.
                for (rid, t) in &piece.inner_revs {
                    if let Some(&i) = acc.by_id.get(rid) {
                        acc.changes[i].text.push_str(t);
                        acc.changes[i].paragraph.get_or_insert_with(|| id.clone());
                    }
                }
            } else if let Some((_, rid)) = piece.rev
                && let Some(&i) = acc.by_id.get(&rid) {
                    match &piece.kind {
                        // Pas de lettres à lire : on dit ce que c'est.
                        Kind::Object(what) if matches!(piece.text.as_str(), "\u{FFFC}" | "\u{FFFD}") => acc.changes[i].text.push_str(&format!("[{what}]")),
                        _ => acc.changes[i].text.push_str(&piece.text),
                    }
                    acc.changes[i].paragraph.get_or_insert_with(|| id.clone());
                }
            let removed = piece.rev.is_some_and(|(k, _)| k.removes());
            if !removed {
                text.push_str(&piece.text);
                for c in &piece.comments {
                    acc.quotes.entry(*c).or_default().push_str(&piece.text);
                }
            }
            let mut seg = seg_of(piece, &look, styles, links);
            if let Some(m) = piece.media.as_ref().filter(|m| m.floats) {
                seg.float = doc.get_node(m.node).and_then(|n| Float::of(n, draw, pref.cell.is_some()));
            }
            let cut = drawn.iter().any(|(s, at, own)| *at == pi && !own && !s.floats());
            match segments.last_mut() {
                Some(last) if !cut && last.kind == "text" && seg.kind == "text" && Segment { text: String::new(), ..last.clone() } == Segment { text: String::new(), ..seg.clone() } => {
                    last.text.push_str(&seg.text)
                }
                _ => segments.push(seg),
            }
            seg_at.push(segments.len() - 1);
        }
        let mut shapes: Vec<Shape> = Vec::new();
        for (mut shape, at, own) in drawn {
            let seg = seg_at.get(at).copied().unwrap_or(segments.len());
            shape.seg = Some(seg);
            if own && let Some(s) = segments.get_mut(seg) {
                s.shape = Some(shapes.len());
            }
            shapes.push(shape);
        }
        for c in inline.comment_starts.iter().chain(&inline.comment_refs) {
            acc.anchors.entry(*c).or_insert_with(|| id.clone());
        }
        paragraphs.push(Para {
            id,
            para_id: p.attribute((W14, "paraId")).map(str::to_string),
            style,
            heading,
            num,
            align: ppr.and_then(|n| w_child(n, "jc")).and_then(|n| w_attr(n, "val")).map(|v| match v {
                "start" => "left".to_string(),
                "end" => "right".to_string(),
                "distribute" => "both".to_string(),
                v => v.to_string(),
            }),
            cell: pref.cell.map(|(t, r, c)| [t, r, c]),
            no_read: no_read[index],
            no_original: no_original[index],
            mark_change,
            text,
            mark: mark_of(ppr, &segments, &look, styles),
            segments,
            look,
            shapes,
            figure: None,
            frame: ppr.filter(|_| *scope == Scope::Body && pref.cell.is_none()).and_then(|n| Float::frame(n, draw.page.get())),
            legend: None,
            anchors: std::mem::take(&mut anchors[index]),
            toc: None,
        });
    }
    if *scope == Scope::Body {
        for p in &mut paragraphs {
            let styled = p.style.as_ref().is_some_and(|s| sheet.captions.contains(s));
            p.legend = caption::legend_of(p, styled);
        }
        caption::beside_equations(&mut paragraphs);
        figure::blocks(&mut paragraphs, &spots, &sheet.captions, &acc.changes);
        figure::pair(&paragraphs, &mut acc.changes);
    }
    gesture::pair(&paragraphs, &marked, &acc.by_id, &mut acc.changes);
    if rows {
        // Un tableau déplacé : son ancienne place et la nouvelle, d'un geste.
        let moved = crate::table_move::moves(root, &sheet.captions);
        for m in &moved {
            for i in m.ids.iter().filter_map(|id| acc.by_id.get(id).copied()) {
                acc.changes[i].group = Some(m.lead);
                if acc.changes[i].id == m.lead {
                    acc.changes[i].text = MOVED.into();
                }
            }
        }
        for g in crate::table::row_gestures(root, &moved) {
            let at: Vec<usize> = g.ids.iter().filter_map(|id| acc.by_id.get(id).copied()).collect();
            // Une figure déplacée depuis une rangée barrée garde son geste.
            if at.iter().any(|i| acc.changes[*i].group.is_some()) {
                continue;
            }
            acc.changes[at[0]].text = g.name;
            for i in at {
                acc.changes[i].group = Some(g.ids[0]);
            }
        }
    }
    let table = |t: roxmltree::Node| {
        let page = if body { page_at(t) } else { draw.page.get() };
        tables::read(t, &tables::Frame { styles: &sheet.tables, captions: &sheet.captions, text: page.map_or(468.0, Page::text_width), flush })
    };
    Ok((paragraphs, table_nodes.into_iter().map(table).collect()))
}

pub fn build(docx: &mut Docx) -> Result<DocModel> {
    let sheet = docx.sheet()?;
    let comments_xml = docx.part(COMMENTS)?;
    let ext_xml = docx.part(COMMENTS_EXT)?;
    let src = docx.document_xml().to_string();
    // Chaque partie n'est analysée qu'une fois : c'est l'essentiel du coût.
    let body_doc = xml::parse(&src)?;
    let mut acc = Acc::default();
    let rels = docx.part("word/_rels/document.xml.rels")?.unwrap_or_default();
    let targets: HashMap<String, String> = xml::parse(&rels)
        .map(|d| {
            d.root_element()
                .children()
                .filter(|n| n.is_element())
                .filter_map(|n| Some((n.attribute("Id")?.to_string(), n.attribute("Target")?.trim_start_matches('/').trim_start_matches("word/").to_string())))
                .collect()
        })
        .unwrap_or_default();
    let sects = sections::read(&body_doc, &sheet.styles, &targets);
    let page = crate::layout::page_in(&body_doc, &sheet.styles);
    let compat = Compat::of(docx)?;
    let draw = shapes::Cx { styles: &sheet.styles, palette: &sheet.palette, page: Cell::new(page.as_ref()), sums: compat.sums, numbers: Default::default() };
    let links = Links::read(docx, crate::DOCUMENT, &src)?;
    let flush = compat.flush_tables();
    let (mut paragraphs, tables) = story(&src, &body_doc, &Scope::Body, "", &sheet, &draw, &sects, &links, flush, &mut acc)?;

    let (tocs, seats) = toc::read(&src, &body_doc, &sheet);
    for (k, t) in seats {
        if let Some(p) = paragraphs.get_mut(k) {
            p.toc = Some(t);
        }
    }

    draw.page.set(page.as_ref());
    // Notes, numérotées dans l'ordre de leurs appels dans le corps.
    let mut notes = Vec::new();
    for (part, tag, label, letter) in [(FOOTNOTES, "footnote", "note", 'n'), (ENDNOTES, "endnote", "note de fin", 'e')] {
        let Some(nsrc) = docx.part(part)? else { continue };
        let ndoc = xml::parse(&nsrc)?;
        let links = Links::read(docx, part, &nsrc)?;
        // Chaque partie compte ses listes pour elle.
        draw.numbers.replace(Numbers::default());
        // Rang de la première mention, partagé entre les appels répétés.
        let mut order = HashMap::<i64, usize>::new();
        for p in paragraphs.iter_mut() {
            for s in p.segments.iter_mut().filter(|s| s.kind == "object" && s.label.as_deref() == Some(label)) {
                if let Ok(id) = s.text.trim().parse::<i64>() {
                    let next = order.len() + 1;
                    s.number = Some(*order.entry(id).or_insert(next));
                }
            }
        }
        let mut ids: Vec<i64> = ndoc
            .root_element()
            .children()
            .filter(|n| is_w(*n, tag) && crate::story::is_real_note(*n))
            .filter_map(|n| w_attr(n, "id").and_then(|v| v.trim().parse::<i64>().ok()))
            .collect();
        ids.sort_by_key(|id| order.get(id).copied().unwrap_or(usize::MAX));
        for id in ids {
            let prefix = format!("{letter}{id}.");
            let (paragraphs, tables) = story(&nsrc, &ndoc, &Scope::Note(tag, id), &prefix, &sheet, &draw, &sects, &links, flush, &mut acc)?;
            let number = order.get(&id).copied();
            notes.push(Note { id: format!("{letter}{id}"), kind: tag, number, paragraphs, tables });
        }
    }

    // En-têtes et pieds de page, dans l'ordre où les sections y renvoient.
    let mut headers = Vec::new();
    let mut seen: Vec<(String, &'static str, String)> = Vec::new();
    {
        for r in body_doc.descendants().filter(|n| is_w(*n, "headerReference") || is_w(*n, "footerReference")) {
            let Some(target) = r.attribute((R, "id")).and_then(|id| targets.get(id)) else { continue };
            let Some(name) = target.strip_suffix(".xml").filter(|n| !n.contains('/')) else { continue };
            if seen.iter().any(|(n, _, _)| n == name) {
                continue;
            }
            let kind = if is_w(r, "headerReference") { "header" } else { "footer" };
            seen.push((name.to_string(), kind, w_attr(r, "type").unwrap_or("default").to_string()));
        }
    }
    for (name, kind, which) in seen {
        let part = format!("word/{name}.xml");
        let Some(hsrc) = docx.part(&part)? else { continue };
        let hdoc = xml::parse(&hsrc)?;
        draw.numbers.replace(Numbers::default());
        // Il se pose sur les pages de la section qui le montre.
        let shows = |s: &&(usize, Section)| s.1.header.as_ref() == Some(&name) || s.1.footer.as_ref() == Some(&name);
        draw.page.set(sects.iter().find(shows).map(|s| &s.1.page).or(page.as_ref()));
        let links = Links::read(docx, &part, &hsrc)?;
        let (paragraphs, tables) = story(&hsrc, &hdoc, &Scope::Root, &format!("{name}."), &sheet, &draw, &sects, &links, flush, &mut acc)?;
        headers.push(HeaderFooter { id: name, kind, which, paragraphs, tables });
    }

    // Des signets, seuls ceux que le document cite sont à suivre.
    let stories = || std::iter::once(&paragraphs).chain(notes.iter().map(|n: &Note| &n.paragraphs)).chain(headers.iter().map(|h: &HeaderFooter| &h.paragraphs)).flatten();
    let cited: HashSet<String> = stories().flat_map(|p| &p.segments).flat_map(|s| s.refers.as_deref().into_iter().chain(s.link.as_deref().and_then(|l| l.strip_prefix('#')))).map(str::to_lowercase).collect();
    let all = paragraphs.iter_mut().chain(notes.iter_mut().flat_map(|n| &mut n.paragraphs)).chain(headers.iter_mut().flat_map(|h| &mut h.paragraphs));
    all.for_each(|p| p.anchors.retain(|name| cited.contains(&name.to_lowercase())));

    // Ce qu'écrirait un renvoi à chaque légende.
    let words = caption::Words::of(caption::is_french(&paragraphs, sheet.french));
    for p in &mut paragraphs {
        if let Some(l) = &mut p.legend {
            l.cite = crossref::cite(l, &p.text, &words);
        }
    }

    let captions = caption_style::state(&paragraphs, &sheet, caption_style::kept(docx)?.as_ref());

    let Acc { changes, quotes, anchors, .. } = acc;
    let comments = read_comments(comments_xml.as_deref(), ext_xml.as_deref(), &quotes, &anchors)?;

    let mut authors: BTreeMap<String, (usize, usize)> = BTreeMap::new();
    for c in &changes {
        authors.entry(c.author.clone()).or_default().0 += 1;
    }
    for c in &comments {
        authors.entry(c.author.clone()).or_default().1 += 1;
    }

    // Parties à suivis qu'on ne lit pas (en-tête d'une section absente…).
    let mut other_parts = Vec::new();
    let read: Vec<String> = headers.iter().map(|h| format!("word/{}.xml", h.id)).chain([crate::DOCUMENT.to_string(), FOOTNOTES.to_string(), ENDNOTES.to_string()]).collect();
    for name in docx.story_parts().into_iter().filter(|n| !read.contains(n)) {
        if let Some(t) = docx.part(&name)? {
            let n = t.matches("<w:ins ").count() + t.matches("<w:del ").count();
            if n > 0 {
                other_parts.push(OtherPart { part: name.clone(), changes: n });
            }
        }
    }

    Ok(DocModel {
        revision: docx.revision(),
        new_table: NewTable::read(&sheet.styles, page.as_ref(), flush),
        words,
        captions,
        page,
        sections: sections::told(sects, paragraphs.len()),
        compat,
        paragraphs,
        tables,
        table_styles: table_edit::offered(&sheet.tables),
        tocs,
        notes,
        headers,
        changes,
        comments,
        authors: authors.into_iter().map(|(name, (changes, comments))| Author { name, changes, comments }).collect(),
        other_parts,
    })
}

pub(crate) fn read_comments(xml_text: Option<&str>, ext: Option<&str>, quotes: &BTreeMap<u32, String>, anchors: &HashMap<u32, String>) -> Result<Vec<Comment>> {
    let Some(text) = xml_text else { return Ok(Vec::new()) };
    let doc = xml::parse(text)?;
    // paraId du dernier paragraphe d'un commentaire → id du commentaire
    let mut by_para: HashMap<String, u32> = HashMap::new();
    let mut out = Vec::new();
    for c in doc.root_element().children().filter(|n| is_w(*n, "comment")) {
        let Some(id) = id_of(c) else { continue };
        let paras: Vec<_> = c.children().filter(|n| is_w(*n, "p")).collect();
        if let Some(last) = paras.last().and_then(|p| p.attribute((W14, "paraId"))) {
            by_para.insert(last.to_string(), id);
        }
        let body = paras
            .iter()
            .map(|p| p.descendants().filter(|n| is_w(*n, "t")).filter_map(|n| n.text()).collect::<String>())
            .collect::<Vec<_>>()
            .join("\n");
        out.push(Comment {
            id,
            author: w_attr(c, "author").unwrap_or("").to_string(),
            initials: w_attr(c, "initials").unwrap_or("").to_string(),
            date: w_attr(c, "date").unwrap_or("").to_string(),
            text: body,
            parent: None,
            done: false,
            paragraph: anchors.get(&id).cloned(),
            quote: quotes.get(&id).cloned().unwrap_or_default(),
        });
    }
    if let Some(ext) = ext {
        let doc = xml::parse(ext)?;
        let index: HashMap<u32, usize> = out.iter().enumerate().map(|(i, c)| (c.id, i)).collect();
        for e in doc.descendants().filter(|n| n.tag_name().name() == "commentEx" && n.tag_name().namespace() == Some(W15)) {
            let Some(cid) = e.attribute((W15, "paraId")).and_then(|p| by_para.get(p)) else { continue };
            let Some(&i) = index.get(cid) else { continue };
            out[i].done = matches!(e.attribute((W15, "done")), Some("1" | "true"));
            out[i].parent = e.attribute((W15, "paraIdParent")).and_then(|p| by_para.get(p)).copied();
        }
    }
    Ok(out)
}
