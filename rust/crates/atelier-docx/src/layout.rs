//! Mise en page résolue comme Word la calcule : valeurs par défaut du
//! document (`w:docDefaults`), chaîne des styles (`w:basedOn`, style de
//! paragraphe par défaut), retraits de la liste, puis propriétés directes du
//! paragraphe. Tout est rendu en points pour que le panneau dessine la page à
//! l'échelle, avec la section (format, marges, numéros de ligne).

use crate::lists::{Lists, NumPr};
use crate::xml::{self, is_w, w_attr, w_child};
use crate::{Docx, Result, SETTINGS};
use roxmltree::Node;
use serde::Serialize;
use std::collections::HashMap;

/// Apparence d'un paragraphe : chaque champ absent garde le rendu par
/// défaut du panneau.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Look {
    /// left, center, right, both
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    /// Espace avant et après, en points, tels que le document les écrit :
    /// entre deux voisins, la page n'en montre qu'une partie ([`crate::spaces`]).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<f32>,
    /// Espace automatique, celui d'une page Web : `before` et `after` disent
    /// alors les 14 points que Word lui compte.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub before_auto: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub after_auto: bool,
    /// Interligne multiple (1 = simple, 2 = double).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<f32>,
    /// Interligne exact ou minimum, en points.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_exact: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_min: Option<f32>,
    /// Retraits gauche et droit, en points.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right: Option<f32>,
    /// Retrait de première ligne, négatif pour une ligne en sommaire.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub b: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub i: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caps: Option<bool>,
    /// Taille en points.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    /// Couleur `RRGGBB` du texte.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Crénage (« AV » resserré) : la taille, en points, à partir de laquelle
    /// le document le demande. Absent : jamais, comme chez Word.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kern: Option<f32>,
    /// Ligatures (« fi » d'un seul tenant), seulement là où il les demande.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub liga: bool,
    /// Espace ajouté après chaque caractère, en points ; négatif, il resserre.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spacing: Option<f32>,
    /// Paragraphe exclu de la numérotation des lignes.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub no_ln: bool,
    /// Enchaînement : garder avec le suivant, lignes solidaires, saut de
    /// page avant ; contrôle des veuves et orphelines coupé.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub keep_next: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub keep_lines: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub page_break_before: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub widow_off: bool,
    /// Pas d'espace entre paragraphes du même style.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub contextual: bool,
    /// Taquets de tabulation, de gauche à droite.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tabs: Vec<Tab>,
    /// Souligné par le style : chaque segment le dit lui-même (`Segment::u`),
    /// un trait posé sur tout le bloc ne se retirerait plus par endroits.
    #[serde(skip)]
    pub u: bool,
}

/// Tabulation de position (`w:ptab`) : elle va au bord ou au milieu de la
/// colonne, sans regarder les taquets.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Ptab {
    /// `center` ou `right` ; absent : au bord gauche.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<&'static str>,
    /// La colonne se compte entre les retraits du paragraphe, et non entre
    /// les marges.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub indent: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub leader: Option<&'static str>,
}

impl Ptab {
    pub(crate) fn read(n: Node) -> Ptab {
        Ptab {
            align: ["center", "right"].into_iter().find(|a| w_attr(n, "alignment") == Some(a)),
            indent: w_attr(n, "relativeTo") == Some("indent"),
            leader: leader(n),
        }
    }
}

/// Ce qui remplit le vide avant un taquet (`w:leader`).
fn leader(n: Node) -> Option<&'static str> {
    ["dot", "hyphen", "underscore", "heavy", "middleDot"].into_iter().find(|l| w_attr(n, "leader") == Some(l))
}

/// Taquet de tabulation : où elle s'arrête, et comment le texte s'y tient.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Tab {
    /// En points, depuis la marge et non depuis le retrait.
    pub pos: f32,
    /// `center`, `right`, `decimal` ou `bar` ; absent : le texte part de là.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<&'static str>,
    /// Ce qui remplit le vide avant lui : `dot`, `hyphen`, `underscore`,
    /// `heavy` ou `middleDot`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub leader: Option<&'static str>,
}

