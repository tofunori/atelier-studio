//! Le numéro d'une équation, contre la marge : « E = mc² (1) ».
//!
//! Word 2016 l'écrit quand on tape `E=mc^2#(1)` : un tableau d'une rangée, étalé
//! sur toute la ligne (`m:eqArr`, `m:maxDist`), où un « # » précède le numéro. Un
//! champ `SEQ` en tient les chiffres ; dans une équation, son code est un signe
//! comme les autres ([`crate::field`]).
//!
//! L'équation se corrige sans son numéro, et le numéro se pose, se cite ou s'ôte
//! sans elle. Comme les autres numéros, il n'est jamais suivi.

use crate::caption::Kind;
use crate::caption_edit::{anew, nearest};
use crate::crossref::rank;
use crate::edit::{Target, target};
use crate::field::{Code, Codes, fields, signs, write_math};
use crate::math::{Item, array_of, delimiters, gathered, is_m, items, numbered_rows, rev_name, said};
use crate::model::DocModel;
use crate::xml::{self, escape_attr, is_w};
use crate::{Docx, Result, err};
use roxmltree::Node;
use std::ops::Range;

/// Le numéro d'une équation, tel qu'on le lit et là où il est écrit.
#[derive(Clone, Debug, PartialEq)]
pub struct Number {
    /// « (2.3) », ses parenthèses comprises : la fin du texte de l'équation.
    pub text: String,
    /// Le code du champ qui en tient les chiffres.
    pub code: Option<String>,
    bits: Vec<Bit>,
}

/// Un morceau du numéro : ses caractères dans `text`, et sa place dans le XML.
#[derive(Clone, Debug, PartialEq)]
struct Bit {
    chars: Range<usize>,
    at: Range<usize>,
    what: What,
}

#[derive(Clone, Debug, PartialEq)]
enum What {
    /// Les signes d'un run, du `from`-ième à la fin.
    Signs { look: String, said: String, from: usize },
    /// Ce que montre un champ : son code.
    Field(String),
    /// Ce qu'on ne sait pas couper.
    Other,
}

impl Number {
    /// Celui de l'équation `eq`.
    pub(crate) fn read(src: &str, eq: Node) -> Option<Number> {
        let rows = numbered_rows(array_of(eq)?)?;
        let [row] = &rows[..] else { return None };
        let all = fields(eq);
        let held = |at: &Range<usize>| all.iter().find(|f| f.inside.is_none() && f.at.contains(&at.start)).map(|f| (f.at.clone(), f.code.trim().to_string()));
        let mut out = Number { text: String::new(), code: None, bits: Vec::new() };
        out.add(src, &row.number, &held);
        Some(out)
    }

    fn add(&mut self, src: &str, items: &[Item], held: &dyn Fn(&Range<usize>) -> Option<(Range<usize>, String)>) {
        for x in items {
            let from = self.text.chars().count();
            let (node, what) = match x {
                Item::Signs(run, _, text) => {
                    self.text.push_str(text);
                    (*run, plain(src, *run, text))
                }
                Item::Elem(d) if is_m(*d, "d") => {
                    let (open, close) = delimiters(*d);
                    self.text.push_str(&open);
                    for (k, e) in d.children().filter(|c| is_m(*c, "e")).enumerate() {
                        self.text.push_str(if k > 0 { "|" } else { "" });
                        self.add(src, &self::items(e), held);
                    }
                    self.text.push_str(&close);
                    continue;
                }
                Item::Elem(n) => {
                    self.text.push_str(&said(std::slice::from_ref(x)));
                    (*n, What::Other)
                }
            };
            let chars = from..self.text.chars().count();
            let Some((at, code)) = held(&node.range()) else {
                self.bits.push(Bit { chars, at: node.range(), what });
                continue;
            };
            match self.bits.last_mut().filter(|b| b.at == at) {
                Some(b) => b.chars.end = chars.end,
                None => {
                    if self.code.is_none() && Code::read(&code).name() == "SEQ" {
                        self.code = Some(code.clone());
                    }
                    self.bits.push(Bit { chars, at, what: What::Field(code) });
                }
            }
        }
    }

    /// Ses chiffres `at` sont-ils tapés, d'un seul tenant ?
    pub(crate) fn typed(&self, at: &Range<usize>) -> bool {
        self.sign(at).is_some()
    }

