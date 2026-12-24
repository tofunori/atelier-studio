//! Listes de Word : les définitions de `word/numbering.xml`, et le numéro ou
//! la puce de chaque paragraphe, comptés comme Word les compte.
//!
//! Le fichier ne dit jamais « 2.1 » : un paragraphe porte le nom de sa liste
//! et son niveau (`w:numPr`), ou rien du tout quand c'est son style qui
//! numérote (titres 1, 1.1, 1.1.1). C'est à celui qui affiche de compter.
//!
//! Les règles de comptage (départ forcé par une liste, niveaux du dessus
//! comptés d'office, reprise des niveaux du dessous) suivent celles que
//! wordcraft a mesurées dans Word pour Windows (`crates/doc/src/numbering.rs`,
//! licence MIT, voir `LICENCES-TIERCES.md`).

use crate::layout::{Run, Styles, indents, twips};
use crate::walk::{self, RevKind};
use crate::xml::{self, is_w, w_attr, w_child};
use roxmltree::Node;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// Une liste de Word a neuf niveaux.
pub(crate) const LEVELS: usize = 9;
/// Modèle de numéro (`%1.%2.`) : Word le tient court ; un fichier abîmé
/// n'en fait pas une page.
const MAX_TEXT: usize = 64;
const MAX_LABEL: usize = 256;

/// Un format du menu des listes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ListFormat {
    /// Le niveau du paragraphe, numéroté : `1.`, `a.`, `i.`.
    Decimal,
    Letter,
    Roman,
    /// Le niveau du paragraphe, à puce : `•`, `○`, `▪`, `–`.
    Disc,
    Circle,
    Square,
    Dash,
    /// Toute la liste, niveau après niveau : `1.` `a.` `i.` ; `1` `1.1`
    /// `1.1.1` ; `•` `–` `•`.
    Outline,
    Legal,
    Mixed,
}

impl ListFormat {
    /// Règle-t-il tous les niveaux de la liste ?
    pub(crate) fn whole(self) -> bool {
        matches!(self, ListFormat::Outline | ListFormat::Legal | ListFormat::Mixed)
    }

    pub(crate) fn bullet(self) -> bool {
        matches!(self, ListFormat::Disc | ListFormat::Circle | ListFormat::Square | ListFormat::Dash | ListFormat::Mixed)
    }

    /// Le format du seul niveau `k`.
    pub(crate) fn at(self, k: usize) -> ListFormat {
        match self {
            ListFormat::Outline => [ListFormat::Decimal, ListFormat::Letter, ListFormat::Roman][k % 3],
            ListFormat::Mixed => [ListFormat::Disc, ListFormat::Dash][k % 2],
            f => f,
        }
    }

    /// Le modèle de numéro du niveau `k` ; vide pour une puce.
    pub(crate) fn text(self, k: usize) -> String {
        match self.at(k) {
            ListFormat::Legal => (1..=k + 1).map(|i| format!("%{i}")).collect::<Vec<_>>().join("."),
            f if f.bullet() => String::new(),
            _ => format!("%{}.", k + 1),
        }
    }
}

/// Numéro ou puce d'un paragraphe de liste, tel que Word le dessine.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Num {
    /// Liste (`w:numId`) et niveau, 0 pour le premier.
    pub id: u32,
    pub level: u8,
    /// Ce qui s'affiche : `1.`, `2.1`, `a)`, `•`… Vide : rien.
    pub label: String,
    /// Une puce, et non un numéro.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bullet: bool,
    /// La liste vient du style du paragraphe, pas du paragraphe lui-même.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub styled: bool,
    /// Le format du menu que suivent ce niveau, puis la liste entière, s'ils
    /// en suivent un.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<ListFormat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scheme: Option<ListFormat>,
    /// Le numéro qu'il aurait tous les suivis acceptés, ou refusés, quand ce
    /// n'est pas `label` ; vide : le paragraphe n'y est plus.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original: Option<String>,
    /// Ce qui le sépare du texte : `space` ou `nothing` (sinon une tabulation).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suffix: Option<&'static str>,
    /// De quel côté de sa place il s'écrit : `center` ou `right`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<&'static str>,
    /// Taquet propre au numéro, en points depuis le bord de la colonne.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab: Option<f32>,
    /// Sa mise en forme, là où elle n'est pas celle du paragraphe.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub b: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub i: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caps: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