/// Espace automatique, en points, quel que soit le corps du texte.
const AUTO: f32 = 14.0;

/// Ce que dit un style, ou un paragraphe, de sa mise en page : le reste vient
/// de ce qu'il recouvre.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Partial {
    align: Option<String>,
    before: Option<f32>,
    after: Option<f32>,
    before_auto: Option<bool>,
    after_auto: Option<bool>,
    line: Option<Line>,
    left: Option<f32>,
    right: Option<f32>,
    first: Option<f32>,
    contextual: Option<bool>,
    no_ln: Option<bool>,
    keep_next: Option<bool>,
    keep_lines: Option<bool>,
    page_break_before: Option<bool>,
    widow: Option<bool>,
    /// Taquets, chacun à sa place ; `None` : celui qu'on y recevait est retiré.
    tabs: Vec<(f32, Option<Tab>)>,
    pub(crate) run: Run,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Line {
    Auto(f32),
    Exact(f32),
    Min(f32),
}

/// Propriétés de caractère héritables.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Run {
    pub b: Option<bool>,
    pub i: Option<bool>,
    pub u: Option<bool>,
    pub caps: Option<bool>,
    pub size: Option<f32>,
    pub font: Option<String>,
    /// `RRGGBB`, ou `auto` : l'encre ordinaire, qui efface une couleur reçue.
    pub color: Option<String>,
    /// Crénage à partir de cette taille ; 0 : retiré.
    pub kern: Option<f32>,
    pub liga: Option<bool>,
    pub spacing: Option<f32>,
}

impl Run {
    pub(crate) fn over(&mut self, o: &Run) {
        macro_rules! take {
            ($($f:ident),*) => { $( if o.$f.is_some() { self.$f = o.$f.clone(); } )* };
        }
        take!(b, i, u, caps, size, font, color, kern, liga, spacing);
    }

    /// La couleur, sauf l'encre ordinaire.
    pub(crate) fn ink(&self) -> Option<String> {
        self.color.clone().filter(|c| c != "auto")
    }
}

impl Partial {
    pub(crate) fn over(&mut self, o: &Partial) {
        macro_rules! take {
            ($($f:ident),*) => { $( if o.$f.is_some() { self.$f = o.$f.clone(); } )* };
        }
        take!(align, before, after, before_auto, after_auto, line, left, right, first, contextual, no_ln, keep_next, keep_lines, page_break_before, widow);
        // Les taquets s'ajoutent à ceux qu'on reçoit ; à la même place, le nouveau.
        self.tabs.retain(|(had, _)| !o.tabs.iter().any(|(pos, _)| (pos - had).abs() < 0.5));
        self.tabs.extend(o.tabs.iter().cloned());
        self.run.over(&o.run);
    }

    /// Retraits du niveau `level` de la liste `num`.
    fn list(&mut self, lists: &Lists, num: u32, level: u8) {
        if let Some(l) = lists.level(num, level as usize) {
            let [left, right, first] = l.indents;
            self.over(&Partial { left, right, first, ..Default::default() });
        }
    }

    pub(crate) fn look(&self) -> Look {
        let (line, line_exact, line_min) = match self.line {
            Some(Line::Auto(m)) => (Some(m), None, None),
            Some(Line::Exact(p)) => (None, Some(p), None),
            Some(Line::Min(p)) => (None, None, Some(p)),
            None => (None, None, None),
        };
        // L'espace automatique l'emporte sur celui qu'on écrit à côté.
        let (before_auto, after_auto) = (self.before_auto == Some(true), self.after_auto == Some(true));
        let mut tabs: Vec<Tab> = self.tabs.iter().filter_map(|(_, tab)| tab.clone()).collect();
        tabs.sort_by(|a, b| a.pos.total_cmp(&b.pos));
        Look {
            align: self.align.clone(),
            before: if before_auto { Some(AUTO) } else { self.before },
            after: if after_auto { Some(AUTO) } else { self.after },
            before_auto,
            after_auto,
            line,
            line_exact,
            line_min,
            left: self.left,
            right: self.right,
            first: self.first,
            b: self.run.b,
            i: self.run.i,
            caps: self.run.caps,
            size: self.run.size,
            font: self.run.font.clone(),
            color: self.run.ink(),
            kern: self.run.kern.filter(|k| *k > 0.0),
            liga: self.run.liga == Some(true),
            spacing: self.run.spacing.filter(|s| *s != 0.0),
            u: self.run.u == Some(true),
            no_ln: self.no_ln.unwrap_or(false),
            keep_next: self.keep_next.unwrap_or(false),
            keep_lines: self.keep_lines.unwrap_or(false),
            page_break_before: self.page_break_before.unwrap_or(false),
            // Word contrôle les veuves sauf réglage contraire.
            widow_off: self.widow == Some(false),
            contextual: self.contextual.unwrap_or(false),
            tabs,
        }
    }
}