    /// Le run qui porte ses caractères `at`, et où ils y sont.
    fn sign(&self, at: &Range<usize>) -> Option<(&Bit, &str, &str, Range<usize>)> {
        let bit = self.bits.iter().find(|b| b.chars.start <= at.start && at.end <= b.chars.end)?;
        let What::Signs { look, said, from } = &bit.what else { return None };
        let shift = |k: usize| from + k - bit.chars.start;
        Some((bit, look, said, shift(at.start)..shift(at.end)))
    }

    /// La retouche qui range ses chiffres tapés `at` dans un champ `code`, entre `open`
    /// et `close`.
    pub(crate) fn count(&self, at: &Range<usize>, code: &str, open: &str, close: &str) -> Option<(Range<usize>, String)> {
        let (bit, look, said, own) = self.sign(at)?;
        let field = write_math(code, &part(said, own.clone()), look);
        Some((bit.at.clone(), format!("{}{open}{field}{close}{}", run(look, said, 0..own.start), run(look, said, own.end..usize::MAX))))
    }

    /// La place dans le XML de ses caractères `at`, s'ils tiennent dans des morceaux
    /// entiers.
    pub(crate) fn place(&self, at: &Range<usize>) -> Option<Range<usize>> {
        let first = self.bits.iter().find(|b| b.chars.start == at.start && !matches!(b.what, What::Signs { from: 1.., .. }))?;
        let last = self.bits.iter().find(|b| b.chars.end == at.end)?;
        Some(first.at.start..last.at.end)
    }

    /// Les retouches qui posent `open` devant ses caractères `at`, et `close`
    /// derrière : un run qui dépasse se coupe.
    pub(crate) fn enclose(&self, at: &Range<usize>, open: &str, close: &str) -> Option<Vec<(Range<usize>, String)>> {
        let first = self.bits.iter().position(|b| b.chars.contains(&at.start))?;
        let last = self.bits.iter().position(|b| b.chars.start < at.end && at.end <= b.chars.end)?;
        let mut edits = Vec::new();
        for k in [first, last].into_iter().take(if first == last { 1 } else { 2 }) {
            let b = &self.bits[k];
            // Où couper ce morceau, et ce qui s'y pose.
            let cuts = [(k == first).then_some((at.start, open)), (k == last).then_some((at.end, close))].into_iter().flatten();
            if let What::Signs { look, said, from } = &b.what {
                let (mut out, mut done) = (String::new(), 0);
                for (x, tag) in cuts {
                    let x = from + x - b.chars.start;
                    out.push_str(&(run(look, said, done..x) + tag));
                    done = x;
                }
                edits.push((b.at.clone(), out + &run(look, said, done..usize::MAX)));
                continue;
            }
            for (x, tag) in cuts {
                let x = match x {
                    x if x == b.chars.start => b.at.start,
                    x if x == b.chars.end => b.at.end,
                    _ => return None,
                };
                edits.push((x..x, tag.to_string()));
            }
        }
        Some(edits)
    }
}

/// Les caractères `r` d'un texte.
fn part(text: &str, r: Range<usize>) -> String {
    text.chars().skip(r.start).take(r.end.saturating_sub(r.start)).collect()
}

/// Un run, réduit à ses signes `r`.
fn run(look: &str, said: &str, r: Range<usize>) -> String {
    let text = part(said, r);
    if text.is_empty() { text } else { format!("<m:r>{look}{}</m:r>", signs(&text)) }
}

/// Un run fait de ses propriétés et d'un texte, dont `tail` est la fin.
fn plain(src: &str, r: Node, tail: &str) -> What {
    let inside: Vec<Node> = r.children().filter(Node::is_element).collect();
    let Some((text, looks)) = inside.split_last().filter(|(t, _)| is_m(**t, "t")) else { return What::Other };
    let said = text.text().unwrap_or_default();
    if !looks.iter().all(|c| is_w(*c, "rPr") || is_m(*c, "rPr")) || !said.ends_with(tail) {
        return What::Other;
    }
    What::Signs { look: looks.iter().map(|c| &src[c.range()]).collect(), said: said.into(), from: said.chars().count() - tail.chars().count() }
}

/// Le numéro d'équation où sont les caractères `at` d'un paragraphe, et leur place
/// dans lui.
pub(crate) fn within<'t>(t: &'t Target, at: &Range<usize>) -> Option<(&'t Number, Range<usize>)> {
    t.inline.pieces.iter().zip(&t.spans).find_map(|(piece, span)| {
        let number = piece.math.as_ref()?.number.as_ref()?;
        let to = (*span)?.1;
        let from = to - number.text.chars().count();
        (from <= at.start && at.end <= to && !at.is_empty()).then(|| (number, at.start - from..at.end - from))
    })
}

