//! Écrire une légende : « Figure 2. » sous une image, « Tableau 2. » au-dessus
//! d'un tableau. Elle prend les mots et l'allure de ses voisines, et un numéro
//! que Word tient (un champ `SEQ`) : ceux d'après suivent ([`crate::recount`]).
//!
//! C'est « Insérer une légende » de Word, tel que wordcraft l'a mesuré
//! (`references/fields.rs`, licence MIT) : l'étiquette d'un champ n'a pas
//! d'espace, et une légende reste sur la page de son objet (`w:keepNext`).

use crate::caption::{Kind, Legend, blank, series};
use crate::edit::{self, END, target};
use crate::erase::neighbour;
use crate::field::{self, Code, fields};
use crate::float::{self, Way, Wrap};
use crate::format::{Child, ParaProps, apply_para, children_of, rewrite_paragraphs, set, set_style};
use crate::model::{DocModel, Para, Segment};
use crate::moving::{Picked, Thing, move_blocks, own_addition};
use crate::objects::{nth_figure, style_id};
use crate::place::{self, Place, Shift, fill, fresh, lost};
use crate::story::ranked;
use crate::structure::{has_section, split};
use crate::table_move::caption_of;
use crate::tables::cell_of;
use crate::walk::{self, Piece, mark_rpr, plain_rpr};
use crate::xml::{self, is_w, w_attr, w_child};
use crate::{Docx, Result, STYLES, Signature, crossref, err, recount, typed};
use roxmltree::Node;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::ops::Range;

/// De quel côté de son objet se tient une légende.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Above,
    Below,
}

/// La légende demandée ; ce qu'elle ne dit pas suit l'usage du document.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Ask {
    /// Le rang de l'image dans son paragraphe. Sans lui : le tableau où est le
    /// paragraphe, sinon sa première image.
    pub index: Option<usize>,
    /// Le mot devant le numéro.
    pub label: Option<String>,
    pub side: Option<Side>,
    pub text: String,
}

/// Légende une image, ou un tableau. Rend la légende, la position de la fin de
/// son texte, et les suivis posés.
pub fn insert(docx: &mut Docx, paragraph: &str, ask: &Ask, tracked: bool, sig: &Signature) -> Result<Value> {
    let k = rank(docx, paragraph)?;
    // Un refus ne laisse rien derrière lui.
    let mut trial = docx.clone();
    let out = write(&mut trial, paragraph, k, ask, tracked, sig)?;
    *docx = trial;
    Ok(out)
}

fn write(docx: &mut Docx, paragraph: &str, k: usize, ask: &Ask, tracked: bool, sig: &Signature) -> Result<Value> {
    // Celles d'après doivent suivre, même si leurs numéros étaient tapés.
    let numbered = typed::automate(docx)?;
    let model = docx.model()?;
    let p = model.paragraphs.get(k).ok_or_else(|| lost(paragraph))?;
    let index = ask.index.or_else(|| (p.cell.is_none() && images(p).next().is_some()).then_some(0));
    let (own, mut changes) = match index {
        Some(index) => for_image(docx, &model, k, index, ask, tracked, sig)?,
        None if p.cell.is_some() => for_table(docx, &model, k, ask, tracked, sig)?,
        None => return err("choisis l'image ou le tableau à légender"),
    };
    recount::settle(docx)?;
    changes.sort_unstable();
    let id = format!("p{own}");
    let (_, src) = docx.story_src(&id)?;
    let at = target(&src, &xml::parse(&src)?, &id)?.text.chars().count();
    let mut out = json!({"paragraph": id, "at": at, "changes": changes});
    if numbered.any() {
        out["numbered"] = json!(numbered);
    }
    Ok(out)
}

/// Le rang du paragraphe dans le corps du texte.
fn rank(docx: &mut Docx, paragraph: &str) -> Result<usize> {
    match crossref::rank(docx, paragraph)? {
        Some(k) => Ok(k),
        None => err("une légende se pose dans le corps du texte, pas dans une note, un en-tête ou un pied de page"),
    }
}

fn images(p: &Para) -> impl Iterator<Item = &Segment> {
    p.segments.iter().filter(|s| s.media.is_some() && !matches!(s.rev, Some("del" | "moveFrom")))
}

// --------------------------------------------------------------- la pose