/// Le `w:numPr` d'un paragraphe ou d'un style, tel qu'écrit : chaque moitié
/// peut manquer.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct NumPr {
    pub id: Option<u32>,
    pub level: Option<u8>,
}

impl NumPr {
    pub(crate) fn read(ppr: Option<Node>) -> Option<NumPr> {
        let n = w_child(ppr?, "numPr")?;
        let val = |tag: &str| int(w_child(n, tag));
        Some(NumPr { id: val("numId"), level: val("ilvl").map(|v| v.min(LEVELS as u32 - 1) as u8) })
    }
}

fn int(n: Option<Node>) -> Option<u32> {
    w_attr(n?, "val")?.trim().parse().ok()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Format {
    Bullet,
    None,
    Decimal,
    /// Zéros en tête : `01`, `001`… (nombre de chiffres).
    Padded(usize),
    UpperRoman,
    LowerRoman,
    UpperLetter,
    LowerLetter,
}

impl Format {
    fn of(level: Node) -> Format {
        // « 001, 002… » : Word l'écrit en format libre, à côté d'un format
        // simple pour les autres lecteurs.
        for n in level.descendants().filter(|n| is_w(*n, "numFmt")) {
            return match w_attr(n, "val").unwrap_or("decimal") {
                "bullet" => Format::Bullet,
                "none" => Format::None,
                "decimalZero" => Format::Padded(2),
                "upperRoman" => Format::UpperRoman,
                "lowerRoman" => Format::LowerRoman,
                "upperLetter" => Format::UpperLetter,
                "lowerLetter" => Format::LowerLetter,
                "custom" => match w_attr(n, "format").and_then(|f| f.split(',').next()).map(str::trim) {
                    Some(f) if f.len() < 10 && f.ends_with('1') && f.bytes().all(|b| b.is_ascii_digit()) => Format::Padded(f.len()),
                    _ => continue,
                },
                _ => Format::Decimal,
            };
        }
        Format::Decimal
    }

    fn show(self, n: u32) -> String {
        match self {
            Format::Bullet | Format::None => String::new(),
            Format::Padded(w) => format!("{n:0w$}"),
            Format::UpperRoman if (1..=32_767).contains(&n) => roman(n),
            Format::LowerRoman if (1..=32_767).contains(&n) => roman(n).to_ascii_lowercase(),
            // a, b… z, aa, bb… : la lettre se répète, comme dans Word.
            Format::UpperLetter if (1..=780).contains(&n) => letters(n, b'A'),
            Format::LowerLetter if (1..=780).contains(&n) => letters(n, b'a'),
            _ => n.to_string(),
        }
    }
}

/// `n` tel qu'un champ le demande, d'après ses formats (`roman`, `ALPHABETIC`…) :
/// en chiffres arabes si aucun ne dit autre chose.
pub(crate) fn numeral<'a>(n: u32, formats: impl Iterator<Item = &'a str>) -> String {
    let named = |v: &str| {
        let upper = v.starts_with(char::is_uppercase);
        match v.to_ascii_lowercase().as_str() {
            "roman" => Some(if upper { Format::UpperRoman } else { Format::LowerRoman }),
            "alphabetic" => Some(if upper { Format::UpperLetter } else { Format::LowerLetter }),
            _ => None,
        }
    };
    formats.filter_map(named).next().unwrap_or(Format::Decimal).show(n)
}

