//! Parcours du corps du document : paragraphes dans l'ordre de lecture,
//! puis leur contenu en « morceaux » (texte, champ, objet) avec leur suivi,
//! leurs commentaires actifs et, pour le texte simple hors suivi, la
//! référence au run XML qui permettra de le retoucher.

use crate::layout::Ptab;
use crate::math::{self, View};
use crate::numbered::Number;
use crate::story::Scope;
use crate::xml::{M, R, W, id_of, inner_range, is_w, start_tag, w_attr, w_child};
use roxmltree::{Document, Node, NodeId};
use std::ops::Range;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RevKind {
    Ins,
    Del,
    MoveTo,
    MoveFrom,
}

impl RevKind {
    pub fn removes(self) -> bool {
        matches!(self, RevKind::Del | RevKind::MoveFrom)
    }
    pub fn name(self) -> &'static str {
        match self {
            RevKind::Ins => "ins",
            RevKind::Del => "del",
            RevKind::MoveTo => "moveTo",
            RevKind::MoveFrom => "moveFrom",
        }
    }
    pub(crate) fn of(node: Node) -> Option<Self> {
        if node.tag_name().namespace() != Some(W) {
            return None;
        }
        match node.tag_name().name() {
            "ins" => Some(RevKind::Ins),
            "del" => Some(RevKind::Del),
            "moveTo" => Some(RevKind::MoveTo),
            "moveFrom" => Some(RevKind::MoveFrom),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Fmt {
    /// Gras, italique, souligné : mis, retirés (`w:val="0"`), ou non dits.
    pub b: Option<bool>,
    pub i: Option<bool>,
    pub u: Option<bool>,
    pub strike: bool,
    pub sup: bool,
    pub sub: bool,
    pub font: Option<String>,
    /// Taille en demi-points (`w:sz`).
    pub size: Option<u32>,
    /// Surlignage de Word (`yellow`, `green`, `cyan`, `magenta`…).
    pub highlight: Option<String>,
    /// Couleur `RRGGBB`, ou `auto`.
    pub color: Option<String>,
    /// Crénage à partir de cette taille, en demi-points (0 : jamais) ;
    /// ligatures ; espacement des caractères, en vingtièmes de point.
    pub kern: Option<u32>,
    pub liga: Option<bool>,
    pub spacing: Option<i32>,
    /// Style de caractère (`w:rStyle`).
    pub style: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Kind {
    Text,
    Tab,
    Break,
    /// Résultat affiché d'un champ (citation Zotero, renvoi…) : intouchable.
    Field(String),
    /// Image, équation, objet incorporé, appel de note : intouchable.
    Object(String),
}

#[derive(Clone, Debug)]
pub enum Tok {
    Text(String),
    Tab,
    Br,
    Cr,
    NoBreakHyphen,
    SoftHyphen,
    /// Tabulation de position (`w:ptab`) : recopiée telle quelle, jamais
    /// changée en tabulation ordinaire quand le run est découpé.
    Ptab(String),
}

impl Tok {
    pub fn text(&self) -> String {
        match self {
            Tok::Text(s) => s.clone(),
            Tok::Tab | Tok::Ptab(_) => "\t".into(),
            Tok::Br | Tok::Cr => "\n".into(),
            Tok::NoBreakHyphen => "\u{2011}".into(),
            Tok::SoftHyphen => String::new(),
        }
    }
}

/// Run « simple » (propriétés + texte, tabulations, sauts de ligne) hors de
/// tout suivi et de tout champ : le seul qu'on sache découper sans risque.
#[derive(Clone, Debug)]
pub struct RunInfo {
    pub range: Range<usize>,
    pub start_tag: String,
    pub rpr: String,
    pub toks: Vec<Tok>,
    /// Run d'une insertion en suivi (id, auteur) : son auteur la modifie
    /// sans nouveau suivi ; un autre y ajoute ou y efface en suivi signé
    /// de son nom, comme dans Word.
    pub ins: Option<(u32, String)>,
    /// Balise ouvrante du `w:ins` quand il est le parent direct du run :
    /// sert à couper l'insertion d'un autre pour y glisser la sienne.
    pub ins_tag: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Piece {
    pub text: String,
    pub kind: Kind,
    /// Suivi le plus intérieur qui enveloppe le morceau.
    pub rev: Option<(RevKind, u32)>,
    /// Barré après avoir été ajouté en suivi : le suivi de cet ajout. Le
    /// morceau n'a jamais été dans l'original.
    pub added: Option<u32>,
    pub fmt: Fmt,
    pub comments: Vec<u32>,
    /// (indice dans `Inline::runs`, indice du jeton) si retouchable.
    pub run: Option<(usize, usize)>,
    /// Position de l'enfant direct du paragraphe qui contient le morceau.
    pub top: Range<usize>,
    /// Objet ou champ entier, supprimable d'un bloc (figure, appel de note,
    /// citation, équation) : sa position dans le XML.
    pub unit: Option<Range<usize>>,
    /// Objet ou champ ajouté en suivi : auteur de l'insertion qui l'enveloppe.
    /// Son auteur l'efface sans trace ; un autre doit refuser l'ajout.
    pub unit_ins: Option<String>,
    /// Image : relation vers le fichier, taille affichée.
    pub media: Option<Media>,
    pub math: Option<Formula>,
    /// Saut de page (ou de colonne) forcé : `w:br w:type="page"`.
    pub page_break: bool,
    /// Tabulation de position : où elle va.
    pub ptab: Option<Ptab>,
    /// Résultat d'une citation Zotero : son `citationID`.
    pub cite: Option<String>,
    /// Résultat d'un numéro ou d'un renvoi : le code du champ (`SEQ Figure`).
    pub code: Option<String>,
    /// Équation retouchée en suivi à l'intérieur : les marques de cette
    /// version (identifiant, texte touché), `rev` étant la première.
    pub inner_revs: Vec<(u32, String)>,
    /// Figure sans `unit` : ce qui la retient (pour la remplacer ou dire
    /// pourquoi on ne peut pas).
    pub lock: Option<Lock>,
    /// Le lien qui l'enveloppe.
    pub link: Option<Link>,
}

/// Une équation du texte. Retouchée en suivi à l'intérieur, elle donne deux
/// morceaux, l'ancienne version barrée puis la nouvelle.
#[derive(Clone, Debug, PartialEq)]
pub struct Formula {
    pub latex: String,
    /// Centrée sur sa ligne (`m:oMathPara`).
    pub display: bool,
    /// Sa place dans le XML.
    pub at: Range<usize>,
    /// Son numéro, contre la marge.
    pub number: Option<Number>,
}

/// Un lien : un `w:hyperlink`, ou un champ `HYPERLINK` (Word en fait un quand
/// le lien est posé en suivi).
#[derive(Clone, Debug, PartialEq)]
pub struct Link {
    /// Le `w:hyperlink` dans le XML ; `None` pour un champ.
    pub at: Option<Range<usize>>,
    /// Relation qui porte l'adresse (`r:id`).
    pub rel: Option<String>,
    /// Signet du document (`w:anchor`), ou adresse écrite dans le champ.
    pub to: Option<String>,
}

/// Ce qui empêche d'effacer une figure d'un bloc.
#[derive(Clone, Debug, PartialEq)]
pub enum Lock {
    /// Le run de la figure porte aussi du texte, une tabulation, un appel de
    /// commentaire… : à isoler dans son propre run (même mise en forme).
    Shared { run: Range<usize>, object: Range<usize> },
    /// Dans un champ Word (INCLUDEPICTURE…) : son type.
    Field(String),
    /// Dans un suivi (ajout d'un autre, déplacement) : son genre et son id.
    Rev(RevKind, u32),
    /// Dans un contrôle de contenu, une balise active ou du XML personnalisé.
    Control,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Media {
    /// `r:embed` (ou `r:id` d'une image VML).
    pub rel: String,
    /// Taille en EMU (914 400 par pouce).
    pub cx: u64,
    pub cy: u64,
    pub descr: String,
    /// Recadrage de Word (`a:srcRect`) : fractions retirées à gauche, en
    /// haut, à droite et en bas.
    pub crop: Option<[f64; 4]>,
    /// Graphique d'Excel (`c:chart`) plutôt qu'une image.
    pub chart: bool,
    /// Hors du fil du texte ([`crate::float`]) : sa place parmi les mots ne dit
    /// plus que le paragraphe où elle s'ancre.
    pub floats: bool,
    /// Le `w:drawing`, `w:pict` ou `w:object` qui la porte, et sa position dans
    /// le XML.
    pub node: NodeId,
    pub at: Range<usize>,
}

#[derive(Default)]
pub struct Inline {
    pub pieces: Vec<Piece>,
    pub runs: Vec<RunInfo>,
    /// Commentaires dont l'appel (commentReference) est dans ce paragraphe.
    pub comment_refs: Vec<u32>,
    /// Commentaires ouverts dans ce paragraphe.
    pub comment_starts: Vec<u32>,
    /// Zones de texte et formes dessinées ancrées dans ce paragraphe.
    pub drawings: Vec<Drawing>,
}

/// Dessin (zone de texte, forme, groupe) rencontré dans un run : lu ensuite
/// par [`crate::shapes`].
pub struct Drawing {
    /// Le `mc:AlternateContent`, `w:drawing` ou `w:pict` qui le porte.
    pub node: roxmltree::NodeId,
    /// Morceau devant lequel il est ancré (`pieces.len()` : en fin de paragraphe).
    pub piece: usize,
    /// Le dessin a son propre morceau (`w:drawing` ou `w:pict` nu) : c'est `piece`.
    pub own: bool,
    /// Dans une suppression en suivi.
    pub removed: bool,
}

struct FieldFrame {
    instr: String,
    in_result: bool,
    kind: String,
    /// Run `begin` : début du champ, son parent, et le premier morceau du
    /// paragraphe produit par le champ (pour le supprimer d'un bloc).
    begin: usize,
    parent: Option<roxmltree::NodeId>,
    first_piece: usize,
    clean: bool,
    /// Citation Zotero : son `citationID`.
    cite: Option<String>,
    /// Champ `HYPERLINK` : son adresse.
    link: Option<Link>,
}

/// État qui traverse les paragraphes : commentaires ouverts, champs ouverts
/// (une bibliographie Zotero couvre plusieurs paragraphes).
#[derive(Default)]
pub struct State {
    comments: Vec<u32>,
    fields: Vec<FieldFrame>,
}

impl State {
    /// Un champ ouvert plus haut court-il encore ?
    pub(crate) fn in_field(&self) -> bool {
        !self.fields.is_empty()
    }
}

pub struct ParaRef<'a, 'i> {
    pub node: Node<'a, 'i>,
    /// (tableau, ligne, cellule) pour un paragraphe de cellule.
    pub cell: Option<(u32, u32, u32)>,
}

/// Paragraphes d'une histoire (corps, note, en-tête…) dans l'ordre de
/// lecture (cellules comprises, zones de texte des dessins exclues).
pub(crate) fn paragraphs_in<'a, 'i>(doc: &'a Document<'i>, scope: &Scope) -> Vec<ParaRef<'a, 'i>> {
    blocks_in(doc, scope).0
}

/// Les paragraphes d'une histoire, et ses tableaux au rang que leur donne
/// [`ParaRef::cell`] ; ceux d'une cellule comptent aussi.
#[allow(clippy::type_complexity)]
pub(crate) fn blocks_in<'a, 'i>(doc: &'a Document<'i>, scope: &Scope) -> (Vec<ParaRef<'a, 'i>>, Vec<Node<'a, 'i>>) {
    let (mut paras, mut tables) = (Vec::new(), Vec::new());
    if let Some(c) = crate::story::container(doc, scope) {
        blocks(c, None, &mut tables, &mut paras);
    }
    (paras, tables)
}

fn blocks<'a, 'i>(parent: Node<'a, 'i>, cell: Option<(u32, u32, u32)>, tables: &mut Vec<Node<'a, 'i>>, out: &mut Vec<ParaRef<'a, 'i>>) {
    for child in parent.children().filter(|n| n.is_element()) {
        if is_w(child, "p") {
            out.push(ParaRef { node: child, cell });
        } else if is_w(child, "tbl") {
            let t = tables.len() as u32;
            tables.push(child);
            for (r, tr) in rows(child).into_iter().enumerate() {
                for (c, tc) in cells(tr).into_iter().enumerate() {
                    let here = cell.unwrap_or((t, r as u32, c as u32));
                    blocks(tc, Some(here), tables, out);
                }
            }
        } else if is_w(child, "sdt") {
            if let Some(content) = w_child(child, "sdtContent") {
                blocks(content, cell, tables, out);
            }
        } else if is_w(child, "customXml") {
            blocks(child, cell, tables, out);
        }
    }
}

/// Rangées d'un tableau, celles d'un contrôle de contenu comprises.
pub(crate) fn rows<'a, 'i>(tbl: Node<'a, 'i>) -> Vec<Node<'a, 'i>> {
    held(tbl, "tr")
}

/// Cellules d'une rangée, celles d'un contrôle de contenu comprises.
pub(crate) fn cells<'a, 'i>(tr: Node<'a, 'i>) -> Vec<Node<'a, 'i>> {
    held(tr, "tc")
}

fn held<'a, 'i>(parent: Node<'a, 'i>, name: &str) -> Vec<Node<'a, 'i>> {
    let mut out = Vec::new();
    for child in parent.children().filter(|n| n.is_element()) {
        if is_w(child, name) {
            out.push(child);
        } else if is_w(child, "customXml") {
            out.extend(held(child, name));
        } else if let Some(content) = w_child(child, "sdtContent").filter(|_| is_w(child, "sdt")) {
            out.extend(held(content, name));
        }
    }
    out
}

pub fn fmt_of(rpr: Option<Node>) -> Fmt {
    let mut f = Fmt::default();
    let Some(rpr) = rpr else { return f };
    let on = |name: &str| crate::layout::on(w_child(rpr, name));
    f.b = on("b");
    f.i = on("i");
    f.u = on("u");
    f.strike = on("strike") == Some(true) || on("dstrike") == Some(true);
    f.color = crate::layout::color_of(rpr);
    f.kern = crate::layout::kern_of(rpr);
    f.liga = crate::layout::liga_of(rpr);
    f.spacing = crate::layout::spacing_of(rpr);
    f.font = w_child(rpr, "rFonts").and_then(|n| w_attr(n, "ascii").or(w_attr(n, "hAnsi"))).map(str::to_string);
    f.style = w_child(rpr, "rStyle").and_then(|n| w_attr(n, "val")).map(str::to_string);
    f.highlight = w_child(rpr, "highlight").and_then(|n| w_attr(n, "val")).filter(|v| *v != "none").map(str::to_string);
    f.size = w_child(rpr, "sz").and_then(|n| w_attr(n, "val")).and_then(|v| v.parse().ok());
    if let Some(v) = w_child(rpr, "vertAlign").and_then(|n| w_attr(n, "val")) {
        f.sup = v == "superscript";
        f.sub = v == "subscript";
    }
    f
}

fn classify_field(instr: &str) -> String {
    let t = instr.trim();
    if t.contains("ZOTERO_") || t.contains("CSL_CITATION") {
        return if t.contains("BIBL") { "zotero-bibliographie".into() } else { "zotero".into() };
    }
    if t.contains("ADDIN EN.CITE") {
        return "endnote".into();
    }
    t.split_whitespace().next().unwrap_or("champ").to_lowercase()
}

/// Un champ qui montre un numéro, ou qui en cite un.
fn counts(kind: &str) -> bool {
    ["seq", "styleref", "ref", "pageref"].contains(&kind)
}

struct Ctx<'s> {
    src: &'s str,
    revs: Vec<(RevKind, u32)>,
    rev_authors: Vec<String>,
    simple_field: Option<String>,
    top: Range<usize>,
    /// Le run est-il dans un conteneur où on accepte de le découper ?
    editable_parent: bool,
    link: Option<Link>,
}

/// Parcourt le contenu d'un paragraphe.
pub fn inline(src: &str, p: Node, state: &mut State) -> Inline {
    let mut out = Inline::default();
    let mut ctx = Ctx { src, revs: Vec::new(), rev_authors: Vec::new(), simple_field: None, top: 0..0, editable_parent: true, link: None };
    for mark in marks_before(p) {
        visit(mark, &mut ctx, state, &mut out);
    }
    for child in p.children().filter(|n| n.is_element()) {
        ctx.top = child.range();
        visit(child, &mut ctx, state, &mut out);
    }
    out
}

/// Bornes de commentaire posées entre le paragraphe d'avant et `p` : Word en
/// met entre deux blocs, et un tableau supprimé y laisse les siennes. Sans
/// elles, un commentaire fini là courrait jusqu'au bout du document.
fn marks_before<'a, 'i>(p: Node<'a, 'i>) -> Vec<Node<'a, 'i>> {
    let doc = p.document();
    let mut out: Vec<Node> = (0..p.id().get())
        .rev()
        .filter_map(|k| doc.get_node(NodeId::new(k)))
        .take_while(|n| !n.ancestors().any(|a| is_w(a, "p")))
        .filter(|n| is_w(*n, "commentRangeStart") || is_w(*n, "commentRangeEnd"))
        .collect();
    out.reverse();
    out
}

fn visit(node: Node, ctx: &mut Ctx, state: &mut State, out: &mut Inline) {
    let ns = node.tag_name().namespace();
    let name = node.tag_name().name();
    if ns == Some(M) && (name == "oMath" || name == "oMathPara") {
        let src = ctx.src;
        // Ce qu'elle est dans une version : sa formule, et le code qui compte son numéro.
        let formula = |view: View| {
            let number = math::seen(view, || Number::read(src, node));
            let code = number.as_ref().and_then(|n| n.code.clone());
            let latex = math::to_latex_view(node, if view == View::Before { view } else { View::Now });
            (Some(Formula { latex, display: name == "oMathPara", at: node.range(), number }), code)
        };
        let inner = if ctx.revs.is_empty() { math::inner_revisions(node) } else { Vec::new() };
        if !inner.is_empty() {
            // Retouchée en suivi à l'intérieur (comme Word le note) : l'ancienne
            // version barrée, puis la nouvelle ajoutée, chacune avec ses marques.
            // Neuve, ou effacée en entier, elle n'en a qu'une, qui les porte toutes.
            let mut shown = [(View::Before, RevKind::Del), (View::Now, RevKind::Ins)].map(|(v, kind)| (v, kind, math::text_view(node, v))).to_vec();
            if let Some(empty) = shown.iter().position(|(_, _, text)| text.is_empty()) {
                shown.remove(empty);
            }
            let both = shown.len() == 2;
            for (view, kind, text) in shown {
                let mine: Vec<(u32, String)> = inner.iter().filter(|r| !both || r.kind == kind.name()).map(|r| (r.id, r.text.clone())).collect();
                push(ctx, state, out, text, Kind::Object("équation".into()), Fmt::default(), None);
                let last = out.pieces.last_mut().expect("morceau poussé");
                (last.math, last.code) = formula(view);
                // Sans marque de ce genre, la version porte la première de toutes.
                last.rev = Some((kind, mine.first().map_or(inner[0].id, |(id, _)| *id)));
                last.inner_revs = mine;
                // Elle s'efface d'un bloc comme une autre, ses suivis avec elle.
                if view == View::Now && ctx.top == node.range() {
                    last.unit = Some(node.range());
                }
            }
            return;
        }
        push(ctx, state, out, math::text_view(node, View::Both), Kind::Object("équation".into()), Fmt::default(), None);
        if let Some(last) = out.pieces.last_mut() {
            (last.math, last.code) = formula(View::Both);
            if ctx.revs.is_empty() && ctx.top == node.range() {
                last.unit = Some(node.range());
            } else if ctx.revs.len() == 1 && ctx.revs[0].0 == RevKind::Ins {
                // Ajoutée en suivi (une correction en LaTeX, un collage) : seule
                // dans son w:ins, l'insertion entière part avec elle ; sinon
                // elle seule.
                if let Some(w) = node.parent().filter(|w| is_w(*w, "ins") && w.range() == ctx.top) {
                    let alone = w.children().filter(|n| n.is_element()).count() == 1;
                    last.unit = Some(if alone { w.range() } else { node.range() });
                    last.unit_ins = Some(ctx.rev_authors[0].clone());
                }
            }
        }
        return;
    }
    if ns != Some(W) {
        // mc:AlternateContent et autres extensions : rien de lisible ici.
        return;
    }
    if let Some(kind) = RevKind::of(node) {
        ctx.revs.push((kind, id_of(node).unwrap_or(0)));
        ctx.rev_authors.push(w_attr(node, "author").unwrap_or("").to_string());
        for c in node.children().filter(|n| n.is_element()) {
            visit(c, ctx, state, out);
        }
        ctx.revs.pop();
        ctx.rev_authors.pop();
        return;
    }
    match name {
        "r" => run(node, ctx, state, out),
        "hyperlink" | "smartTag" | "customXml" | "dir" | "bdo" => {
            let keep = (ctx.editable_parent, ctx.link.clone());
            ctx.editable_parent = keep.0 && name == "hyperlink";
            if name == "hyperlink" {
                ctx.link = Some(Link { at: Some(node.range()), rel: node.attribute((R, "id")).map(str::to_string), to: w_attr(node, "anchor").map(str::to_string) });
            }
            for c in node.children().filter(|n| n.is_element()) {
                visit(c, ctx, state, out);
            }
            (ctx.editable_parent, ctx.link) = keep;
        }
        "sdt" => {
            if let Some(content) = w_child(node, "sdtContent") {
                let keep = ctx.editable_parent;
                ctx.editable_parent = false;
                for c in content.children().filter(|n| n.is_element()) {
                    visit(c, ctx, state, out);
                }
                ctx.editable_parent = keep;
            }
        }
        "fldSimple" => {
            let prev = ctx.simple_field.replace(classify_field(w_attr(node, "instr").unwrap_or("")));
            let first = out.pieces.len();
            for c in node.children().filter(|n| n.is_element()) {
                visit(c, ctx, state, out);
            }
            if counts(ctx.simple_field.as_deref().unwrap_or_default()) {
                out.pieces[first..].iter_mut().for_each(|p| p.code = w_attr(node, "instr").map(str::to_string));
            }
            ctx.simple_field = prev;
            if ctx.revs.is_empty() && ctx.simple_field.is_none() && state.fields.is_empty() {
                for p in &mut out.pieces[first..] {
                    p.unit = Some(node.range());
                    p.lock = None;
                }
            }
        }
        "commentRangeStart" => {
            if let Some(id) = id_of(node) {
                state.comments.push(id);
                out.comment_starts.push(id);
            }
        }
        "commentRangeEnd" => {
            if let Some(id) = id_of(node) {
                state.comments.retain(|c| *c != id);
            }
        }
        _ => {}
    }
}

fn run(r: Node, ctx: &mut Ctx, state: &mut State, out: &mut Inline) {
    let rpr = w_child(r, "rPr");
    let fmt = fmt_of(rpr);
    let mut toks = Vec::new();
    let in_ins = ctx.revs.len() == 1 && ctx.revs[0].0 == RevKind::Ins;
    let mut simple = (ctx.revs.is_empty() || in_ins) && ctx.simple_field.is_none() && state.fields.is_empty() && ctx.editable_parent;
    let mut pieces: Vec<(String, Kind, Option<usize>)> = Vec::new();
    let mut ptabs: Vec<(usize, Ptab)> = Vec::new();
    let mut media = None;
    let mut whole = false;
    // Élément de la figure dans le run (dessin, image VML, contenu alternatif).
    let mut object: Option<Range<usize>> = None;
    let mut field_unit: Option<(Range<usize>, Option<String>)> = None;
    // Dessins du run : (nœud, rang du morceau local devant lequel il est ancré, morceau à lui).
    let mut drawn: Vec<(roxmltree::NodeId, usize, bool)> = Vec::new();
    for c in r.children().filter(|n| n.is_element()) {
        let ns = c.tag_name().namespace();
        let name = c.tag_name().name();
        if ns != Some(W) {
            simple = false;
            if name == "AlternateContent" {
                // Zone de texte, forme ou groupe (dessin moderne et sa copie
                // VML) : lu par `shapes`. Une simple image rangée là (repli
                // d'un graphique récent) reste une figure ordinaire.
                let picture = if is_drawn(c) {
                    None
                } else {
                    c.children().filter(|n| n.is_element()).find_map(|branch| branch.descendants().find(|n| is_w(*n, "drawing") || is_w(*n, "pict")).and_then(media_of))
                };
                match picture {
                    Some(m) => {
                        media = Some(m);
                        object = Some(c.range());
                        pieces.push(("\u{FFFC}".into(), Kind::Object("image".into()), None));
                        // Une figure comme une autre : effacée ou remplacée d'un bloc.
                        whole = true;
                    }
                    None => drawn.push((c.id(), pieces.len(), false)),
                }
            }
            continue;
        }
        let tok = match name {
            "rPr" => continue,
            "t" | "delText" => Some(Tok::Text(c.text().unwrap_or("").to_string())),
            "tab" => Some(Tok::Tab),
            "ptab" => {
                ptabs.push((pieces.len(), Ptab::read(c)));
                Some(Tok::Ptab(ctx.src[c.range()].to_string()))
            }
            "br" => match w_attr(c, "type") {
                Some("page") | Some("column") => {
                    simple = false;
                    pieces.push(("\n".into(), Kind::Break, None));
                    None
                }
                _ => Some(Tok::Br),
            },
            "cr" => Some(Tok::Cr),
            "noBreakHyphen" => Some(Tok::NoBreakHyphen),
            "softHyphen" => Some(Tok::SoftHyphen),
            "lastRenderedPageBreak" => None,
            "fldChar" => {
                simple = false;
                match w_attr(c, "fldCharType") {
                    Some("begin") => state.fields.push(FieldFrame {
                        instr: String::new(),
                        in_result: false,
                        kind: String::new(),
                        begin: r.range().start,
                        parent: r.parent().map(|p| p.id()),
                        first_piece: out.pieces.len(),
                        clean: (ctx.revs.is_empty() || in_ins) && ctx.simple_field.is_none(),
                        cite: None,
                        link: None,
                    }),
                    Some("separate") => {
                        if let Some(f) = state.fields.last_mut() {
                            f.in_result = true;
                            f.kind = classify_field(&f.instr);
                            f.cite = crate::cite::citation_id_of(&f.instr);
                            f.link = crate::link::of_field(&f.instr);
                        }
                    }
                    Some("end") => {
                        // Son début et sa fin ont le même parent : il est tout
                        // entier dans le même ajout suivi, ou hors de tous.
                        if let Some(f) = state.fields.pop()
                            && state.fields.is_empty() && f.clean && f.parent == r.parent().map(|p| p.id()) && f.first_piece <= out.pieces.len() {
                                let whole = f.begin..r.range().end;
                                // Seul dans son ajout, il part avec lui.
                                let ins = r.parent().filter(|w| in_ins && w.first_element_child().is_some_and(|n| n.range().start == whole.start) && w.last_element_child() == Some(r));
                                let unit = ins.map_or(whole, |w| w.range());
                                let by = in_ins.then(|| ctx.rev_authors[0].clone());
                                for p in &mut out.pieces[f.first_piece..] {
                                    p.unit = Some(unit.clone());
                                    p.unit_ins.clone_from(&by);
                                    p.lock = None;
                                }
                                // Les morceaux du résultat sont poussés après ce run : voir plus bas.
                                field_unit = Some((unit, by));
                            }
                    }
                    _ => {}
                }
                None
            }
            "instrText" | "delInstrText" => {
                simple = false;
                if let Some(f) = state.fields.last_mut().filter(|f| !f.in_result) {
                    f.instr.push_str(c.text().unwrap_or(""));
                }
                None
            }
            "drawing" | "pict" | "object" => {
                simple = false;
                // Un dessin (zone de texte, groupe) n'est pas l'image qu'il contient.
                media = if is_drawn(c) { None } else { media_of(c) };
                if media.is_some() {
                    object = Some(c.range());
                }
                if media.is_none() {
                    drawn.push((c.id(), pieces.len(), true));
                }
                let label = if name == "drawing" || media.is_some() { "image" } else { "objet" };
                // Un caractère de remplacement : la figure occupe une position.
                pieces.push(("\u{FFFC}".into(), Kind::Object(label.into()), None));
                whole = true;
                None
            }
            "footnoteReference" | "endnoteReference" => {
                simple = false;
                let n = w_attr(c, "id").unwrap_or("");
                let label = if name == "footnoteReference" { "note" } else { "note de fin" };
                pieces.push((n.to_string(), Kind::Object(label.into()), None));
                whole = true;
                None
            }
            "commentReference" => {
                simple = false;
                if let Some(id) = id_of(c) {
                    out.comment_refs.push(id);
                }
                None
            }
            "sym" => {
                simple = false;
                pieces.push(("\u{FFFD}".into(), Kind::Object("symbole".into()), None));
                whole = true;
                None
            }
            _ => {
                simple = false;
                None
            }
        };
        if let Some(tok) = tok {
            let kind = match tok {
                Tok::Tab | Tok::Ptab(_) => Kind::Tab,
                Tok::Br | Tok::Cr => Kind::Break,
                _ => Kind::Text,
            };
            pieces.push((tok.text(), kind, Some(toks.len())));
            toks.push(tok);
        }
    }
    let run_idx = if simple && !toks.is_empty() {
        out.runs.push(RunInfo {
            range: r.range(),
            start_tag: start_tag(ctx.src, r).to_string(),
            rpr: rpr.map(|n| ctx.src[n.range()].to_string()).unwrap_or_default(),
            toks,
            ins: in_ins.then(|| (ctx.revs[0].1, ctx.rev_authors[0].clone())),
            ins_tag: r.parent().filter(|p| in_ins && is_w(*p, "ins")).map(|p| start_tag(ctx.src, p).to_string()),
        });
        Some(out.runs.len() - 1)
    } else {
        None
    };
    let removed = ctx.revs.last().is_some_and(|(k, _)| k.removes());
    let mut pushed = 0;
    for (local, (text, mut kind, tok)) in pieces.into_iter().enumerate() {
        for (node, _, own) in drawn.iter().filter(|(_, at, _)| *at == local) {
            out.drawings.push(Drawing { node: *node, piece: out.pieces.len(), own: *own, removed });
        }
        pushed = local + 1;
        if matches!(kind, Kind::Text | Kind::Tab | Kind::Break) {
            if let Some(f) = &ctx.simple_field {
                kind = Kind::Field(f.clone());
            } else if !state.fields.is_empty() {
                if state.fields.iter().any(|f| !f.in_result) {
                    continue; // texte d'instruction : caché
                }
                kind = Kind::Field(state.fields[0].kind.clone());
            }
        }
        let run_ref = run_idx.zip(tok);
        let forced = matches!(kind, Kind::Break) && tok.is_none();
        let cite = if matches!(kind, Kind::Field(_)) && ctx.simple_field.is_none() { state.fields.first().and_then(|f| f.cite.clone()) } else { None };
        push(ctx, state, out, text, kind, fmt.clone(), run_ref);
        let last = out.pieces.last_mut().unwrap();
        last.cite = cite;
        if ctx.simple_field.is_none() {
            last.code = state.fields.first().filter(|f| counts(&f.kind)).map(|f| f.instr.clone());
        }
        if let Some(link) = state.fields.iter().rev().find_map(|f| f.link.clone()) {
            last.link = Some(link);
        }
        last.page_break = forced;
        last.ptab = ptabs.iter().find(|(at, _)| *at == local).map(|(_, p)| p.clone());
        last.media = media.clone();
        // Objet seul dans son run, hors suivi et hors champ : supprimable.
        // La marque de saut de page que Word note au rendu (`lastRenderedPageBreak`)
        // n'occupe rien : une figure en haut de page reste seule dans son run.
        let alone = r.children().filter(|n| n.is_element() && !is_w(*n, "rPr") && !is_w(*n, "lastRenderedPageBreak")).count() == 1;
        let plain = ctx.simple_field.is_none() && state.fields.is_empty();
        if whole && alone && ctx.revs.is_empty() && plain && ctx.editable_parent {
            last.unit = Some(r.range());
        } else if whole && alone && plain && ctx.revs.len() == 1 && ctx.revs[0].0 == RevKind::Ins {
            // Seul dans son w:ins : l'insertion entière part avec lui.
            let parent = r.parent().filter(|w| is_w(*w, "ins") && w.children().filter(|n| n.is_element()).count() == 1);
            last.unit = Some(parent.map_or(r.range(), |w| w.range()));
            last.unit_ins = Some(ctx.rev_authors[0].clone());
        }
        if let Some((unit, by)) = &field_unit {
            last.unit = Some(unit.clone());
            last.unit_ins.clone_from(by);
        }
        if whole && last.unit.is_none() && last.media.is_some() {
            last.lock = Some(if let Some(f) = &ctx.simple_field {
                Lock::Field(f.clone())
            } else if let Some(f) = state.fields.first() {
                Lock::Field(if f.kind.is_empty() { classify_field(&f.instr) } else { f.kind.clone() })
            } else if let Some((k, id)) = ctx.revs.last() {
                Lock::Rev(*k, *id)
            } else if !ctx.editable_parent {
                Lock::Control
            } else {
                Lock::Shared { run: r.range(), object: object.clone().unwrap_or(r.range()) }
            });
        }
    }
    // Dessins après le dernier morceau du run.
    for (node, _, own) in drawn.iter().filter(|(_, at, _)| *at >= pushed) {
        out.drawings.push(Drawing { node: *node, piece: out.pieces.len(), own: *own, removed });
    }
}

/// Le nœud porte-t-il un dessin de formes (zone de texte, forme, groupe,
/// zone de dessin) plutôt qu'une image ?
fn is_drawn(node: Node) -> bool {
    node.descendants().any(|n| matches!(n.tag_name().name(), "wsp" | "wgp" | "wpc") && n.tag_name().namespace() != Some(W))
}

/// Image d'un dessin (DrawingML) ou d'une forme VML.
fn media_of(node: Node) -> Option<Media> {
    let rel_ns = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    let blip = node.descendants().find(|n| n.tag_name().name() == "blip").and_then(|b| b.attribute((rel_ns, "embed")));
    let vml = node.descendants().find(|n| n.tag_name().name() == "imagedata").and_then(|b| b.attribute((rel_ns, "id")));
    // Graphique d'Excel (`c:chart r:id`) : la partie se rend en SVG (crate::chart).
    let chart = node
        .descendants()
        .find(|n| n.tag_name().name() == "chart" && n.tag_name().namespace() == Some(crate::chart::NS))
        .and_then(|b| b.attribute((rel_ns, "id")));
    let is_chart = blip.is_none() && vml.is_none() && chart.is_some();
    let rel = blip.or(vml).or(chart)?.to_string();
    let (mut cx, mut cy) = (0, 0);
    if let Some(ext) = node.descendants().find(|n| n.tag_name().name() == "extent") {
        cx = ext.attribute("cx").and_then(|v| v.parse().ok()).unwrap_or(0);
        cy = ext.attribute("cy").and_then(|v| v.parse().ok()).unwrap_or(0);
    } else if let Some(style) = node.descendants().find(|n| n.tag_name().name() == "shape").and_then(|s| s.attribute("style")) {
        // VML : « width:226.8pt;height:113.4pt »
        let pt = |key: &str| style.split(';').find_map(|kv| kv.trim().strip_prefix(key)).and_then(|v| v.trim_start_matches(':').trim().strip_suffix("pt")).and_then(|v| v.parse::<f64>().ok());
        cx = pt("width").map(|v| (v * 12_700.0) as u64).unwrap_or(0);
        cy = pt("height").map(|v| (v * 12_700.0) as u64).unwrap_or(0);
    }
    let descr = node.descendants().find(|n| n.tag_name().name() == "docPr").and_then(|d| d.attribute("descr").or(d.attribute("name"))).unwrap_or("").to_string();
    let crop = node.descendants().find(|n| n.tag_name().name() == "srcRect").and_then(|r| {
        // Millièmes de pour cent (« 10700 » = 10,7 %), ou « 10.7% » en OOXML strict.
        let frac = |k: &str| r.attribute(k).and_then(|v| match v.strip_suffix('%') {
            Some(p) => p.parse::<f64>().ok().map(|p| p / 100.0),
            None => v.parse::<f64>().ok().map(|v| v / 100_000.0),
        });
        let c = [frac("l"), frac("t"), frac("r"), frac("b")].map(|v| v.unwrap_or(0.0));
        c.iter().any(|v| *v != 0.0).then_some(c)
    });
    let floats = crate::shapes::Anchor::of(node).is_some();
    Some(Media { rel, cx, cy, descr, crop, chart: is_chart, floats, node: node.id(), at: node.range() })
}

fn push(ctx: &Ctx, state: &State, out: &mut Inline, text: String, kind: Kind, fmt: Fmt, run: Option<(usize, usize)>) {
    out.pieces.push(Piece {
        text,
        kind,
        rev: ctx.revs.last().copied(),
        added: ctx.revs.last().filter(|r| r.0.removes()).and_then(|_| ctx.revs.iter().rfind(|r| !r.0.removes())).map(|r| r.1),
        fmt,
        comments: state.comments.clone(),
        run,
        top: ctx.top.clone(),
        unit: None,
        unit_ins: None,
        media: None,
        math: None,
        page_break: false,
        ptab: None,
        cite: None,
        code: None,
        inner_revs: Vec::new(),
        lock: None,
        link: ctx.link.clone(),
    });
}

/// Suivi porté par la marque de paragraphe (`w:pPr/w:rPr/w:ins|del`).
pub fn mark_rev<'a, 'i>(p: Node<'a, 'i>) -> Option<(RevKind, u32, Node<'a, 'i>)> {
    let rpr = w_child(w_child(p, "pPr")?, "rPr")?;
    rpr.children().find_map(|c| RevKind::of(c).map(|k| (k, id_of(c).unwrap_or(0), c)))
}

/// Mise en forme de la marque de paragraphe (`w:pPr/w:rPr`), en XML et sans
/// ses suivis : Word la donne à la frappe d'un paragraphe vide.
pub(crate) fn mark_rpr(src: &str, p: Node) -> String {
    w_child(p, "pPr").map(|n| plain_rpr(src, n)).unwrap_or_default()
}

/// Le `w:rPr` de `n`, un run ou les propriétés d'un paragraphe, sans ses suivis ;
/// vide s'il n'y reste rien.
pub(crate) fn plain_rpr(src: &str, n: Node) -> String {
    let Some(rpr) = w_child(n, "rPr") else { return String::new() };
    let kids: String = rpr.children().filter(|n| n.is_element() && RevKind::of(*n).is_none() && !is_w(*n, "rPrChange")).map(|n| &src[n.range()]).collect();
    if kids.is_empty() { kids } else { format!("<w:rPr>{kids}</w:rPr>") }
}

/// Contenu du paragraphe sans ses propriétés (`w:pPr`).
pub fn content_after_ppr(p: Node) -> Option<Range<usize>> {
    let inner = inner_range(p)?;
    match w_child(p, "pPr") {
        Some(ppr) => {
            let start = ppr.range().end;
            (start < inner.end).then_some(start..inner.end)
        }
        None => Some(inner),
    }
}