/// La légende de la `index`-ième image du paragraphe de rang `k` : son rang, et
/// ses suivis.
fn for_image(docx: &mut Docx, model: &DocModel, k: usize, index: usize, ask: &Ask, tracked: bool, sig: &Signature) -> Result<(usize, Vec<u32>)> {
    let p = &model.paragraphs[k];
    let (at, media) = nth_figure(docx, &p.id, index)?;
    if p.figure.as_ref().is_some_and(|f| f.caption.is_some()) || p.legend.as_ref().is_some_and(|l| l.kind != Kind::Equation) {
        return err("cette image a déjà une légende");
    }
    let pattern = Pattern::find(docx, model, k, Kind::Figure, ask)?;
    // Hors de la ligne, elle y revient le temps d'avoir sa légende, et reprend sa
    // place avec elle.
    let float = images(p).nth(index).and_then(|s| s.float.clone()).filter(|_| media.floats);
    let seat = if media.floats {
        let to = (p.text.trim() != "\u{FFFC}").then(|| Shift { to: p.id.clone(), at: 0, place: Place::Own, copy: false });
        float::settle(docx, &p.id, index, to.as_ref(), sig)?
    } else {
        place::isolate(docx, &p.id, at, tracked, sig)?
    };
    let mut changes = seat.changes;
    let host = rank(docx, &seat.paragraph)?;
    changes.extend(beside(docx, host, &pattern, tracked, sig)?);
    let (image, own) = if pattern.side == Side::Above { (host + 1, host) } else { (host, host + 1) };
    let Some(float) = float.filter(|_| p.cell.is_none()) else { return Ok((own, changes)) };
    let way = Way::named(float.wrap);
    let ask = Wrap { wrap: Some(way), y: (!float.page_y).then_some(float.y), ..Wrap::default() }.held(Some(&float));
    let there = float::wrap(docx, &format!("p{image}"), 0, &ask, tracked, sig)?;
    changes.extend(there["changes"].as_array().into_iter().flatten().filter_map(|c| Some(c.as_u64()? as u32)));
    let image = rank(docx, there["paragraph"].as_str().unwrap_or_default())?;
    let own = match (way, pattern.side) {
        // Un même cadre les tient l'une au-dessus de l'autre.
        (Way::Square | Way::TopAndBottom, Side::Above) => image - 1,
        (Way::Square | Way::TopAndBottom, Side::Below) => image + 1,
        // Devant ou derrière le texte, l'image s'ancre au paragraphe d'après.
        (_, Side::Above) => own,
        (_, Side::Below) => image,
    };
    Ok((own, changes))
}

/// Écrit la légende juste au-dessus ou au-dessous du paragraphe de rang `host`.
fn beside(docx: &mut Docx, host: usize, pattern: &Pattern, tracked: bool, sig: &Signature) -> Result<Vec<u32>> {
    let id = format!("p{host}");
    let (story, src) = docx.story_src(&id)?;
    let doc = xml::parse(&src)?;
    let p = target(&src, &doc, &id)?.node_in(&doc)?;
    let sheet = docx.sheet()?;
    // Une cellule ne se coupe pas : rien à y retenir.
    let kept = ParaProps { keep_next: cell_of(p).is_none().then_some(true), ..ParaProps::default() };
    let mut props = pattern.props.clone();
    if pattern.plain {
        let align = sheet.paragraph(p).align.filter(|a| a == "center" || a == "right");
        apply_para(&mut props, &ParaProps { align, ..ParaProps::default() }, &sheet.styles, None);
    }
    // Le cadre qui tient l'image à côté du texte tient aussi sa légende.
    set(&mut props, "framePr", w_child(p, "pPr").and_then(|n| w_child(n, "framePr")).map(|n| src[n.range()].to_string()));
    if pattern.side == Side::Above {
        apply_para(&mut props, &kept, &sheet.styles, None);
        let (new, changes) = fresh(docx, &src, &id, props, &pattern.body, tracked, sig)?;
        docx.set_part(&story.part, xml::splice(&src, vec![(p.range().start..p.range().start, new)])?);
        return Ok(changes);
    }
    // Un document et une cellule finissent par un paragraphe dont la marque n'est
    // à personne, et un saut de section tient à la sienne : la légende y passe,
    // et l'image s'en sépare par une Entrée.
    let last = neighbour(p, true, &|_| false).is_none_or(|n| is_w(n, "sectPr"));
    let changes = if has_section(p) || tracked && last {
        let mark = split(docx, &id, END, tracked, sig)?;
        let new = fill(docx, &ranked(&id, host + 1), Some(props), true, &pattern.body, tracked, sig)?;
        mark.into_iter().chain(new).collect()
    } else {
        let (new, changes) = fresh(docx, &src, &id, props, &pattern.body, tracked, sig)?;
        docx.set_part(&story.part, xml::splice(&src, vec![(p.range().end..p.range().end, new)])?);
        changes
    };
    // Word le noterait comme une mise en forme ; cela ne se voit pas, et n'a pas
    // à se décider.
    rewrite_paragraphs(docx, &[id], false, sig, |_, kids| apply_para(kids, &kept, &sheet.styles, None))?;
    Ok(changes)
}