// ------------------------------------------------------- l'équation en deux

/// Ce qui met un numéro au bout d'une équation : les réglages de son tableau, et tout
/// ce qui suit la formule, à partir du « # ».
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Tail {
    array: String,
    number: String,
}

impl Tail {
    /// L'équation `body`, numérotée.
    pub(crate) fn around(&self, body: &str) -> String {
        format!("<m:eqArr>{}<m:e>{body}{}</m:e></m:eqArr>", self.array, self.number)
    }

    /// Porte-t-il un suivi ?
    pub(crate) fn is_marked(&self) -> bool {
        [&self.array, &self.number].iter().any(|s| s.contains("<w:ins ") || s.contains("<w:del "))
    }

    /// Le même, ses ajouts acceptés.
    pub(crate) fn kept(&self) -> Tail {
        let plain = |s: &str| {
            let mut out = String::new();
            for (k, bit) in s.split("<w:ins ").enumerate() {
                out.push_str(if k == 0 { bit } else { bit.split_once('>').map_or("", |(_, rest)| rest) });
            }
            out.replace("</w:ins>", "")
        };
        Tail { array: plain(&self.array), number: plain(&self.number) }
    }

    /// Un renvoi y tient-il un signet ?
    pub(crate) fn is_cited(&self) -> bool {
        self.number.contains("<w:bookmarkStart ")
    }
}

/// Plusieurs lignes, et un numéro à chacune ? On les lit ; un numéro de trop ne se
/// range nulle part.
pub(crate) fn has_several(eq: Node) -> bool {
    array_of(eq).and_then(numbered_rows).is_some_and(|rows| rows.len() > 1)
}

/// Les lignes d'une équation numérotée, leur XML tel quel, et ce qui porte son
/// numéro. `None` : elle n'en a pas, ou ne se coupe pas là.
pub(crate) fn split(src: &str, eq: Node) -> Option<(Vec<String>, Tail)> {
    let array = array_of(eq)?;
    let rows = numbered_rows(array)?;
    let [row] = &rows[..] else { return None };
    let e = array.children().find(|c| is_m(*c, "e"))?;
    let parts: Vec<Node> = e.children().filter(|c| c.is_element() && !is_m(*c, "argPr")).collect();
    let mut codes = Codes::default();
    let mut signed = |n: Node| n.descendants().filter(|t| !codes.hide(*t) && is_m(*t, "t")).any(|t| t.text().is_some_and(|t| t.contains('#')));
    let seen: Vec<bool> = parts.iter().map(|c| (is_m(*c, "r") || rev_name(*c).is_some()) && signed(*c)).collect();
    let k = seen.iter().rposition(|s| *s)?;
    let raw = |r: &[Node]| r.iter().map(|c| &src[c.range()]).collect::<String>();
    let (mut body, mut number) = (raw(&parts[..k]), raw(&parts[k..]));
    let inside = |n: Node| parts[k].range().start <= n.range().start && n.range().end <= parts[k].range().end;
    let first = items(e).into_iter().find(|x| matches!(x, Item::Signs(n, ..) | Item::Elem(n) if inside(*n)))?;
    let Item::Signs(own, _, text) = first else { return None };
    if !text.starts_with('#') {
        // Des signes le précèdent dans son run : il s'en détache.
        let What::Signs { look, said, .. } = plain(src, own, "") else { return None };
        if own != parts[k] {
            return None;
        }
        let cut = said.chars().collect::<Vec<_>>().iter().rposition(|c| *c == '#')?;
        body.push_str(&run(&look, &said, 0..cut));
        number = run(&look, &said, cut..usize::MAX) + &raw(&parts[k + 1..]);
    }
    let within = |n: Node| n.children().filter(|c| c.is_element() && !is_m(*c, "argPr")).map(|c| &src[c.range()]).collect::<String>();
    let lines = gathered(&row.body).map_or_else(|| vec![body], |lines| lines.into_iter().map(within).collect());
    let array = array.children().find(|c| is_m(*c, "eqArrPr")).map(|c| src[c.range()].to_string()).unwrap_or_default();
    Some((lines, Tail { array, number }))
}

// ------------------------------------------------------------- le numéro neuf