pub(crate) fn twips(n: Node, attr: &str) -> Option<f32> {
    w_attr(n, attr).and_then(|v| v.trim().parse::<f32>().ok()).map(|v| v / 20.0)
}

/// Retraits gauche, droit et de première ligne (`w:ind`), en points.
pub(crate) fn indents(ppr: Node) -> [Option<f32>; 3] {
    let Some(i) = w_child(ppr, "ind") else { return [None; 3] };
    [
        twips(i, "left").or_else(|| twips(i, "start")),
        twips(i, "right").or_else(|| twips(i, "end")),
        twips(i, "hanging").map(|h| -h).or_else(|| twips(i, "firstLine")),
    ]
}

/// Taquets d'un `w:pPr` (`w:tabs`), chacun à sa place ; `None` : retiré.
pub(crate) fn tabs_of(ppr: Node) -> Vec<(f32, Option<Tab>)> {
    let Some(tabs) = w_child(ppr, "tabs") else { return Vec::new() };
    let read = |t: Node| {
        let pos = twips(t, "pos").filter(|p| p.is_finite())?;
        let align = match w_attr(t, "val") {
            Some("clear") => return Some((pos, None)),
            Some("center") => Some("center"),
            Some("right" | "end") => Some("right"),
            Some("decimal") => Some("decimal"),
            Some("bar") => Some("bar"),
            _ => None,
        };
        Some((pos, Some(Tab { pos, align, leader: leader(t) })))
    };
    tabs.children().filter(|t| is_w(*t, "tab")).filter_map(read).collect()
}

/// Une propriété à bascule : mise, retirée (`w:val="0"`), ou absente.
pub(crate) fn on(n: Option<Node>) -> Option<bool> {
    n.map(|n| !matches!(w_attr(n, "val"), Some("0" | "false" | "off" | "none")))
}

/// Couleur directe d'un `w:rPr` : `RRGGBB`, ou `auto`.
pub(crate) fn color_of(rpr: Node) -> Option<String> {
    let v = w_attr(w_child(rpr, "color")?, "val")?;
    if v == "auto" { Some(v.into()) } else { (v.len() == 6 && v.bytes().all(|b| b.is_ascii_hexdigit())).then(|| v.to_ascii_uppercase()) }
}

/// Crénage d'un `w:rPr` : la taille, en demi-points, à partir de laquelle il
/// joue ; 0 : jamais.
pub(crate) fn kern_of(rpr: Node) -> Option<u32> {
    w_attr(w_child(rpr, "kern")?, "val")?.trim().parse().ok()
}

/// Un `w:rPr` demande-t-il les ligatures ordinaires (`w14:ligatures`) ?
pub(crate) fn liga_of(rpr: Node) -> Option<bool> {
    let n = rpr.children().find(|c| c.has_tag_name((xml::W14, "ligatures")))?;
    let v = n.attribute((xml::W14, "val"))?;
    Some(v == "all" || v.to_ascii_lowercase().contains("standard"))
}

/// Espacement des caractères d'un `w:rPr`, en vingtièmes de point.
pub(crate) fn spacing_of(rpr: Node) -> Option<i32> {
    w_attr(w_child(rpr, "spacing")?, "val")?.trim().parse().ok()
}

/// Polices du thème (`minorHAnsi`, `majorHAnsi`).
#[derive(Default)]
pub(crate) struct Theme {
    major: Option<String>,
    minor: Option<String>,
}