/// La légende du tableau où est le paragraphe de rang `k`.
fn for_table(docx: &mut Docx, model: &DocModel, k: usize, ask: &Ask, tracked: bool, sig: &Signature) -> Result<(usize, Vec<u32>)> {
    let id = format!("p{k}");
    let (story, src) = docx.story_src(&id)?;
    let doc = xml::parse(&src)?;
    let paras = walk::paragraphs_in(&doc, &story.scope);
    let sheet = docx.sheet()?;
    let tbl = paras[k].node.ancestors().find(|n| is_w(*n, "tbl")).ok_or_else(|| lost(&id))?;
    if caption_of(tbl, &sheet.captions).is_some() {
        return err("ce tableau a déjà une légende");
    }
    let inside = |i: &usize| tbl.range().contains(&paras[*i].node.range().start);
    let first = (0..=k).find(inside).unwrap_or(k);
    let next = (k..paras.len()).find(|i| !inside(i)).unwrap_or(paras.len());
    let pattern = Pattern::find(docx, model, first, if is_plate(tbl) { Kind::Figure } else { Kind::Table }, ask)?;
    let mut props = pattern.props.clone();
    let (at, own) = if pattern.side == Side::Above { (tbl.range().start, first) } else { (tbl.range().end, next) };
    if pattern.side == Side::Above {
        apply_para(&mut props, &ParaProps { keep_next: cell_of(tbl).is_none().then_some(true), ..ParaProps::default() }, &docx.sheet()?.styles, None);
    }
    let (new, changes) = fresh(docx, &src, &id, props, &pattern.body, tracked, sig)?;
    docx.set_part(&story.part, xml::splice(&src, vec![(at..at, new)])?);
    Ok((own, changes))
}

/// Un tableau qui ne range que des images, avec leur lettre, est une planche :
/// elle se légende « Figure 3 ».
fn is_plate(tbl: Node) -> bool {
    let drawn = tbl.descendants().filter(|n| is_w(*n, "drawing") || is_w(*n, "pict")).count();
    let said: usize = tbl.descendants().filter(|n| is_w(*n, "t")).filter_map(|n| n.text()).map(|t| t.trim().chars().count()).sum();
    drawn > 0 && said <= 20 * drawn
}

// ------------------------------------------------------------- le réglage

/// Change le mot de la légende `paragraph` : « Figure 2 » devient « Tableau 1 », et
/// compte avec les autres tableaux.
pub fn relabel(docx: &mut Docx, paragraph: &str, label: &str, tracked: bool, sig: &Signature) -> Result<Value> {
    let k = rank(docx, paragraph)?;
    let label = label.split_whitespace().collect::<Vec<_>>().join(" ");
    if !label.chars().any(char::is_alphabetic) || label.chars().count() > 40 {
        return err("une légende commence par un mot : Figure, Tableau, Carte…");
    }
    let mut trial = docx.clone();
    let numbered = typed::automate(&mut trial)?;
    let model = trial.model()?;
    let Some((p, l)) = model.paragraphs.get(k).and_then(|p| Some((p, p.legend.as_ref()?))).filter(|(_, l)| !l.label.is_empty()) else {
        return err("ce paragraphe n'est pas une légende");
    };
    let mut out = json!({"paragraph": format!("p{k}"), "changes": []});
    if l.label == label {
        return Ok(out);
    }
    let prefix = |p: &Para, l: &Legend| p.text.chars().skip(l.at).take(l.digits().start - l.at).collect::<String>();
    let own = prefix(p, l);
    // Celles qui ont déjà ce mot comptent dans une suite : elle s'y joint.
    let same = |q: &&Para| q.legend.as_ref().is_some_and(|x| x.auto && x.label.to_lowercase() == label.to_lowercase() && prefix(q, x) == own);
    let id = model.paragraphs.iter().filter(same).find_map(|q| q.segments.iter().find_map(|s| s.series.clone())).unwrap_or_else(|| series(&label, &own));
    // Le mot et le champ se remplacent chacun de leur côté : un signet autour du
    // numéro ne tient que lui, un signet autour des deux tient les deux.
    let mut changes = recounted(&mut trial, &p.id, &l.digits(), &id, tracked, sig)?;
    let from = blank(&p.text.chars().collect::<Vec<_>>(), 0);
    changes.extend(edit::replace_range(&mut trial, &p.id, from, from + l.label.chars().count(), &label, tracked, sig)?.changes);
    recount::settle(&mut trial)?;
    changes.sort_unstable();
    out["changes"] = json!(changes);
    if numbered.any() {
        out["numbered"] = json!(numbered);
    }
    *docx = trial;
    Ok(out)
}

