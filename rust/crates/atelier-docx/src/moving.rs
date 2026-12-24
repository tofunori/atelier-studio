//! Déplacer d'un bloc une figure ou un tableau, avec sa légende.
//!
//! Hors suivi, le bloc est coupé puis collé. En suivi, on écrit ce que Word
//! écrit pour un couper-coller : l'ancienne place barrée (`w:del`, marques de
//! paragraphe et de ligne supprimées) et la nouvelle ajoutée (`w:ins`). Les
//! signets (renvois « voir figure 3 »), les commentaires et les retouches que
//! l'auteur avait en attente suivent la copie neuve. Le modèle reconnaît la
//! paire ([`Move`]) et la présente comme un seul geste, accepté ou refusé d'un
//! bloc : refusé, l'objet retrouve sa place avec ses signets.

use crate::erase::{needs_stand_in, neighbour, own_row, row_mark, rows_of};
use crate::math::{added_by, is_equation};
use crate::model::{DocModel, change_kind};
use crate::review::{self, Decision};
use crate::story::{Scope, local_index, parse_ref};
use crate::structure::{has_section, is_range_mark, marker, own_mark};
use crate::walk::{self, ParaRef, RevKind};
use crate::xml::{self, W, W14, escape_text, id_of, is_w, open_tag, w_attr, w_child, w_in};
use crate::{DOCUMENT, Docx, DocxError, Result, Signature, edit, err, figure, recount, table_move};
use roxmltree::{Node, NodeId};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashSet};
use std::ops::Range;

type Edits = Vec<(Range<usize>, String)>;

/// Ce qu'on déplace, dans les mots des messages.
#[derive(Clone, Copy)]
pub(crate) enum Thing {
    Figure,
    Table,
}

impl Thing {
    /// « la figure », « cette figure », « la » (déplacer).
    fn words(self) -> [&'static str; 3] {
        match self {
            Thing::Figure => ["la figure", "cette figure", "la"],
            Thing::Table => ["le tableau", "ce tableau", "le"],
        }
    }
}

/// Les blocs qui partent ensemble, voisins dans leur conteneur, le rang parmi eux
/// de celui qui porte l'objet, et le bloc à côté duquel ils vont.
pub(crate) struct Picked<'a, 'i> {
    pub nodes: Vec<Node<'a, 'i>>,
    pub main: usize,
    pub target: Node<'a, 'i>,
}

// ------------------------------------------------------------ écriture

/// Début d'élément `<w:nom …>` : son nom qualifié, pour le refermer.
fn tag_name(open: &str) -> String {
    open[1..].chars().take_while(|c| !c.is_whitespace() && *c != '>' && *c != '/').collect()
}

/// Remplace (ou ajoute) l'attribut `name` de `node`, écrit avec son préfixe.
pub(crate) fn attr_edit(src: &str, node: Node, name: &str, value: &str) -> Option<(Range<usize>, String)> {
    let tag = xml::start_tag(src, node);
    let base = node.range().start;
    let pat = format!("{name}=\"");
    for (i, _) in tag.match_indices(&pat) {
        if !tag[..i].ends_with(|c: char| c.is_whitespace()) {
            continue;
        }
        let from = i + pat.len();
        let to = from + tag[from..].find('"')?;
        return Some((base + from..base + to, value.to_string()));
    }
    // Absent : juste après le nom de l'élément.
    if tag.contains(&format!("{name}='")) {
        return None;
    }
    let at = 1 + tag_name(tag).len();
    Some((base + at..base + at, format!(" {name}=\"{value}\"")))
}

/// Applique à la portion `range` de `src` des retouches données en
/// positions absolues.
fn splice_within(src: &str, range: Range<usize>, edits: Edits) -> Result<String> {
    let shifted = edits.into_iter().map(|(r, t)| (r.start - range.start..r.end - range.start, t)).collect();
    xml::splice(&src[range], shifted)
}

/// Run effacé en suivi : son texte devient `w:delText` (celui d'une zone
/// de texte posée sur la figure, dans le dessin, reste tel quel).
pub(crate) fn deleted_run(src: &str, r: Node) -> String {
    let mut out = open_tag(src, r);
    for c in r.children() {
        let text = &src[c.range()];
        let (from, to) = if is_w(c, "t") {
            ("w:t", "w:delText")
        } else if is_w(c, "instrText") {
            ("w:instrText", "w:delInstrText")
        } else {
            out.push_str(text);
            continue;
        };
        let body = text.strip_prefix(&format!("<{from}")).unwrap_or(text);
        let body = body.strip_suffix(&format!("</{from}>")).map(|b| format!("{b}</{to}>")).unwrap_or_else(|| body.to_string());
        out.push_str(&format!("<{to}{body}"));
    }
    out.push_str("</w:r>");
    out
}