impl Theme {
    pub(crate) fn read(theme_xml: Option<&str>) -> Theme {
        let Some(t) = theme_xml.and_then(|t| xml::parse(t).ok()) else { return Theme::default() };
        let face = |tag: &str| {
            t.descendants()
                .find(|n| n.tag_name().name() == tag)
                .and_then(|f| f.children().find(|c| c.tag_name().name() == "latin"))
                .and_then(|l| l.attribute("typeface"))
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        };
        Theme { major: face("majorFont"), minor: face("minorFont") }
    }
}

fn run_of(rpr: Option<Node>, theme: &Theme) -> Run {
    let Some(r) = rpr else { return Run::default() };
    let font = w_child(r, "rFonts").and_then(|f| {
        w_attr(f, "ascii").or(w_attr(f, "hAnsi")).map(str::to_string).or_else(|| {
            let t = w_attr(f, "asciiTheme").or(w_attr(f, "hAnsiTheme"))?;
            if t.starts_with("major") { theme.major.clone() } else { theme.minor.clone() }
        })
    });
    Run {
        b: on(w_child(r, "b")),
        i: on(w_child(r, "i")),
        u: on(w_child(r, "u")),
        caps: on(w_child(r, "caps")),
        size: w_child(r, "sz").and_then(|n| w_attr(n, "val")).and_then(|v| v.parse::<f32>().ok()).map(|v| v / 2.0),
        font,
        color: color_of(r),
        kern: kern_of(r).map(|v| v as f32 / 2.0),
        liga: liga_of(r),
        spacing: spacing_of(r).map(|v| v as f32 / 20.0),
    }
}

pub(crate) fn partial_of(ppr: Option<Node>, rpr: Option<Node>, theme: &Theme) -> Partial {
    let mut p = Partial { run: run_of(rpr, theme), ..Default::default() };
    let Some(n) = ppr else { return p };
    p.align = w_child(n, "jc").and_then(|j| w_attr(j, "val")).map(|v| {
        match v {
            "start" => "left",
            "end" => "right",
            "distribute" => "both",
            v => v,
        }
        .to_string()
    });
    if let Some(s) = w_child(n, "spacing") {
        let auto = |a: &str| w_attr(s, a).map(|v| matches!(v, "1" | "true" | "on"));
        (p.before, p.after) = (twips(s, "before"), twips(s, "after"));
        (p.before_auto, p.after_auto) = (auto("beforeAutospacing"), auto("afterAutospacing"));
        if let Some(v) = w_attr(s, "line").and_then(|v| v.trim().parse::<f32>().ok()) {
            p.line = Some(match w_attr(s, "lineRule") {
                Some("exact") => Line::Exact(v / 20.0),
                Some("atLeast") => Line::Min(v / 20.0),
                _ => Line::Auto(v / 240.0),
            });
        }
    }
    [p.left, p.right, p.first] = indents(n);
    p.contextual = on(w_child(n, "contextualSpacing"));
    p.no_ln = on(w_child(n, "suppressLineNumbers"));
    p.keep_next = on(w_child(n, "keepNext"));
    p.keep_lines = on(w_child(n, "keepLines"));
    p.page_break_before = on(w_child(n, "pageBreakBefore"));
    p.widow = on(w_child(n, "widowControl"));
    p.tabs = tabs_of(n);
    p
}

struct StyleDef {
    /// Nom interne de Word, en minuscules (`heading 1`, `list bullet 2`…).
    name: String,
    based_on: Option<String>,
    num: Option<NumPr>,
    props: Partial,
}

/// Styles du document, prêts à résoudre.
#[derive(Default)]
pub struct Styles {
    defaults: Partial,
    by_id: HashMap<String, StyleDef>,
    default_para: Option<String>,
    /// Style de caractère des numéros de ligne (`line number`).
    line_number: Option<String>,
    pub(crate) lists: Lists,
}