/// Compte dans la suite `id` le champ qui tient les chiffres `digits` d'une légende,
/// s'il n'y est pas déjà, et rend les suivis posés. Des chiffres tapés le restent.
fn recounted(docx: &mut Docx, paragraph: &str, digits: &Range<usize>, id: &str, tracked: bool, sig: &Signature) -> Result<Vec<u32>> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let t = target(&src, &doc, paragraph)?;
    let p = t.node_in(&doc)?;
    let live = || t.inline.pieces.iter().zip(&t.spans).filter_map(|(piece, span)| Some((piece, (*span)?)));
    let Some((piece, code)) = live().filter(|(_, (a, b))| *a < digits.end && digits.start < *b).find_map(|(piece, _)| Some((piece, Code::read(piece.code.as_ref()?)))) else { return Ok(Vec::new()) };
    let (Some(unit), "SEQ") = (piece.unit.clone(), code.name()) else { return Ok(Vec::new()) };
    if code.arg(0).is_some_and(|old| old.eq_ignore_ascii_case(id)) {
        return Ok(Vec::new());
    }
    let spans = || live().filter(|(q, _)| q.unit.as_ref() == Some(&unit)).map(|(_, s)| s);
    let at = spans().map(|s| s.0).min().unwrap_or(digits.start)..spans().map(|s| s.1).max().unwrap_or(digits.end);
    let rpr = shown_rpr(&src, p, piece);
    let said: String = t.text.chars().skip(at.start).take(at.len()).collect();
    let raw = field::write(&anew(&code, Some(id)), &field::run(&said, &rpr), &rpr);
    // Dans son propre ajout, comme hors suivi, il change sur place.
    if !tracked || piece.unit_ins.as_ref() == Some(&sig.author) {
        let own = fields(p).into_iter().find(|f| unit.start <= f.at.start && f.at.end <= unit.end).map(|f| (f.at, raw));
        docx.set_part(&story.part, xml::splice(&src, own.into_iter().collect())?);
        return Ok(Vec::new());
    }
    Ok(edit::replace_raw(docx, paragraph, at.start, at.end, &raw, tracked, sig)?.changes)
}

/// L'allure de ce que montre un champ.
fn shown_rpr(src: &str, p: Node, field: &Piece) -> String {
    let at = field.unit.clone().unwrap_or(field.top.clone());
    let shown = |n: &Node| is_w(*n, "r") && at.start <= n.range().start && n.range().end <= at.end && n.children().any(|c| is_w(c, "t"));
    p.descendants().find(shown).map(|r| plain_rpr(src, r)).unwrap_or_default()
}