/// Les runs que montre un champ simple, s'il ne montre rien d'autre.
pub(crate) fn field_runs<'a, 'i>(f: Node<'a, 'i>) -> Option<Vec<Node<'a, 'i>>> {
    let kids: Vec<Node> = f.children().filter(|n| n.is_element() && !is_w(*n, "proofErr")).collect();
    kids.iter().all(|k| is_w(*k, "r")).then_some(kids)
}

/// Un champ simple n'a pas sa place dans un `w:del` ni dans un `w:ins` : il y
/// entre sous sa forme longue (début, code, séparateur, résultat, fin), la même
/// pour Word. `shown` : ses runs, tels qu'ils s'y écrivent.
pub(crate) fn long_field(src: &str, f: Node, shown: &str, del: bool) -> String {
    let rpr = w_child(f, "r").map(|r| walk::plain_rpr(src, r)).unwrap_or_default();
    let mark = |kind: &str| format!("<w:r>{rpr}<w:fldChar w:fldCharType=\"{kind}\"/></w:r>");
    let code = escape_text(w_attr(f, "instr").unwrap_or_default());
    let tag = if del { "delInstrText" } else { "instrText" };
    format!("{}<w:r>{rpr}<w:{tag} xml:space=\"preserve\">{code}</w:{tag}></w:r>{}{shown}{}", mark("begin"), mark("separate"), mark("end"))
}

/// Propriétés du paragraphe avec un suivi sur sa marque, à la place de ceux
/// que `drop` désigne.
fn ppr_with_mark(src: &str, ppr: Option<Node>, mark: &str, drop: &dyn Fn(Node) -> bool) -> String {
    let Some(ppr) = ppr else { return format!("<w:pPr><w:rPr>{mark}</w:rPr></w:pPr>") };
    let mut out = open_tag(src, ppr);
    let mut placed = false;
    for c in ppr.children().filter(|n| n.is_element() && !drop(*n)) {
        if is_w(c, "rPr") && !placed {
            out.push_str(&open_tag(src, c));
            out.push_str(mark);
            c.children().filter(|n| n.is_element() && !drop(*n)).for_each(|n| out.push_str(&src[n.range()]));
            out.push_str("</w:rPr>");
            placed = true;
            continue;
        }
        // rPr se place avant sectPr et pPrChange.
        if !placed && (is_w(c, "sectPr") || is_w(c, "pPrChange")) {
            out.push_str(&format!("<w:rPr>{mark}</w:rPr>"));
            placed = true;
        }
        out.push_str(&src[c.range()]);
    }
    if !placed {
        out.push_str(&format!("<w:rPr>{mark}</w:rPr>"));
    }
    out.push_str("</w:pPr>");
    out
}

/// Écrit la copie barrée (ancienne place) puis la copie ajoutée (nouvelle
/// place) de chaque bloc. Ce que l'auteur avait en attente dedans passe à la
/// copie ajoutée, avec ses suivis ; la copie barrée n'a que la marque du geste.
struct Copier<'a> {
    src: &'a str,
    sig: &'a Signature,
    /// La copie en cours : barrée, ou ajoutée ; d'un tableau, ou non.
    del: bool,
    table: bool,
    /// Suivis de chaque copie : texte, marques de paragraphe, lignes de
    /// tableau. Le tableau et sa légende ont chacun les leurs : ailleurs que
    /// dans Atelier, les lignes d'un tableau se lisent comme un geste à part.
    ids: [[u32; 3]; 4],
    used: [[bool; 3]; 4],
    /// Bornes de signet ou de commentaire (et appels de commentaire) qui
    /// débordent du bloc : elles restent à l'ancienne place.
    stays: &'a HashSet<NodeId>,
    /// Dernier `wp:docPr/@id` attribué : chaque dessin a le sien.
    docpr: u64,
    /// Identifiants neufs des paragraphes et des lignes de la copie ajoutée.
    fresh: std::vec::IntoIter<String>,
}

const TEXT: usize = 0;
const MARK: usize = 1;
const ROW: usize = 2;