/// Ses signes sont droits, comme les chiffres.
const LOOK: &str = r#"<m:rPr><m:sty m:val="p"/></m:rPr>"#;

/// Le numéro d'une équation neuve du paragraphe `paragraph` : écrit comme celui de sa
/// plus proche voisine, et compté avec lui.
pub(crate) fn fresh(docx: &mut Docx, paragraph: &str) -> Result<Tail> {
    let Some(home) = rank(docx, paragraph)? else { return err("une équation se numérote dans le corps du texte") };
    let model = docx.model()?;
    let like = nearest(&model, home, &|_, l| l.kind == Kind::Equation && l.label.is_empty());
    let (open, parts, close) = match like {
        Some(k) => alike(docx, &model, k)?,
        None => ("(".into(), vec![counted("Equation")], ")".into()),
    };
    let inside: String = parts
        .iter()
        .map(|(text, code)| match code {
            Some(code) => write_math(code, text, LOOK),
            None => run(LOOK, text, 0..usize::MAX),
        })
        .collect();
    let number = match (open.as_str(), close.as_str()) {
        ("(", ")") => format!("<m:d><m:e>{inside}</m:e></m:d>"),
        ("", _) | (_, "") => inside,
        (a, b) => format!("<m:d><m:dPr><m:begChr m:val=\"{}\"/><m:endChr m:val=\"{}\"/></m:dPr><m:e>{inside}</m:e></m:d>", escape_attr(a), escape_attr(b)),
    };
    Ok(Tail { array: r#"<m:eqArrPr><m:maxDist m:val="1"/></m:eqArrPr>"#.into(), number: format!("<m:r>{}</m:r>{number}", signs("#")) })
}

/// Un morceau de numéro : ce qu'il dit, et le code du champ qui le tient.
type Part = (String, Option<String>);

/// Le premier numéro d'une suite.
fn counted(series: &str) -> Part {
    ("1".into(), Some(format!(r"SEQ {series} \* ARABIC")))
}

/// Comment s'écrit le numéro de l'équation du paragraphe de rang `k` : ce qui l'ouvre,
/// ses morceaux, ce qui le ferme.
fn alike(docx: &mut Docx, model: &DocModel, k: usize) -> Result<(String, Vec<Part>, String)> {
    let p = &model.paragraphs[k];
    let Some(l) = &p.legend else { return err("équation sans numéro") };
    let (digits, end) = (l.digits(), l.at + l.number.chars().count());
    let sign = |k: Option<usize>, set: [char; 2]| k.and_then(|k| p.text.chars().nth(k)).filter(|c| set.contains(c)).map(String::from).unwrap_or_default();
    let (_, src) = docx.story_src(&p.id)?;
    let doc = xml::parse(&src)?;
    let t = target(&src, &doc, &p.id)?;
    // Ce qui précède ses chiffres (« 2. »), puis eux.
    let mut parts: Vec<Part> = Vec::new();
    let mut add = |span: Range<usize>, code: Option<&String>| {
        let (from, to) = (span.start.max(l.at), span.end.min(digits.start));
        if from < to {
            parts.push((part(&p.text, from..to), code.cloned()));
        }
    };
    for (piece, span) in t.inline.pieces.iter().zip(&t.spans) {
        let Some((from, to)) = *span else { continue };
        let Some(number) = piece.math.as_ref().and_then(|f| f.number.as_ref()) else {
            add(from..to, piece.code.as_ref());
            continue;
        };
        let from = to - number.text.chars().count();
        for b in &number.bits {
            add(from + b.chars.start..from + b.chars.end, if let What::Field(code) = &b.what { Some(code) } else { None });
        }
    }
    let own = p.segments.iter().find_map(|s| s.series.as_ref());
    parts.push(own.and_then(|_| code_at(&t, &digits)).map_or_else(|| counted("Equation"), |code| ("1".into(), Some(anew(&Code::read(&code), None)))));
    Ok((sign(l.at.checked_sub(1), ['(', '[']), parts, sign(Some(end), [')', ']'])))
}

/// Le code du champ qui tient les caractères `at` d'un paragraphe.
fn code_at(t: &Target, at: &Range<usize>) -> Option<String> {
    if let Some((number, _)) = within(t, at) {
        return number.code.clone();
    }
    t.inline.pieces.iter().zip(&t.spans).find(|(_, s)| s.is_some_and(|(a, b)| a <= at.start && at.end <= b)).and_then(|(piece, _)| piece.code.clone())
}