/// Met la légende `paragraph` de l'autre côté de son image, ou de son tableau.
///
/// Neuve, ou hors suivi, elle passe elle-même. Sinon c'est l'objet qui passe, et le
/// suivi dit « image déplacée » : les renvois tiennent au texte de la légende, qui
/// n'a pas à être barré ici et ajouté là.
pub fn turn(docx: &mut Docx, paragraph: &str, side: Side, tracked: bool, sig: &Signature) -> Result<Value> {
    let k = rank(docx, paragraph)?;
    let model = docx.model()?;
    let Some(owner) = held(&model).remove(&k) else { return err("cette légende ne touche ni image ni tableau") };
    if owner.side == side {
        return Ok(json!({"paragraph": format!("p{k}"), "changes": []}));
    }
    let [caption, object] = [k, owner.at].map(|k| format!("p{k}"));
    let walks = !tracked || {
        let (_, src) = docx.story_src(&caption)?;
        let doc = xml::parse(&src)?;
        own_addition(target(&src, &doc, &caption)?.node_in(&doc)?, sig)
    };
    let mut trial = docx.clone();
    let thing = if owner.kind == Kind::Table { Thing::Table } else { Thing::Figure };
    let (from, to) = if walks { (&caption, &object) } else { (&object, &caption) };
    let after = walks == (side == Side::Below);
    let mut lines = 1;
    let moved = move_blocks(&mut trial, thing, from, to, after, tracked, sig, |_, paras, _, _| {
        let (legend, home) = (paras[k].node, paras[owner.at].node);
        let body = match owner.kind {
            Kind::Table => home.ancestors().find(|n| is_w(*n, "tbl") && n.parent() == legend.parent()).ok_or_else(|| lost(&object))?,
            _ => home,
        };
        lines = paras.iter().filter(|p| body.range().contains(&p.node.range().start)).count();
        let (node, target) = if walks { (legend, body) } else { (body, legend) };
        Ok(Picked { nodes: vec![node], main: 0, target })
    })?;
    let at = rank(&mut trial, moved["paragraph"].as_str().unwrap_or_default())?;
    let own = match () {
        _ if walks => at,
        _ if after => at - 1,
        _ => at + lines,
    };
    // Celui du dessus reste sur la page de celui du dessous. En suivi, rien ne s'en
    // défait : un refus doit les retrouver liés.
    if model.paragraphs[k].cell.is_none() {
        let image = |k: usize| (owner.kind != Kind::Table).then_some(k);
        let (top, low) = if side == Side::Above { (Some(own), image(own + 1)) } else { (image(own.wrapping_sub(1)), Some(own)) };
        let sheet = trial.sheet()?;
        for (k, on) in [(top, true), (low.filter(|_| !tracked), false)] {
            let Some(k) = k else { continue };
            let props = ParaProps { keep_next: Some(on), ..ParaProps::default() };
            rewrite_paragraphs(&mut trial, &[format!("p{k}")], false, sig, |_, kids| apply_para(kids, &props, &sheet.styles, None))?;
        }
    }
    *docx = trial;
    Ok(json!({"paragraph": format!("p{own}"), "changes": moved["changes"]}))
}

// ------------------------------------------------------------- l'exemple

/// Comment s'écrit une légende dans ce document.
struct Pattern {
    side: Side,
    /// Propriétés de son paragraphe.
    props: Vec<Child>,
    /// Ses runs : le mot, le champ du numéro, puis ce qu'elle dit.
    body: String,
    /// Le document n'en avait pas : elle s'aligne comme son image.
    plain: bool,
}

/// Un morceau de l'en-tête d'une légende : des mots, ou un champ (`code`) et ce
/// qu'il montre.
struct Bit {
    text: String,
    rpr: String,
    code: Option<String>,
}

/// Ce qu'une légende du document donne en exemple.
struct Example {
    props: Vec<Child>,
    bits: Vec<Bit>,
    /// Ce qui sépare le numéro de la suite, et la mise en forme de la suite.
    gap: String,
    said: String,
}

impl Pattern {
    /// Celle d'un objet de cette sorte, au paragraphe de rang `home`.
    fn find(docx: &mut Docx, model: &DocModel, home: usize, kind: Kind, ask: &Ask) -> Result<Pattern> {
        let held = held(model);
        let legend = |i: usize| model.paragraphs[i].legend.as_ref();
        // Une carte, une photo : le mot de l'auteur, sous une image comme celle-ci.
        let same = |i: usize, l: &Legend| l.kind == kind || l.kind == Kind::Other && held.get(&i).is_some_and(|h| h.kind == kind);
        let usual = if kind == Kind::Table { Side::Above } else { Side::Below };
        let mut sides = held.iter().filter(|(i, _)| legend(**i).is_some_and(|l| same(**i, l))).map(|(_, h)| h.side).peekable();
        let turned = sides.peek().is_some() && sides.all(|s| s != usual);
        let side = ask.side.unwrap_or(match (usual, turned) {
            (Side::Above, false) | (Side::Below, true) => Side::Above,
            _ => Side::Below,
        });
        let asked = ask.label.as_deref().map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|l| !l.is_empty());
        let own = nearest(model, home, &|i, l| asked.as_ref().map_or_else(|| same(i, l), |a| a.to_lowercase() == l.label.to_lowercase()));
        let like = own.or_else(|| nearest(model, home, &same)).or_else(|| nearest(model, home, &|_, l| l.kind != Kind::Equation));
        let like = like.and_then(|i| Some((&model.paragraphs[i].id, legend(i)?)));
        let label = match asked {
            _ if own.is_some() => None,
            None => Some(word(docx, model, kind, like.map(|(_, l)| l.label.as_str()))?),
            asked => asked,
        };
        let plain = like.is_none();
        let own = match like {
            Some((id, l)) => Example::read(docx, id, l, label.as_deref())?,
            None => Example::plain(docx, label.as_deref().unwrap_or("Figure"))?,
        };
        Ok(Pattern { side, body: own.body(&ask.text), props: own.props, plain })
    }
}