impl Copier<'_> {
    fn kind(&self) -> &'static str {
        if self.del { "del" } else { "ins" }
    }

    /// L'identifiant du suivi `k` de la copie en cours.
    fn id(&mut self, k: usize) -> u32 {
        let set = 2 * usize::from(!self.del) + usize::from(self.table);
        self.used[set][k] = true;
        self.ids[set][k]
    }

    fn marker(&mut self, k: usize) -> String {
        marker(self.kind(), self.id(k), self.sig)
    }

    /// Les suivis posés.
    fn made(&self) -> Vec<u32> {
        self.ids.iter().flatten().zip(self.used.iter().flatten()).filter(|(_, used)| **used).map(|(id, _)| *id).collect()
    }

    fn close(&mut self, wrap: &mut String, out: &mut String) {
        if !wrap.is_empty() {
            let (kind, attrs) = (self.kind(), edit::rev_attrs(self.id(TEXT), self.sig));
            out.push_str(&format!("<w:{kind} {attrs}>{wrap}</w:{kind}>"));
            wrap.clear();
        }
    }

    /// `node` tel que le porte cette copie : les dessins et les paragraphes de
    /// la copie ajoutée ont un numéro à eux ; de la copie barrée partent les
    /// mises en forme en attente, ce qu'une équation portait en suivi, et le
    /// signet que citent les renvois à son numéro.
    fn copy(&mut self, node: Node) -> Result<String> {
        let mut edits: Edits = Vec::new();
        let mut done = 0;
        for n in node.descendants().filter(|n| n.is_element()) {
            if n.range().start < done {
                continue;
            }
            if self.del {
                let plan = match change_kind(n).as_deref() {
                    Some("format") => vec![(n.range(), String::new())],
                    Some("ins" | "del") => review::plan(self.src, n, Decision::Reject)?,
                    _ if is_w(n, "bookmarkStart") || is_w(n, "bookmarkEnd") => vec![(n.range(), String::new())],
                    _ => continue,
                };
                done = plan.iter().map(|(r, _)| r.end).max().unwrap_or(done);
                edits.extend(plan);
            } else if n.tag_name().name() == "docPr" && n.attribute("id").is_some() {
                self.docpr += 1;
                edits.extend(attr_edit(self.src, n, "id", &self.docpr.to_string()));
            } else if n.has_attribute((W14, "paraId"))
                && let Some(id) = self.fresh.next()
            {
                edits.extend(attr_edit(self.src, n, "w14:paraId", &id));
            }
        }
        splice_within(self.src, node.range(), edits)
    }

    fn run(&mut self, r: Node) -> Result<String> {
        if !self.del {
            return self.copy(r);
        }
        let format = w_in(w_child(r, "rPr"), "rPrChange").map_or("", |n| &self.src[n.range()]);
        let raw = deleted_run(self.src, r);
        Ok(if format.is_empty() { raw } else { raw.replacen(format, "", 1) })
    }

    fn children(&mut self, parent: Node, out: &mut String) -> Result<()> {
        // Voisins ajoutés ou barrés sous une seule enveloppe.
        let mut wrap = String::new();
        for c in parent.children().filter(|n| n.is_element()) {
            if is_w(c, "pPr") && is_w(parent, "p") || is_w(c, "proofErr") {
                continue;
            }
            let call = is_w(c, "r") && w_child(c, "commentReference").is_some();
            if is_w(c, "r") && !call {
                wrap.push_str(&self.run(c)?);
                continue;
            }
            if is_equation(c) && !added_by(c, &self.sig.author) {
                wrap.push_str(&self.copy(c)?);
                continue;
            }
            if is_w(c, "fldSimple")
                && let Some(runs) = field_runs(c)
            {
                let shown = runs.into_iter().map(|r| self.run(r)).collect::<Result<String>>()?;
                wrap.push_str(&long_field(self.src, c, &shown, self.del));
                continue;
            }
            if is_w(c, "del") {
                // Ce qu'il avait barré : barré du même geste à l'ancienne
                // place, toujours en attente à la nouvelle.
                if self.del {
                    for x in c.children().filter(|n| n.is_element()) {
                        wrap.push_str(&self.copy(x)?);
                    }
                } else {
                    wrap.push_str(&self.copy(c)?);
                }
                continue;
            }
            self.close(&mut wrap, out);
            if call || is_range_mark(c) {
                if self.stays.contains(&c.id()) == self.del {
                    out.push_str(&self.src[c.range()]);
                }
            } else if is_w(c, "ins") || is_equation(c) {
                // Son propre ajout encore en suivi : il part sans trace de
                // l'ancienne place et garde son suivi à la nouvelle.
                if !self.del {
                    out.push_str(&self.copy(c)?);
                }
            } else if c.has_children() && ["hyperlink", "fldSimple", "smartTag", "customXml", "dir", "bdo", "sdt", "sdtContent"].iter().any(|k| is_w(c, k)) {
                let open = open_tag(self.src, c);
                out.push_str(&open);
                self.children(c, out)?;
                out.push_str(&format!("</{}>", tag_name(&open)));
            } else {
                out.push_str(&self.src[c.range()]);
            }
        }
        self.close(&mut wrap, out);
        Ok(())
    }

    fn paragraph(&mut self, p: Node) -> Result<String> {
        let mut out = open_tag(self.src, p);
        if !self.del
            && let Some(old) = p.attribute((W14, "paraId"))
            && let Some(new) = self.fresh.next()
        {
            out = out.replacen(&format!("w14:paraId=\"{old}\""), &format!("w14:paraId=\"{new}\""), 1);
        }
        let ppr = w_child(p, "pPr");
        // Une marque qu'il avait ajoutée l'est toujours, à la nouvelle place.
        if !self.del && own_mark(p, self.sig) {
            out.push_str(ppr.map_or("", |n| &self.src[n.range()]));
        } else {
            let (mark, del) = (self.marker(MARK), self.del);
            out.push_str(&ppr_with_mark(self.src, ppr, &mark, &|n| del && (is_format(n) || RevKind::of(n).is_some())));
        }
        self.children(p, &mut out)?;
        out.push_str("</w:p>");
        Ok(out)
    }

    /// Le bloc entier, marqué : un paragraphe, ou un tableau avec ses lignes.
    fn block(&mut self, b: Node) -> Result<String> {
        if is_w(b, "p") {
            return self.paragraph(b);
        }
        let mut edits: Edits = Vec::new();
        let mut done = 0;
        let rows = rows_of(b);
        for n in b.descendants().filter(|n| n.is_element()) {
            let r = n.range();
            if r.start < done {
                continue;
            }
            if is_w(n, "p") {
                edits.push((r.clone(), self.paragraph(n)?));
                done = r.end;
            } else if is_w(n, "tr") {
                if rows.contains(&n) {
                    let mark = self.marker(ROW);
                    edits.push(row_mark(self.src, n, &mark));
                }
                if !self.del
                    && n.has_attribute((W14, "paraId"))
                    && let Some(id) = self.fresh.next()
                {
                    edits.extend(attr_edit(self.src, n, "w14:paraId", &id));
                }
            } else if (is_range_mark(n) && self.stays.contains(&n.id()) != self.del) || (self.del && is_format(n)) {
                edits.push((r.clone(), String::new()));
                done = r.end;
            }
        }
        splice_within(self.src, b.range(), edits)
    }
}