impl Styles {
    pub fn parse(styles_xml: Option<&str>, theme_xml: Option<&str>, numbering_xml: Option<&str>) -> Styles {
        let theme = Theme::read(theme_xml);
        let mut out = Styles { lists: Lists::parse(numbering_xml, &|rpr| run_of(rpr, &theme)), ..Styles::default() };
        let Some(doc) = styles_xml.and_then(|s| xml::parse(s).ok()) else {
            out.theme_fonts(theme);
            return out;
        };
        let root = doc.root_element();
        if let Some(d) = w_child(root, "docDefaults") {
            let ppr = w_child(d, "pPrDefault").and_then(|n| w_child(n, "pPr"));
            let rpr = w_child(d, "rPrDefault").and_then(|n| w_child(n, "rPr"));
            out.defaults = partial_of(ppr, rpr, &theme);
        }
        for st in root.children().filter(|n| is_w(*n, "style")) {
            let Some(id) = w_attr(st, "styleId") else { continue };
            let kind = w_attr(st, "type").unwrap_or("paragraph");
            let name = w_child(st, "name").and_then(|n| w_attr(n, "val")).unwrap_or("").to_lowercase();
            if kind == "paragraph" && matches!(w_attr(st, "default"), Some("1" | "true")) {
                out.default_para = Some(id.to_string());
            }
            if kind == "character" && name == "line number" {
                out.line_number = Some(id.to_string());
            }
            out.by_id.insert(
                id.to_string(),
                StyleDef {
                    name,
                    based_on: w_child(st, "basedOn").and_then(|n| w_attr(n, "val")).map(str::to_string),
                    num: NumPr::read(w_child(st, "pPr")),
                    props: partial_of(w_child(st, "pPr"), w_child(st, "rPr"), &theme),
                },
            );
        }
        out.theme_fonts(theme);
        out
    }

    fn theme_fonts(&mut self, theme: Theme) {
        // Sans police nulle part, Word prend celle du thème, puis Times New
        // Roman ; sans taille, 10 points.
        if self.defaults.run.font.is_none() {
            self.defaults.run.font = Some(theme.minor.unwrap_or_else(|| "Times New Roman".into()));
        }
        self.defaults.run.size.get_or_insert(10.0);
    }