impl Example {
    /// La légende `l` du paragraphe `id`, sans ce qui ne vaut que pour elle ;
    /// `label` : un autre mot que le sien.
    fn read(docx: &mut Docx, id: &str, l: &Legend, label: Option<&str>) -> Result<Example> {
        let (_, src) = docx.story_src(id)?;
        let doc = xml::parse(&src)?;
        let t = target(&src, &doc, id)?;
        let p = t.node_in(&doc)?;
        let root = xml::open_tag(&src, doc.root_element());
        let (mut props, _) = children_of(&root, w_child(p, "pPr").map_or("", |n| &src[n.range()]))?;
        props.retain(|k| !(k.2 && ["sectPr", "framePr", "pageBreakBefore", "keepNext", "rPr"].contains(&k.0.as_str())));
        let mark = mark_rpr(&src, p);
        set(&mut props, "rPr", Some(mark).filter(|m| !m.is_empty()));
        let text: Vec<char> = t.text.chars().collect();
        let word = blank(&text, 0)..blank(&text, 0) + l.label.chars().count();
        let digits = l.digits();
        let prefix: String = text[l.at..digits.start].iter().collect();
        // Le même mot autrement écrit (« Fig. ») compte dans la même suite.
        let id = label.map(|w| series(w, &prefix)).filter(|id| *id != series(&l.label, &prefix));
        let runs: HashMap<usize, Node> = p.descendants().filter(|n| is_w(*n, "r")).map(|n| (n.range().start, n)).collect();
        let look = |r: Option<&Node>| r.map(|r| plain_rpr(&src, *r)).unwrap_or_default();
        let (mut bits, mut said, mut named, mut counted): (Vec<Bit>, Option<String>, bool, bool) = Default::default();
        let mut push = |text: String, rpr: String, code: Option<String>| match bits.last_mut().filter(|b| b.code.is_none() && code.is_none() && b.rpr == rpr) {
            Some(last) => last.text.push_str(&text),
            None if text.is_empty() => {}
            None => bits.push(Bit { text, rpr, code }),
        };
        for (piece, span) in t.inline.pieces.iter().zip(&t.spans) {
            let Some((from, to)) = *span else { continue };
            if let Some(code) = piece.code.as_ref().filter(|_| from < l.text) {
                let rpr = shown_rpr(&src, p, piece);
                let read = Code::read(code);
                let code = match read.name() {
                    "SEQ" => anew(&read, id.as_deref()),
                    _ => code.trim().to_string(),
                };
                counted = true;
                push(piece.text.clone(), rpr, Some(code));
                continue;
            }
            let Some((run, _)) = piece.run else { continue };
            let rpr = look(runs.get(&t.inline.runs[run].range.start));
            if from >= l.text {
                if !piece.text.trim().is_empty() {
                    said = Some(rpr);
                    break;
                }
                continue;
            }
            let part = |r: Range<usize>| text[r.start.clamp(from, to)..r.end.clamp(from, to)].iter().collect::<String>();
            // Le mot, tel quel ou remplacé.
            push(part(0..word.start), rpr.clone(), None);
            match label {
                Some(label) if from < word.end && to > word.start => {
                    push(if named { String::new() } else { label.to_string() }, rpr.clone(), None);
                    named = true;
                }
                Some(_) => {}
                None => push(part(word.clone()), rpr.clone(), None),
            }
            // Un numéro tapé devient un champ ; la lettre qui le suivait était à lui.
            push(part(word.end..digits.start), rpr.clone(), None);
            if !counted && !l.auto && from < digits.end && to > digits.start {
                push("1".into(), rpr.clone(), Some(format!(r"SEQ {} \* ARABIC", series(label.unwrap_or(&l.label), &prefix))));
                counted = true;
            }
            push(part(l.at + l.number.chars().count()..l.text), rpr, None);
        }
        let gap = if text.get(l.text) == Some(&'\n') { "\n" } else { " " }.to_string();
        let mut rpr = String::new();
        if let Some(last) = bits.last_mut() {
            rpr = last.rpr.clone();
            if last.code.is_none() {
                last.text.truncate(last.text.trim_end().len());
            }
        }
        Ok(Example { props, bits, gap, said: said.unwrap_or(rpr) })
    }