/// Une mise en forme en attente.
fn is_format(n: Node) -> bool {
    change_kind(n).as_deref() == Some("format")
}

/// Suivis portés par un bloc (zones de texte des dessins comprises).
fn revisions<'a, 'i>(b: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    b.descendants().filter(|n| n.is_element() && change_kind(*n).is_some())
}

/// Runs du paragraphe lui-même (pas ceux d'une zone de texte dessinée).
pub(crate) fn own_runs<'a, 'i>(p: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    p.descendants().filter(move |n| is_w(*n, "r") && !n.ancestors().skip(1).take_while(|a| *a != p).any(|a| is_w(a, "p") || is_w(a, "r")))
}

/// Paragraphe ajouté (`ins`) ou barré (`del`) en entier par `author`, marque
/// comprise : la date de sa marque. Un autre a pu retoucher son ajout depuis.
pub(crate) fn wholly<'a>(p: Node<'a, '_>, kind: &str, author: &str) -> Option<&'a str> {
    let mark = w_in(w_in(w_child(p, "pPr"), "rPr"), kind).filter(|n| w_attr(*n, "author") == Some(author))?;
    let marked = |r: Node| r.ancestors().skip(1).take_while(|a| *a != p).any(|a| is_w(a, kind));
    own_runs(p).filter(|r| w_child(*r, "commentReference").is_none()).all(marked).then(|| w_attr(mark, "date").unwrap_or_default())
}

/// Bloc entièrement ajouté en suivi par `sig` : il se déplace tel quel, sans
/// nouveau suivi.
pub(crate) fn own_addition(b: Node, sig: &Signature) -> bool {
    if is_w(b, "tbl") {
        return rows_of(b).iter().all(|tr| own_row(*tr, sig));
    }
    wholly(b, "ins", &sig.author).is_some() && revisions(b).all(|n| matches!(change_kind(n).as_deref(), Some("ins" | "paragraph-ins")) && w_attr(n, "author") == Some(sig.author.as_str()))
}

/// Borne de signet, de commentaire ou de plage protégée, ou appel de
/// commentaire : ce qu'elle désigne.
fn anchor<'a>(n: Node<'a, '_>) -> Option<(&'static str, &'a str)> {
    if n.tag_name().namespace() != Some(W) {
        return None;
    }
    let family = match n.tag_name().name() {
        "bookmarkStart" | "bookmarkEnd" => "bookmark",
        "commentRangeStart" | "commentRangeEnd" | "commentReference" => "comment",
        "permStart" | "permEnd" => "perm",
        _ => return None,
    };
    Some((family, w_attr(n, "id")?))
}

/// Paragraphe vide, qui garde un tableau à l'écart d'un autre ; `mark` : le
/// suivi de sa marque.
fn blank(id: Option<String>, mark: Option<&str>) -> String {
    let id = id.map(|id| format!(" w14:paraId=\"{id}\"")).unwrap_or_default();
    match mark {
        Some(mark) => format!("<w:p{id}><w:pPr><w:rPr>{mark}</w:rPr></w:pPr></w:p>"),
        None => format!("<w:p{id}/>"),
    }
}