    /// Un style et ses parents, du plus proche au plus lointain.
    fn lineage<'a>(&'a self, id: &'a str) -> Vec<(&'a str, &'a StyleDef)> {
        let mut out: Vec<(&str, &StyleDef)> = Vec::new();
        let mut cur = Some(id);
        while let Some((id, def)) = cur.and_then(|id| self.by_id.get_key_value(id)) {
            if out.len() > 20 || out.iter().any(|(seen, _)| seen == id) {
                break;
            }
            out.push((id, def));
            cur = def.based_on.as_deref();
        }
        out
    }

    /// Propriétés cumulées d'un style et de ses parents. `listed` : les
    /// retraits de la liste du style comptent, juste sous ceux du style qui
    /// la porte.
    fn chain(&self, id: &str, listed: bool) -> Partial {
        self.pile(id, listed, true)
    }

    /// [`Styles::chain`], avec ou sans ce que le style règle lui-même (`own`).
    fn pile(&self, id: &str, listed: bool, own: bool) -> Partial {
        let line = self.lineage(id);
        let carrier = self.style_list(&line).filter(|_| listed);
        let mut p = Partial::default();
        for (k, (_, s)) in line.iter().enumerate().rev() {
            if let Some((at, num, level)) = carrier
                && at == k
            {
                p.list(&self.lists, num, level);
            }
            if own || k > 0 {
                p.over(&s.props);
            }
        }
        p
    }

    /// Ce qu'un style reçoit de ses parents et de sa liste, avant ses propres
    /// réglages.
    pub(crate) fn under(&self, id: &str) -> Look {
        let mut acc = self.defaults.clone();
        acc.over(&self.pile(id, true, false));
        acc.look()
    }

    /// Liste d'une lignée de styles : rang du style qui la porte, `w:numId`,
    /// niveau. Un niveau qui nomme le style l'emporte sur `w:ilvl`.
    fn style_list(&self, line: &[(&str, &StyleDef)]) -> Option<(usize, u32, u8)> {
        let mut level = None;
        for (k, (_, def)) in line.iter().enumerate() {
            let Some(n) = def.num else { continue };
            level = level.or(n.level);
            let Some(num) = n.id else { continue };
            if num == 0 {
                return None;
            }
            let named = line[..=k].iter().find_map(|(id, _)| self.lists.level_of(num, id));
            return Some((k, num, named.or(level).unwrap_or(0)));
        }
        None
    }

    /// Le style d'un paragraphe. Un nom que le document ne définit pas vaut le
    /// style par défaut, comme chez Word.
    pub(crate) fn style_of<'a>(&'a self, ppr: Option<Node<'a, '_>>) -> Option<&'a str> {
        let named = ppr.and_then(|n| w_child(n, "pStyle")).and_then(|n| w_attr(n, "val"));
        named.filter(|id| self.by_id.contains_key(*id)).or(self.default_para.as_deref())
    }

    /// Liste (`w:numId`) et niveau d'un paragraphe : les siens, sinon ceux de
    /// son style. `None` si la liste n'est pas définie : Word n'écrit rien.
    pub(crate) fn numbering(&self, p: Node) -> Option<(u32, u8)> {
        let ppr = w_child(p, "pPr");
        self.numbered(self.style_of(ppr), NumPr::read(ppr).unwrap_or_default())
    }

    fn numbered(&self, style: Option<&str>, direct: NumPr) -> Option<(u32, u8)> {
        let (num, level) = match direct.id {
            Some(num) => (num, direct.level.unwrap_or(0)),
            None => {
                let (num, level) = self.numbering_of_style(style?)?;
                (num, direct.level.unwrap_or(level))
            }
        };
        self.lists.level(num, level as usize).map(|_| (num, level))
    }

    /// Liste et niveau que donne un style de paragraphe.
    pub(crate) fn numbering_of_style(&self, style: &str) -> Option<(u32, u8)> {
        self.style_list(&self.lineage(style)).map(|(_, num, level)| (num, level))
    }

    /// Nom interne d'un style, en minuscules (`list paragraph`).
    pub(crate) fn name_of(&self, style: &str) -> Option<&str> {
        self.by_id.get(style).map(|s| s.name.as_str())
    }

    /// Le style des liens, sous l'un de ses noms (« Hyperlink », « Followed
    /// Hyperlink », « Internet Link » dans LibreOffice).
    pub(crate) fn is_link(&self, style: &str) -> bool {
        self.name_of(style).is_some_and(|n| n.contains("hyperlink") || n.contains("internet link"))
    }

    /// Style de paragraphe qui porte ce nom interne.
    pub(crate) fn named(&self, name: &str) -> Option<&str> {
        self.by_id.iter().find(|(_, s)| s.name == name).map(|(id, _)| id.as_str())
    }

    /// Retraits gauche, droit et de première ligne d'un style, sans ceux de sa liste.
    pub(crate) fn style_indents(&self, style: &str) -> [Option<f32>; 3] {
        let p = self.chain(style, false);
        [p.left, p.right, p.first]
    }

    pub(crate) fn default_style(&self) -> Option<&str> {
        self.default_para.as_deref()
    }

    /// Apparence d'un paragraphe (`w:p`).
    pub fn paragraph(&self, p: Node) -> Look {
        self.paragraph_in(p, None)
    }

    /// Comme [`Styles::paragraph`], dans une cellule dont le style de tableau
    /// règle le texte (`cell`) : il passe devant les valeurs par défaut du
    /// document, et derrière le style du paragraphe.
    pub(crate) fn paragraph_in(&self, p: Node, cell: Option<&Partial>) -> Look {
        let ppr = w_child(p, "pPr");
        let mut acc = self.base(self.style_of(ppr), NumPr::read(ppr).unwrap_or_default(), cell);
        // Propriétés directes ; le `w:rPr` de `w:pPr` ne vaut que pour la marque ¶.
        acc.over(&partial_of(ppr, None, &Theme::default()));
        acc.look()
    }

    /// Ce qu'un paragraphe reçoit de son style et de sa liste (`direct` : le
    /// `w:numPr` qu'il porte), avant ses propres réglages.
    fn base(&self, style: Option<&str>, direct: NumPr, cell: Option<&Partial>) -> Partial {
        let mut acc = self.defaults.clone();
        if let Some(c) = cell {
            acc.over(c);
        }
        if let Some(s) = style {
            // Une liste retirée à la main emporte ses retraits.
            acc.over(&self.chain(s, direct.id != Some(0)));
        }
        if direct.id.is_some()
            && let Some((num, level)) = self.numbered(style, direct)
        {
            acc.list(&self.lists, num, level);
        }
        acc
    }

    /// L'apparence qu'aurait un paragraphe de ce style et de cette liste, dans
    /// cette cellule, sans aucun réglage à lui.
    pub(crate) fn received(&self, style: Option<&str>, direct: NumPr, cell: Option<&Partial>) -> Look {
        self.base(style.or(self.default_para.as_deref()), direct, cell).look()
    }

    /// Apparence du texte courant : un paragraphe sans style ni retouche.
    pub(crate) fn text(&self) -> Look {
        self.received(None, NumPr::default(), None)
    }

    /// Mise en forme de la marque ¶ (`w:pPr/w:rPr`), style de caractère compris.
    pub(crate) fn mark_run(&self, ppr: Option<Node>) -> Run {
        let Some(rpr) = ppr.and_then(|n| w_child(n, "rPr")) else { return Run::default() };
        let mut run = w_child(rpr, "rStyle").and_then(|n| w_attr(n, "val")).map(|id| self.character(id)).unwrap_or_default();
        run.over(&run_of(Some(rpr), &Theme::default()));
        run
    }

    /// Mise en forme d'un style de caractère (`w:rStyle`).
    pub(crate) fn character(&self, id: &str) -> Run {
        self.chain(id, false).run
    }

    /// Ce qu'un passage reçoit de son paragraphe (`look`) et de son style de
    /// caractère (`own`), avant toute mise en forme directe. Gras et italique
    /// basculent, comme chez Word : « Accentuation » dans un titre en italique
    /// se lit droit.
    pub(crate) fn given(&self, look: &Look, own: &Run) -> Run {
        let flip = |para: Option<bool>, own: Option<bool>, always: Option<bool>| match own {
            Some(true) => Some(para != Some(true) || always == Some(true)),
            _ => para,
        };
        Run {
            b: flip(look.b, own.b, self.defaults.run.b),
            i: flip(look.i, own.i, self.defaults.run.i),
            u: own.u.or(Some(look.u)),
            caps: own.caps.or(look.caps),
            size: own.size.or(look.size),
            font: own.font.clone().or_else(|| look.font.clone()),
            color: own.color.clone().or_else(|| look.color.clone()),
            kern: own.kern.or(look.kern),
            liga: own.liga.or(Some(look.liga)),
            spacing: own.spacing.or(look.spacing),
        }
    }

    /// Police et taille des numéros de ligne.
    fn line_number_run(&self) -> Run {
        let mut r = self.defaults.run.clone();
        if let Some(d) = &self.default_para {
            r.over(&self.chain(d, false).run);
        }
        if let Some(l) = &self.line_number {
            r.over(&self.chain(l, false).run);
        }
        r
    }
}