fn roman(mut n: u32) -> String {
    const STEPS: [(u32, &str); 13] =
        [(1000, "M"), (900, "CM"), (500, "D"), (400, "CD"), (100, "C"), (90, "XC"), (50, "L"), (40, "XL"), (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")];
    let mut out = String::new();
    for (v, s) in STEPS {
        while n >= v {
            out.push_str(s);
            n -= v;
        }
    }
    out
}

fn letters(n: u32, first: u8) -> String {
    let c = char::from(first + ((n - 1) % 26) as u8);
    std::iter::repeat_n(c, ((n - 1) / 26 + 1) as usize).collect()
}

/// Un niveau d'une liste.
#[derive(Clone, Debug)]
pub(crate) struct Level {
    start: u32,
    format: Format,
    /// Modèle du numéro (`%1.%2`), ou la puce, déjà en Unicode.
    text: String,
    /// Numérotation juridique : tous les niveaux en chiffres arabes.
    legal: bool,
    /// Reprise après un niveau au-dessus : absent = n'importe lequel,
    /// 0 = jamais, k = seulement après un des k premiers.
    restart: Option<usize>,
    suffix: Option<&'static str>,
    align: Option<&'static str>,
    /// Retraits gauche, droit et de première ligne, en points.
    pub indents: [Option<f32>; 3],
    tab: Option<f32>,
    run: Run,
    /// Style de paragraphe que ce niveau numérote (`Titre 2`…).
    pub style: Option<String>,
}

impl Level {
    fn read(n: Node, run_of: &dyn Fn(Option<Node>) -> Run) -> Level {
        let val = |tag: &str| w_child(n, tag).and_then(|c| w_attr(c, "val"));
        let on = |tag: &str| w_child(n, tag).is_some_and(|c| !matches!(w_attr(c, "val"), Some("0" | "false" | "off")));
        let ppr = w_child(n, "pPr");
        let format = Format::of(n);
        let mut run = run_of(w_child(n, "rPr"));
        let mut text = val("lvlText").unwrap_or("").to_string();
        if format == Format::Bullet {
            // Une puce en image : le rond plein, à défaut de l'image.
            if w_child(n, "lvlPicBulletId").is_some() {
                text = "\u{2022}".into();
                run.font = None;
            } else if let Some(t) = unicode_bullet(&text, run.font.as_deref()) {
                text = t;
                run.font = None;
            }
        }
        Level {
            start: int(w_child(n, "start")).unwrap_or(1),
            format,
            text,
            legal: on("isLgl"),
            restart: int(w_child(n, "lvlRestart")).map(|v| v as usize),
            suffix: match val("suff") {
                Some("space") => Some("space"),
                Some("nothing") => Some("nothing"),
                _ => None,
            },
            align: match val("lvlJc") {
                Some("center") => Some("center"),
                Some("right" | "end") => Some("right"),
                _ => None,
            },
            indents: ppr.map(indents).unwrap_or_default(),
            tab: ppr
                .and_then(|p| w_child(p, "tabs"))
                .and_then(|t| t.children().find(|c| is_w(*c, "tab") && w_attr(*c, "val") != Some("clear")))
                .and_then(|t| twips(t, "pos")),
            run,
            style: val("pStyle").map(str::to_string),
        }
    }

    pub(crate) fn bullet(&self) -> bool {
        self.format == Format::Bullet
    }

    /// Ce niveau, de rang `k`, est-il écrit au format `f` du menu ?
    fn follows(&self, f: ListFormat, k: usize) -> bool {
        let one_of = |signs: &[&str]| self.bullet() && signs.contains(&self.text.as_str());
        match f.at(k) {
            ListFormat::Decimal => self.format == Format::Decimal && self.text == f.text(k),
            ListFormat::Letter => self.format == Format::LowerLetter && self.text == f.text(k),
            ListFormat::Roman => self.format == Format::LowerRoman && self.text == f.text(k),
            // Avec ou sans le point final.
            ListFormat::Legal => self.format == Format::Decimal && self.text.strip_suffix('.').unwrap_or(&self.text) == f.text(k),
            ListFormat::Disc => one_of(&["\u{2022}", "\u{25CF}", "\u{00B7}"]),
            ListFormat::Circle => one_of(&["o", "\u{25CB}", "\u{25E6}"]),
            ListFormat::Square => one_of(&["\u{25AA}", "\u{25A0}"]),
            ListFormat::Dash => one_of(&["\u{2013}", "-", "\u{2212}", "\u{2014}"]),
            ListFormat::Outline | ListFormat::Mixed => false,
        }
    }
}

/// Les niveaux d'une définition (`w:abstractNum`), que plusieurs listes
/// partagent : elles comptent alors ensemble.
struct Definition {
    levels: [Option<Level>; LEVELS],
    /// La numérotation repart après chaque saut de section.
    restart_after_break: bool,
}

/// Une liste (`w:num`) : sa définition, et ce qu'elle y change.
struct List {
    definition: u32,
    /// Départ forcé d'un niveau (`w:startOverride`).
    starts: [Option<u32>; LEVELS],
    own: HashMap<usize, Level>,
}

/// Toutes les listes du document.
#[derive(Default)]
pub(crate) struct Lists {
    definitions: HashMap<u32, Definition>,
    lists: HashMap<u32, List>,
}

impl Lists {
    pub(crate) fn parse(numbering_xml: Option<&str>, run_of: &dyn Fn(Option<Node>) -> Run) -> Lists {
        let mut out = Lists::default();
        let Some(doc) = numbering_xml.and_then(|t| xml::parse(t).ok()) else { return out };
        let id = |n: Node, name: &str| w_attr(n, name).and_then(|v| v.trim().parse::<u32>().ok());
        let level = |n: Node| Some((id(n, "ilvl").map(|v| v as usize).filter(|v| *v < LEVELS)?, Level::read(n, run_of)));
        // Style de liste : la définition qui le porte, et celles qui y renvoient.
        let mut styled: HashMap<String, u32> = HashMap::new();
        let mut links: Vec<(u32, String)> = Vec::new();
        for n in doc.root_element().children().filter(|n| n.is_element()) {
            if is_w(n, "abstractNum") {
                let Some(a) = id(n, "abstractNumId").filter(|a| !out.definitions.contains_key(a)) else { continue };
                let mut levels: [Option<Level>; LEVELS] = Default::default();
                for (k, l) in n.children().filter(|c| is_w(*c, "lvl")).filter_map(level) {
                    levels[k] = Some(l);
                }
                let link = |tag: &str| w_child(n, tag).and_then(|c| w_attr(c, "val")).map(str::to_string);
                if let Some(s) = link("styleLink") {
                    styled.insert(s, a);
                }
                if let Some(s) = link("numStyleLink") {
                    links.push((a, s));
                }
                let restart_after_break = matches!(n.attribute((xml::W15, "restartNumberingAfterBreak")), Some("1" | "true" | "on"));
                out.definitions.insert(a, Definition { levels, restart_after_break });
            } else if is_w(n, "num") {
                let Some(num) = id(n, "numId").filter(|v| *v != 0 && !out.lists.contains_key(v)) else { continue };
                let Some(definition) = int(w_child(n, "abstractNumId")) else { continue };
                let mut starts = [None; LEVELS];
                let mut own = HashMap::new();
                for o in n.children().filter(|c| is_w(*c, "lvlOverride")) {
                    let Some(k) = id(o, "ilvl").map(|v| v as usize).filter(|v| *v < LEVELS) else { continue };
                    starts[k] = int(w_child(o, "startOverride"));
                    if let Some(l) = w_child(o, "lvl") {
                        own.insert(k, Level::read(l, run_of));
                    }
                }
                out.lists.insert(num, List { definition, starts, own });
            }
        }
        for (a, style) in links {
            let levels = styled.get(&style).and_then(|b| out.definitions.get(b)).map(|d| d.levels.clone());
            if let (Some(levels), Some(d)) = (levels, out.definitions.get_mut(&a))
                && d.levels.iter().all(Option::is_none)
            {
                d.levels = levels;
            }
        }
        out
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.lists.is_empty()
    }

    /// Le niveau `level` de la liste `id` : le sien, sinon celui de sa définition.
    pub(crate) fn level(&self, id: u32, level: usize) -> Option<&Level> {
        let list = self.lists.get(&id)?;
        list.own.get(&level).or_else(|| self.definitions.get(&list.definition)?.levels.get(level)?.as_ref())
    }

    /// La liste `id` suit-elle le format `f` ? À son niveau `level`, ou, pour
    /// un format de toute la liste, à ses trois premiers niveaux.
    pub(crate) fn follows(&self, id: u32, level: usize, f: ListFormat) -> bool {
        let at = |k: usize| self.level(id, k).is_some_and(|l| l.follows(f, k));
        if f.whole() { (0..3).all(at) } else { at(level) }
    }

    /// Sa définition : les listes qui la partagent comptent ensemble.
    pub(crate) fn definition(&self, id: u32) -> Option<u32> {
        self.lists.get(&id).map(|l| l.definition)
    }

    /// Recommence-t-elle au premier niveau, au lieu de continuer celles de sa
    /// définition ?
    pub(crate) fn restarts(&self, id: u32) -> bool {
        self.lists.get(&id).is_some_and(|l| l.starts[0].is_some())
    }

    /// Ces deux listes écrivent-elles leur niveau `level` de la même façon ?
    pub(crate) fn alike(&self, a: u32, b: u32, level: usize) -> bool {
        self.level(a, level).zip(self.level(b, level)).is_some_and(|(a, b)| a.format == b.format && a.text == b.text)
    }

    /// Niveau de la liste `id` qui numérote le style `style`.
    pub(crate) fn level_of(&self, id: u32, style: &str) -> Option<u8> {
        (0..LEVELS).find(|k| self.level(id, *k).is_some_and(|l| l.style.as_deref() == Some(style))).map(|k| k as u8)
    }

    /// Une liste au format `f` dès le premier niveau, et qu'aucun style ne
    /// retient, s'il y en a une.
    pub(crate) fn shared(&self, f: ListFormat) -> Option<u32> {
        self.lists.keys().copied().filter(|id| self.follows(*id, 0, f) && self.level(*id, 0).is_some_and(|l| l.style.is_none())).min()
    }
}

/// Où en est un niveau : son numéro, s'il a déjà servi, et sinon celui par
/// lequel il commencera.
#[derive(Clone, Copy, Debug, Default)]
struct Slot {
    value: u32,
    started: bool,
    first: Option<u32>,
}

/// Compteurs de toutes les listes, avancés paragraphe après paragraphe.
#[derive(Default)]
struct Count {
    /// Par définition : les listes qui la partagent comptent ensemble.
    slots: HashMap<u32, [Slot; LEVELS]>,
    /// (liste, niveau) déjà rencontrés : un départ forcé ne sert qu'une fois.
    seen: HashSet<(u32, usize)>,
}

impl Lists {
    /// Ce qu'écrit cette liste devant son premier élément, au niveau `level`.
    pub(crate) fn first_label(&self, id: u32, level: usize) -> Option<String> {
        Count::default().next(self, id, level).filter(|l| !l.trim().is_empty())
    }
}

impl Count {
    /// Compte un paragraphe de la liste `id` au niveau `level`, et rend son numéro.
    fn next(&mut self, lists: &Lists, id: u32, level: usize) -> Option<String> {
        let list = lists.lists.get(&id)?;
        let def = lists.level(id, level)?;
        let definition = lists.definitions.get(&list.definition)?;
        // Un niveau que rien n'a fait reprendre compte depuis le départ de la
        // définition, même si la liste a le sien.
        let start = |k: usize| definition.levels[k].as_ref().or_else(|| lists.level(id, k)).map_or(1, |l| l.start);
        let slots = self.slots.entry(list.definition).or_default();
        // Départ forcé : à la première rencontre de ce niveau dans cette
        // liste, et pour ce seul niveau. Les compteurs sont communs aux listes
        // de la définition ; tout reprendre renuméroterait les autres.
        if self.seen.insert((id, level))
            && let Some(first) = list.starts[level]
        {
            slots[level] = Slot { first: Some(first), ..Slot::default() };
        }
        // Un niveau au-dessus qui n'a pas encore servi prend ici son premier
        // numéro : après 1.1 et 1.2 sans titre 1, le titre 1 suivant est le 2.
        for (k, slot) in slots.iter_mut().enumerate().take(level).filter(|(_, s)| !s.started) {
            let forced = if self.seen.insert((id, k)) { list.starts[k] } else { None };
            *slot = Slot { value: forced.or(slot.first).unwrap_or_else(|| start(k)), started: true, first: None };
        }
        let slot = &mut slots[level];
        let value = if slot.started { slot.value.saturating_add(1) } else { slot.first.unwrap_or_else(|| start(level)) };
        *slot = Slot { value, started: true, first: None };
        // Les niveaux du dessous reprennent, sauf s'ils ne reprennent jamais,
        // ou seulement après un niveau plus haut que celui-ci.
        for (k, slot) in slots.iter_mut().enumerate().skip(level + 1) {
            let own = lists.level(id, k);
            if own.and_then(|l| l.restart).is_none_or(|after| level < after) {
                *slot = Slot { first: list.starts[k].or_else(|| own.map(|l| l.start)), ..Slot::default() };
            }
        }
        Some(if def.bullet() { def.text.clone() } else { label(lists, id, def, slots) })
    }

    fn section_break(&mut self, lists: &Lists) {
        self.slots.retain(|d, _| !lists.definitions.get(d).is_some_and(|d| d.restart_after_break));
    }
}

/// Remplit le modèle d'un numéro : `%1.%2` → `2.1`.
fn label(lists: &Lists, id: u32, def: &Level, slots: &[Slot; LEVELS]) -> String {
    let mut out = String::new();
    let mut chars = def.text.chars().take(MAX_TEXT).peekable();
    while let Some(c) = chars.next() {
        let place = if c == '%' { chars.peek().and_then(|d| d.to_digit(10)).filter(|d| *d > 0).map(|d| d as usize - 1) } else { None };
        let Some(k) = place else {
            out.push(c);
            continue;
        };
        chars.next();
        let level = lists.level(id, k);
        let format = match level.map_or(Format::Decimal, |l| l.format) {
            f @ (Format::Padded(_) | Format::None) => f,
            _ if def.legal => Format::Decimal,
            f => f,
        };
        let value = if slots[k].started { slots[k].value } else { level.map_or(1, |l| l.start) };
        out.push_str(&format.show(value));
        if out.len() > MAX_LABEL {
            break;
        }
    }
    out
}

/// Numérotation d'une partie du document (corps, notes, en-tête), avancée
/// paragraphe après paragraphe dans l'ordre de lecture. Trois comptes : la
/// page avec ses suivis, où Word numérote aussi ce qui est barré, puis la
/// page une fois tout accepté, ou tout refusé.
#[derive(Default)]
pub(crate) struct Numbers {
    shown: Count,
    read: Count,
    original: Count,
}

impl Numbers {
    /// Numéro du paragraphe `p`, le suivant de sa partie.
    pub(crate) fn next(&mut self, styles: &Styles, p: Node) -> Option<Num> {
        let lists = &styles.lists;
        if lists.is_empty() {
            return None;
        }
        let ppr = w_child(p, "pPr");
        let num = styles.numbering(p).and_then(|(id, level)| {
            let k = level as usize;
            let label = self.shown.next(lists, id, k)?;
            let rev = walk::mark_rev(p).map(|(kind, _, _)| kind);
            let other = |count: &mut Count, gone: bool| {
                let l = if gone { String::new() } else { count.next(lists, id, k).unwrap_or_default() };
                (l != label).then_some(l)
            };
            let read = other(&mut self.read, rev.is_some_and(RevKind::removes));
            let original = other(&mut self.original, rev.is_some_and(|r| !r.removes()));
            let def = lists.level(id, k)?;
            let first = |all: &[ListFormat]| all.iter().copied().find(|f| lists.follows(id, k, *f));
            use ListFormat::{Circle, Dash, Decimal, Disc, Legal, Letter, Mixed, Outline, Roman, Square};
            // Le numéro prend la mise en forme de la marque ¶, puis celle de son niveau.
            let mut run = styles.mark_run(ppr);
            run.over(&def.run);
            Some(Num {
                id,
                level,
                label,
                bullet: def.bullet(),
                styled: NumPr::read(ppr).and_then(|n| n.id).is_none(),
                format: first(&[Decimal, Letter, Roman, Disc, Circle, Square, Dash]),
                scheme: first(&[Outline, Legal, Mixed]),
                read,
                original,
                suffix: def.suffix,
                align: def.align,
                tab: def.tab,
                b: run.b,
                i: run.i,
                caps: run.caps,
                size: run.size,
                color: run.ink(),
                font: run.font,
            })
        });
        if ppr.is_some_and(|n| w_child(n, "sectPr").is_some()) {
            for c in [&mut self.shown, &mut self.read, &mut self.original] {
                c.section_break(lists);
            }
        }
        num
    }
}

/// Puce écrite avec une police de symboles : le signe Unicode de même forme.
/// Le texte brut, lu sans sa police, serait « § », « Ø » ou une case vide.
/// `None` : la puce se lit telle quelle, dans sa police.
fn unicode_bullet(text: &str, font: Option<&str>) -> Option<String> {
    let table: &[(u32, char)] = match font {
        Some("Symbol") => SYMBOL,
        Some("Wingdings") => WINGDINGS,
        Some("Wingdings 2") => WINGDINGS_2,
        Some("Wingdings 3" | "Webdings" | "Marlett" | "ZapfDingbats" | "Monotype Sorts") => &[],
        // Zone privée sans sa police : les puces de Symbol y sont.
        _ if text.chars().any(|c| ('\u{F000}'..='\u{F0FF}').contains(&c)) => SYMBOL,
        _ => return None,
    };
    let sign = |c: char| {
        let code = c as u32;
        let code = if (0xF000..=0xF0FF).contains(&code) { code - 0xF000 } else { code };
        if code == 0x20 { ' ' } else { table.iter().find(|(k, _)| *k == code).map_or('\u{2022}', |(_, u)| *u) }
    };
    Some(text.chars().map(sign).collect())
}

const SYMBOL: &[(u32, char)] = &[
    (0x2A, '\u{2217}'), (0x2D, '\u{2212}'), (0xA7, '\u{2663}'), (0xA8, '\u{2666}'), (0xA9, '\u{2665}'), (0xAA, '\u{2660}'), (0xAE, '\u{2192}'), (0xB0, '\u{00B0}'), (0xB7, '\u{2022}'), (0xD7, '\u{22C5}'),
    (0xDE, '\u{21D2}'), (0xE0, '\u{25CA}'),
];
const WINGDINGS: &[(u32, char)] = &[
    (0x46, '\u{261E}'), (0x6C, '\u{25CF}'), (0x6D, '\u{274D}'), (0x6E, '\u{25A0}'), (0x6F, '\u{25A1}'), (0x71, '\u{2751}'), (0x72, '\u{2752}'), (0x73, '\u{2B27}'), (0x74, '\u{29EB}'), (0x75, '\u{25C6}'),
    (0x76, '\u{2756}'), (0x77, '\u{2B25}'), (0x9E, '\u{00B7}'), (0x9F, '\u{2022}'), (0xA1, '\u{25CB}'), (0xA4, '\u{25C9}'), (0xA7, '\u{25AA}'), (0xA8, '\u{25FB}'), (0xAA, '\u{2726}'), (0xAB, '\u{2605}'),
    (0xD8, '\u{27A2}'), (0xDC, '\u{27B2}'), (0xE0, '\u{2192}'), (0xE8, '\u{2794}'), (0xF0, '\u{21E8}'), (0xFB, '\u{2717}'), (0xFC, '\u{2713}'), (0xFD, '\u{2612}'), (0xFE, '\u{2611}'),
];
const WINGDINGS_2: &[(u32, char)] = &[(0x4F, '\u{2717}'), (0x50, '\u{2713}'), (0x52, '\u{2611}'), (0x53, '\u{2612}'), (0x97, '\u{25CF}'), (0xA2, '\u{25AA}'), (0xA3, '\u{25FB}')];