/// Un paragraphe de [`blank`], même décidé.
pub(crate) fn is_blank(b: Node) -> bool {
    is_w(b, "p") && !b.descendants().any(|n| is_w(n, "r") || is_equation(n))
}

/// Ce qui empêche de copier ces blocs en suivi : ce qu'un autre y a en
/// attente, une ligne ajoutée ou barrée, un appel de note.
fn check(blocks: &[Node], [_, this, it]: [&str; 3], sig: &Signature) -> Result<()> {
    for b in blocks {
        let pending = |n: Node| match change_kind(n).as_deref() {
            _ if w_attr(n, "author") != Some(sig.author.as_str()) => true,
            Some("ins" | "del" | "format") => false,
            Some("paragraph-ins" | "paragraph-del") => !is_w(*b, "tbl"),
            _ => true,
        };
        if revisions(*b).any(pending) {
            return err(format!("{this} ou sa légende porte des modifications en attente : les accepter ou les refuser d'abord, ou {it} déplacer sans le suivi"));
        }
        if b.descendants().any(|n| is_w(n, "footnoteReference") || is_w(n, "endnoteReference")) {
            return err(format!("{this} ou sa légende appelle une note : {it} déplacer sans le suivi, ou dans Word"));
        }
    }
    Ok(())
}