/// Ce que les réglages du document (`word/settings.xml`) changent à sa mise en
/// page : Word garde aux anciens documents la leur.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Compat {
    /// Mode de compatibilité : 15 depuis Word 2013, 12 quand rien ne le dit.
    pub mode: u32,
    /// Entre deux paragraphes, l'espace après et l'espace avant s'ajoutent, au
    /// lieu que le plus grand l'emporte.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub sums: bool,
    /// Là où le paragraphe n'a pas de taquet, Word en compte un tous les `tab`
    /// points ; absent : tous les 36.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab: Option<f32>,
}

impl Default for Compat {
    fn default() -> Self {
        Compat { mode: 12, sums: false, tab: None }
    }
}

impl Compat {
    pub(crate) fn of(docx: &mut Docx) -> Result<Self> {
        Ok(Self::read(&docx.part(SETTINGS)?.unwrap_or_default()))
    }

    /// Trois balises, cherchées sans analyser la partie : elle est relue à
    /// chaque changement du document, et Word y range ses milliers de sessions.
    fn read(settings: &str) -> Self {
        let tags = |name: &'static str| settings.split(name).skip(1).filter_map(|s| s.split_once('>')).map(|(tag, _)| tag);
        let val = |tag: &str| Some(tag.split_once("w:val=\"")?.1.split_once('"')?.0.to_string());
        let mode = tags("<w:compatSetting ").find(|t| t.contains("\"compatibilityMode\"")).and_then(val).and_then(|v| v.parse().ok());
        let sums = tags("<w:doNotUseHTMLParagraphAutoSpacing").next().is_some_and(|t| val(t).is_none_or(|v| !matches!(v.as_str(), "0" | "false" | "off")));
        let tab = tags("<w:defaultTabStop ").next().and_then(val).and_then(|v| v.trim().parse::<f32>().ok()).map(|v| v / 20.0);
        Compat { mode: mode.unwrap_or(12), sums, tab: tab.filter(|t| *t > 1.0 && t.is_finite() && *t != 36.0) }
    }