    /// Sans exemple : « Figure 1. », dans le style des légendes de Word.
    fn plain(docx: &mut Docx, label: &str) -> Result<Example> {
        let mut props = Vec::new();
        set_style(&mut props, style(docx)?.as_deref());
        apply_para(&mut props, &ParaProps { first: Some(0.0), ..ParaProps::default() }, &docx.sheet()?.styles, None);
        let bit = |text: &str, code: Option<String>| Bit { text: text.into(), rpr: String::new(), code };
        let bits = vec![bit(&format!("{label} "), None), bit("1", Some(format!(r"SEQ {} \* ARABIC", series(label, "")))), bit(".", None)];
        Ok(Example { props, bits, gap: " ".into(), said: String::new() })
    }

    /// Les runs d'une légende pareille, qui dit `text`.
    fn body(&self, text: &str) -> String {
        let mut out = String::new();
        for b in &self.bits {
            let run = field::run(&b.text, &b.rpr);
            out.push_str(&match &b.code {
                Some(code) => field::write(code, &run, &b.rpr),
                None => run,
            });
        }
        // L'espace a déjà l'allure de ce qui va s'écrire après.
        if self.gap == "\n" {
            out.push_str(&format!("<w:r>{}<w:br/></w:r>", self.said));
            return if text.is_empty() { out } else { out + &field::run(text, &self.said) };
        }
        out + &field::run(&format!("{}{text}", self.gap), &self.said)
    }
}

/// Le même champ `SEQ`, sans ce qui ne vaut que pour son numéro : l'ordre d'en
/// sauter, ou d'en répéter un. `id` : son étiquette, s'il en change.
pub(crate) fn anew(code: &Code, id: Option<&str>) -> String {
    let id = id.or(code.arg(0)).unwrap_or("Figure");
    let id = if id.contains(char::is_whitespace) { field::quoted(id) } else { id.to_string() };
    let formats: String = code.values(r"\*").map(|v| format!(r" \* {v}")).collect();
    let level = code.value(r"\s").map(|v| format!(r" \s {v}")).unwrap_or_default();
    format!("SEQ {id}{formats}{level}")
}

/// L'objet d'une légende qui le touche : une image ou un tableau, où il commence,
/// et de quel côté elle s'en tient.
pub(crate) struct Owner {
    pub kind: Kind,
    pub side: Side,
    pub at: usize,
}

/// Ce que légende chaque légende qui touche son objet.
pub(crate) fn held(model: &DocModel) -> HashMap<usize, Owner> {
    let mut out = HashMap::new();
    let mut tables: HashMap<u32, Range<usize>> = HashMap::new();
    for (i, p) in model.paragraphs.iter().enumerate() {
        if let Some([table, ..]) = p.cell {
            tables.entry(table).or_insert(i..i).end = i + 1;
        }
        if let Some(c) = p.figure.as_ref().and_then(|f| f.caption.as_deref()?.strip_prefix('p')?.parse::<usize>().ok()) {
            out.insert(c, Owner { kind: Kind::Figure, side: if c > i { Side::Below } else { Side::Above }, at: i });
        }
    }
    for (table, at) in tables {
        match model.tables.get(table as usize).and_then(|t| t.caption) {
            Some("below") => out.insert(at.end, Owner { kind: Kind::Table, side: Side::Below, at: at.start }),
            Some(_) if at.start > 0 => out.insert(at.start - 1, Owner { kind: Kind::Table, side: Side::Above, at: at.start }),
            _ => None,
        };
    }
    out
}