/// Déplace les blocs que `pick` trouve autour du paragraphe `paragraph` du corps,
/// devant celui qu'il trouve au paragraphe `to` (ou juste `after` lui) ; il reçoit
/// le rang de ces deux paragraphes. Rend le nouveau rang de l'objet et les suivis
/// créés.
#[allow(clippy::too_many_arguments)]
pub(crate) fn move_blocks(docx: &mut Docx, thing: Thing, paragraph: &str, to: &str, after: bool, tracked: bool, sig: &Signature, pick: impl for<'a, 'i> FnOnce(&DocModel, &[ParaRef<'a, 'i>], usize, usize) -> Result<Picked<'a, 'i>>) -> Result<Value> {
    let words @ [the, this, it] = thing.words();
    let (from, dest) = (parse_ref(paragraph)?, parse_ref(to)?);
    if from.scope != Scope::Body || dest.scope != Scope::Body {
        return err(format!("{the} se déplace dans le corps du document ; dans une note, un en-tête ou un pied de page, {it} déplacer dans Word"));
    }
    let model = docx.model()?;
    let src = docx.part(DOCUMENT)?.unwrap_or_default();
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let paras = walk::paragraphs_in(&doc, &Scope::Body);
    let rank = |local: &str, name: &str| local_index(&paras, local).ok_or_else(|| DocxError(format!("paragraphe {name} introuvable")));
    let (from, dest) = (rank(&from.local, paragraph)?, rank(&dest.local, to)?);
    let Picked { nodes, main, target } = pick(&model, &paras, from, dest)?;
    let (first, last) = (nodes[0], nodes[nodes.len() - 1]);
    let span = first.range().start..last.range().end;
    let at = if after { target.range().end } else { target.range().start };
    let rank_at = |at: usize| paras.partition_point(|p| p.node.range().start < at);
    let (start, home, slot) = (rank_at(span.start), rank_at(nodes[main].range().start), rank_at(at));
    // Déjà là, même dit par la cellule du tableau voisin.
    if (start..=rank_at(span.end)).contains(&slot) {
        return Ok(json!({"moved": false, "paragraph": format!("p{home}"), "changes": []}));
    }
    if nodes.iter().any(|n| n.parent() != target.parent()) {
        return err(format!("{the} reste dans son conteneur (le corps du texte, ou sa cellule de tableau) : pour l'en sortir, {it} couper-coller dans Word"));
    }
    if nodes.iter().any(|n| has_section(*n)) {
        return err(format!("ce paragraphe porte un saut de section : déplacer {the} dans Word"));
    }

    // Ce qui part tel quel : tout, hors suivi ; sinon ses propres ajouts.
    let leaving: Vec<Node> = nodes.iter().copied().filter(|n| !tracked || own_addition(*n, sig)).collect();
    let copied: Vec<Node> = nodes.iter().copied().filter(|n| !leaving.contains(n)).collect();
    check(&copied, words, sig)?;

    // Signets et commentaires : ceux qui tiennent dans le bloc le suivent,
    // ceux qui en débordent restent où ils sont.
    let zones: Vec<Range<usize>> = if copied.is_empty() { vec![span] } else { nodes.iter().map(|n| n.range()).collect() };
    let inside = |n: &Node| zones.iter().any(|z| z.start <= n.range().start && n.range().end <= z.end);
    let spilled: HashSet<(&str, &str)> = doc.descendants().filter(|n| !inside(n)).filter_map(anchor).collect();
    let mut held: Vec<Node> = Vec::new();
    for n in doc.descendants().filter(|n| anchor(*n).is_some_and(|k| spilled.contains(&k)) && inside(n)) {
        // L'appel d'un commentaire est un run entier.
        held.push(if is_w(n, "commentReference") { n.parent().filter(|r| is_w(*r, "r")).unwrap_or(n) } else { n });
    }
    let stays: HashSet<NodeId> = held.iter().map(|n| n.id()).collect();

    // Une ligne vide sépare deux tableaux : à la nouvelle place, et à
    // l'ancienne si ce qui part les tenait à l'écart.
    let table = |n: Option<Node>| n.is_some_and(|n| is_w(n, "tbl"));
    let beside = |after: bool| neighbour(target, after, &|n| leaving.contains(&n));
    let lead = !after && is_w(first, "tbl") && table(beside(false));
    let tail = after && is_w(last, "tbl") && !beside(true).is_some_and(|n| is_w(n, "p"));
    let gap = leaving.last().filter(|n| needs_stand_in(**n, &leaving)).map(|n| n.range().end);

    let known = src.contains(" w14:paraId=\"");
    let count = copied.iter().flat_map(|n| n.descendants()).filter(|n| n.has_attribute((W14, "paraId"))).count();
    let mut fresh = edit::fresh_para_ids(docx, &format!("{paragraph}{}{}", src.len(), sig.date), if known { count + 2 } else { 0 })?;
    let (new_blank, mut old_blank) = (fresh.pop(), fresh.pop());
    let ids = edit::next_ids(docx, 13)?;
    let mark = marker("ins", ids[12], sig);
    let mark = tracked.then_some(mark.as_str());

    let mut copier = Copier {
        src: &src,
        sig,
        del: true,
        table: false,
        ids: std::array::from_fn(|set| std::array::from_fn(|k| ids[3 * set + k])),
        used: Default::default(),
        stays: &stays,
        docpr: crate::objects::max_docpr(docx)?,
        fresh: fresh.into_iter(),
    };
    let mut edits: Edits = Vec::new();
    let mut pasted = String::new();
    for (zone, node) in zones.iter().zip(&nodes) {
        if copied.contains(node) {
            copier.table = is_w(*node, "tbl");
            copier.del = true;
            edits.push((zone.clone(), copier.block(*node)?));
            copier.del = false;
            pasted.push_str(&copier.block(*node)?);
            continue;
        }
        // Un bloc qui part tel quel laisse les bornes, pas un appel : il lui
        // faut un paragraphe.
        let left: Vec<Node> = held.iter().copied().filter(|n| zone.start <= n.range().start && n.range().end <= zone.end).collect();
        if left.iter().any(|n| is_w(*n, "r")) {
            return err(format!("un commentaire couvre à la fois {this} et le texte voisin : activer le suivi pour {it} déplacer, ou déplacer d'abord le commentaire"));
        }
        pasted.push_str(&splice_within(&src, zone.clone(), left.iter().map(|n| (n.range(), String::new())).collect())?);
        let mut rest: String = left.iter().map(|n| &src[n.range()]).collect();
        if gap == Some(zone.end) {
            rest.push_str(&blank(old_blank.take(), mark));
        }
        edits.push((zone.clone(), rest));
    }
    if lead || tail {
        let raw = blank(new_blank, mark);
        pasted = if lead { raw + &pasted } else { pasted + &raw };
    }
    let mut changes = copier.made();
    changes.extend((tracked && (gap.is_some() || lead || tail)).then_some(ids[12]));
    edits.push((at..at, pasted));
    let out = xml::splice(&src, edits)?;
    let gone: usize = leaving.iter().filter(|n| n.range().start < at).map(|n| rank_at(n.range().end) - rank_at(n.range().start)).sum();
    let filled = usize::from(gap.is_some_and(|end| end <= at));
    let rank = slot - gone + filled + usize::from(lead) + home - start;
    drop(doc);
    docx.set_part(DOCUMENT, out);
    Ok(json!({"moved": true, "paragraph": format!("p{rank}"), "changes": changes}))
}

// ------------------------------------------------- accepter ou refuser

/// Un objet déplacé en suivi, reconnu dans le texte.
pub(crate) struct Move<'a, 'i> {
    /// Ses suivis, et celui qui les représente, à la nouvelle place.
    pub ids: BTreeSet<u32>,
    pub lead: u32,
    pub author: String,
    /// L'ancienne place, barrée, et la nouvelle, ajoutée : la figure ou le
    /// tableau, sa légende, et les lignes vides ajoutées autour.
    pub old: Vec<Node<'a, 'i>>,
    pub new: Vec<Node<'a, 'i>>,
}