    /// Word 2013 et suivants posent le bord d'un tableau sur la marge ; avant
    /// eux, c'était le texte de ses cellules.
    pub(crate) fn flush_tables(self) -> bool {
        self.mode >= 15
    }
}

/// Format de la page et numérotation des lignes (dernière section du corps).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Page {
    /// Dimensions et marges, en points. La reliure compte dans la marge
    /// gauche.
    pub width: f32,
    pub height: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    pub left: f32,
    /// Distance de l'en-tête au haut de la page, du pied au bas, en points.
    pub header: f32,
    pub footer: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_numbers: Option<LineNumbers>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LineNumbers {
    /// Un numéro toutes les `count_by` lignes.
    pub count_by: u32,
    /// Premier numéro.
    pub start: u32,
    /// Écart entre le numéro et le texte, en points.
    pub distance: f32,
    /// newPage, newSection, continuous
    pub restart: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<f32>,
}

pub fn page(document_xml: &str, styles: &Styles) -> Option<Page> {
    page_in(&xml::parse(document_xml).ok()?, styles)
}

/// Comme [`page`], sur le corps déjà analysé.
pub(crate) fn page_in(doc: &roxmltree::Document, styles: &Styles) -> Option<Page> {
    let body = w_child(doc.root_element(), "body")?;
    body.children().rfind(|n| is_w(*n, "sectPr")).map(|sect| page_of(sect, styles))
}

impl Page {
    /// La largeur que ses marges laissent au texte.
    pub(crate) fn text_width(&self) -> f32 {
        self.width - self.left - self.right
    }
}

/// La page que décrit une section (`w:sectPr`).
pub(crate) fn page_of(sect: Node, styles: &Styles) -> Page {
    // Lettre US par défaut, marges de 1 po, comme Word.
    let size = w_child(sect, "pgSz");
    let mar = w_child(sect, "pgMar");
    let get = |n: Option<Node>, a: &str, d: f32| n.and_then(|n| twips(n, a)).unwrap_or(d);
    // Sans intervalle, ou s'il est nul, Word n'en montre aucun, quoi que dise le reste.
    let every = |l: &Node| w_attr(*l, "countBy").and_then(|v| v.parse().ok()).filter(|v| *v > 0);
    let line_numbers = w_child(sect, "lnNumType").and_then(|l| Some((l, every(&l)?))).map(|(l, count_by)| {
        let run = styles.line_number_run();
        LineNumbers {
            count_by,
            start: w_attr(l, "start").and_then(|v| v.parse::<u32>().ok()).unwrap_or(0) + 1,
            // « Auto », écrit 0 ou pas écrit : un quart de pouce.
            distance: twips(l, "distance").filter(|d| *d > 0.0).unwrap_or(18.0),
            restart: w_attr(l, "restart").unwrap_or("newPage").to_string(),
            font: run.font,
            size: run.size,
        }
    });
    Page {
        width: get(size, "w", 612.0),
        height: get(size, "h", 792.0),
        top: get(mar, "top", 72.0).abs(),
        right: get(mar, "right", 72.0),
        bottom: get(mar, "bottom", 72.0).abs(),
        left: get(mar, "left", 72.0) + get(mar, "gutter", 0.0),
        header: get(mar, "header", 36.0),
        footer: get(mar, "footer", 36.0),
        line_numbers,
    }
}