/// La légende la plus proche de `home` que retient `fits` : celle d'avant, sauf
/// si un titre l'en sépare et que celle d'après est dans la même section.
fn nearest(model: &DocModel, home: usize, fits: &dyn Fn(usize, &Legend) -> bool) -> Option<usize> {
    let all = &model.paragraphs;
    let one = |i: &usize| *i != home && !all[*i].no_read && all[*i].legend.as_ref().is_some_and(|l| fits(*i, l));
    let (before, after) = ((0..home).rev().find(one), (home..all.len()).find(one));
    let parted = |r: Range<usize>| all[r].iter().any(|p| p.heading.is_some());
    match (before, after) {
        (Some(b), Some(a)) if parted(b..home) && !parted(home..a) => Some(a),
        _ => before.or(after),
    }
}

/// Le mot d'une légende de cette sorte dans la langue du document, écrit comme
/// celui (`like`) des légendes de l'autre sorte : « TABLE » donne « FIGURE ».
fn word(docx: &mut Docx, model: &DocModel, kind: Kind, like: Option<&str>) -> Result<String> {
    let like = like.unwrap_or_default();
    let name = match kind {
        Kind::Table if is_french(docx, model)? => "Tableau",
        Kind::Table => "Table",
        _ if like.to_lowercase().starts_with("tab.") => "Fig.",
        _ => "Figure",
    };
    let loud = like.chars().filter(|c| c.is_alphabetic()).count() > 1 && like.chars().all(|c| !c.is_lowercase());
    Ok(if loud { name.to_uppercase() } else { name.to_string() })
}

/// Le texte est-il en français ? Trop court pour le dire, on s'en tient à la
/// langue que Word lui donne.
pub(crate) fn is_french(docx: &mut Docx, model: &DocModel) -> Result<bool> {
    const HERE: [&str; 12] = ["le", "la", "les", "des", "du", "une", "dans", "est", "que", "pour", "sur", "et"];
    const THERE: [&str; 12] = ["the", "of", "and", "in", "to", "is", "that", "for", "with", "from", "are", "by"];
    let mut balance = 0;
    for w in model.paragraphs.iter().flat_map(|p| p.text.split(|c: char| !c.is_alphabetic())).map(str::to_lowercase) {
        balance += i32::from(HERE.contains(&w.as_str())) - i32::from(THERE.contains(&w.as_str()));
        if balance.abs() >= 40 {
            break;
        }
    }
    if balance.abs() >= 3 {
        return Ok(balance > 0);
    }
    let Some(src) = docx.part(STYLES)? else { return Ok(true) };
    let doc = xml::parse(&src)?;
    let told = doc.root_element().children().find(|n| is_w(*n, "docDefaults")).and_then(|n| n.descendants().find(|n| is_w(*n, "lang"))).and_then(|n| w_attr(n, "val"));
    Ok(told.is_none_or(|l| l.to_lowercase().starts_with("fr")))
}

/// Le style des légendes. Un document qui n'en a jamais eu n'en porte pas :
/// celui de Word s'y ajoute, comme Word le fait lui-même.
fn style(docx: &mut Docx) -> Result<Option<String>> {
    if let Some(id) = style_id(docx, "caption")? {
        return Ok(Some(id));
    }
    let sheet = docx.sheet()?;
    if let Some(id) = sheet.captions.iter().min() {
        return Ok(Some(id.clone()));
    }
    let Some(src) = docx.part(STYLES)? else { return Ok(None) };
    let Some(close) = src.rfind("</w:styles>") else { return err("styles.xml illisible") };
    let id = (1..).map(|n| if n == 1 { "Caption".to_string() } else { format!("Caption{n}") }).find(|id| !src.contains(&format!("w:styleId=\"{id}\""))).unwrap_or_default();
    let base = sheet.styles.default_style().map(|s| format!("<w:basedOn w:val=\"{0}\"/><w:next w:val=\"{0}\"/>", xml::escape_attr(s))).unwrap_or_default();
    let new = format!(
        r#"<w:style w:type="paragraph" w:styleId="{id}"><w:name w:val="caption"/>{base}<w:uiPriority w:val="35"/><w:unhideWhenUsed/><w:qFormat/><w:pPr><w:spacing w:after="200" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:i/><w:iCs/><w:color w:val="44546A" w:themeColor="text2"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>"#
    );
    docx.set_part(STYLES, format!("{}{new}{}", &src[..close], &src[close..]));
    Ok(Some(id))
}