/// Les suivis que `author` a posés dans ces blocs en les barrant (`del`) ou en
/// les ajoutant (`ins`). Plus vieux que `since`, ils attendaient déjà avant.
pub(crate) fn laid<'a, 'i>(blocks: &[Node<'a, 'i>], kind: &str, author: &str, since: &str) -> Vec<Node<'a, 'i>> {
    let his = |n: &Node| is_w(*n, kind) && w_attr(*n, "author") == Some(author) && w_attr(*n, "date").unwrap_or_default() >= since;
    blocks.iter().flat_map(|b| revisions(*b)).filter(his).collect()
}

impl<'a, 'i> Move<'a, 'i> {
    /// Le geste se règle-t-il d'un bloc ? Non si l'objet a été retouché depuis
    /// (frappe dans la légende déplacée), ou si accepter perdrait un
    /// commentaire resté sur le texte barré : chaque suivi se décide alors
    /// comme d'habitude.
    fn is_whole(&self, src: &str, decision: Decision) -> bool {
        self.old.iter().all(|b| revisions(*b).all(|n| self.has(n)))
            && match decision {
                Decision::Accept => !self.old.iter().any(|b| b.descendants().any(|n| anchor(n).is_some())),
                Decision::Reject => self.said(&self.old, "del") == self.said(&self.new, "ins") && self.held(src).is_some(),
            }
    }

    /// Les blocs que la décision retire.
    fn leaves(&self, decision: Decision) -> &[Node<'a, 'i>] {
        if decision == Decision::Accept { &self.old } else { &self.new }
    }

    /// Les retouches qui règlent le geste d'un bloc : accepté, l'ancienne
    /// place disparaît ; refusé, la copie neuve la reprend, avec ses signets,
    /// ses commentaires et ce qui y attend encore. `gone` : tout ce que la
    /// décision retire, d'autres objets compris.
    fn settle(&self, src: &str, decision: Decision, gone: &[Node]) -> Result<Edits> {
        let mut edits: Edits = Vec::new();
        if decision == Decision::Accept {
            self.new.iter().for_each(|b| edits.extend(self.settled(*b)));
        } else {
            let mut kept = String::new();
            let held = self.held(src).unwrap_or_default();
            for b in self.new.iter().filter(|b| !is_blank(**b)) {
                let mut own = self.settled(*b);
                own.extend(held.iter().filter(|(at, _)| b.range().contains(&at.start)).cloned());
                kept.push_str(&splice_within(src, b.range(), own)?);
            }
            edits.extend(self.old.iter().map(|b| (b.range(), std::mem::take(&mut kept))));
        }
        for b in self.leaves(decision) {
            edits.push((b.range(), if needs_stand_in(*b, gone) { blank(None, None) } else { String::new() }));
        }
        Ok(edits)
    }

    fn has(&self, n: Node) -> bool {
        id_of(n).is_some_and(|id| self.ids.contains(&id))
    }

    /// Les bornes et appels restés à l'ancienne place (un commentaire qui
    /// déborde du bloc), à leur point de la copie neuve : après autant de runs
    /// et d'équations du geste. `None` s'ils n'y ont pas de point sûr.
    fn held(&self, src: &str) -> Option<Edits> {
        let texts = |blocks: &[Node<'a, 'i>]| -> Vec<Node<'a, 'i>> { blocks.iter().filter(|b| !is_blank(**b)).flat_map(|b| b.descendants()).filter(|n| is_w(*n, "p") && !n.ancestors().any(|a| is_w(a, "r"))).collect() };
        let inline = |n: Node| is_w(n, "r") || is_equation(n);
        let pieces = |p: Node<'a, 'i>| p.descendants().filter(move |n| inline(*n) && !n.ancestors().skip(1).take_while(|a| *a != p).any(inline) && n.ancestors().take_while(|a| *a != p).any(|a| self.has(a)));
        let (old, new) = (texts(&self.old), texts(&self.new));
        let mut out: Edits = Vec::new();
        for n in self.old.iter().flat_map(|b| b.descendants()).filter(|n| anchor(*n).is_some()) {
            let n = if is_w(n, "commentReference") { n.parent()? } else { n };
            let k = old.iter().position(|p| n.ancestors().any(|a| a == *p))?;
            let p = *new.get(k)?;
            let at = match pieces(old[k]).filter(|x| x.range().start < n.range().start).count() {
                0 => pieces(p).next().map(|x| x.range().start),
                before => pieces(p).nth(before - 1).map(|x| x.range().end),
            };
            let at = at.or_else(|| p.last_child().map(|c| c.range().end))?;
            match out.last_mut().filter(|(last, _)| last.start == at) {
                Some((_, marks)) => marks.push_str(&src[n.range()]),
                None => out.push((at..at, src[n.range()].to_string())),
            }
        }
        (out.is_empty() || old.len() == new.len()).then_some(out)
    }

    /// Le texte et les images que le geste a barrés, ou ajoutés, case par case,
    /// sans les numéros qui ont suivi.
    fn said(&self, blocks: &[Node], kind: &str) -> String {
        let mut out = String::new();
        let numbers: Vec<Range<usize>> = blocks.iter().flat_map(|b| recount::told(*b)).collect();
        for (b, n) in blocks.iter().flat_map(|b| b.descendants().map(move |n| (*b, n))) {
            let text = match n.tag_name().name() {
                "t" | "delText" if numbers.iter().any(|r| r.contains(&n.range().start)) => continue,
                "tr" => "\n",
                "tc" => "\t",
                "t" | "delText" => n.text().unwrap_or_default(),
                "drawing" | "pict" | "object" => "\u{FFFC}",
                _ => continue,
            };
            if is_w(n, "tr") || is_w(n, "tc") || n.ancestors().take_while(|a| *a != b).any(|a| is_w(a, kind) && self.has(a)) {
                out.push_str(text);
            }
        }
        out
    }

    /// Le bloc sans les marques du geste : ajouts déballés, marques rendues.
    fn settled(&self, b: Node) -> Edits {
        let mut edits: Edits = Vec::new();
        for n in revisions(b).filter(|n| self.has(*n)) {
            if let (Some("ins"), Some(first), Some(last)) = (change_kind(n).as_deref(), n.first_child(), n.last_child()) {
                edits.push((n.range().start..first.range().start, String::new()));
                edits.push((last.range().end..n.range().end, String::new()));
                continue;
            }
            // Une marque de paragraphe ou de ligne, et les enveloppes qu'elle
            // laisse vides.
            let only = |x: &Node| ["rPr", "pPr", "trPr"].iter().any(|k| is_w(*x, k)) && x.children().filter(|c| c.is_element()).count() == 1;
            let whole = n.ancestors().skip(1).take_while(only).last().unwrap_or(n);
            edits.push((whole.range(), String::new()));
        }
        edits
    }
}

/// Décide d'un bloc l'objet déplacé dont le suivi `id`, que porte `node`, fait
/// partie, et rend ses suivis ; `None` s'il n'est pas d'un tel geste.
pub(crate) fn decide(docx: &mut Docx, src: &str, node: Node, id: u32, decision: Decision) -> Result<Option<Vec<u32>>> {
    let doc = node.document();
    let mut moves = table_move::moves(doc.root_element(), &docx.sheet()?.captions);
    if !moves.iter().any(|m| m.ids.contains(&id)) && figure::near_drawing(node) {
        moves = figure::moves(&docx.model()?, &walk::paragraphs_in(doc, &Scope::Body));
    }
    let Some(m) = moves.into_iter().find(|m| m.ids.contains(&id)) else { return Ok(None) };
    let ids: Vec<u32> = m.ids.iter().copied().collect();
    if m.is_whole(src, decision) {
        docx.set_part(DOCUMENT, xml::splice(src, m.settle(src, decision, m.leaves(decision))?)?);
    } else {
        review::decide_set(docx, &ids, decision)?;
    }
    Ok(Some(ids))
}

/// Décide d'un bloc tous les objets déplacés (par `author`, si précisé) ; rend
/// le nombre de suivis ainsi réglés. Ceux qui ont été retouchés depuis restent
/// au traitement général.
pub(crate) fn decide_all(docx: &mut Docx, decision: Decision, author: Option<&str>) -> Result<usize> {
    let captions = docx.sheet()?.captions.clone();
    let mut done = 0;
    // Les tableaux d'abord : ils emportent les figures de leurs cellules.
    for tables in [true, false] {
        let src = docx.part(DOCUMENT)?.unwrap_or_default();
        let has = |tags: [&str; 2]| tags.iter().any(|t| src.contains(t));
        if !src.contains("<w:ins ") || !src.contains("<w:del ") || !has(if tables { ["<w:tbl>", "<w:tbl "] } else { ["<w:drawing", "<w:pict"] }) {
            continue;
        }
        let doc = xml::parse(&src)?;
        let moves = if tables { table_move::moves(doc.root_element(), &captions) } else { figure::moves(&docx.model()?, &walk::paragraphs_in(&doc, &Scope::Body)) };
        let whole: Vec<&Move> = moves.iter().filter(|m| author.is_none_or(|a| m.author == a) && m.is_whole(&src, decision)).collect();
        if whole.is_empty() {
            continue;
        }
        let gone: Vec<Node> = whole.iter().flat_map(|m| m.leaves(decision)).copied().collect();
        let mut edits: Edits = Vec::new();
        for m in &whole {
            done += m.ids.len();
            edits.extend(m.settle(&src, decision, &gone)?);
        }
        let out = xml::splice(&src, edits)?;
        drop(doc);
        docx.set_part(DOCUMENT, out);
    }
    Ok(done)
}
