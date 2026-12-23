//! Liens : les lire, les poser, les changer, les retirer.
//!
//! Un lien est un `w:hyperlink` autour de ses runs ; son adresse vit dans les
//! relations de la partie. Il ne se suit pas : en suivi, Word remplace tout le
//! lien par un champ barré et un champ ajouté, et le texte ne se retoucherait
//! plus ici. Le texte qu'on écrit ou qu'on change avec le lien, lui, est suivi
//! comme une frappe.
//!
//! La lecture du champ `HYPERLINK` (ses commutateurs, ses guillemets) reprend
//! celle de wordcraft (`hyperlink_target`, licence MIT).

use crate::edit::{self, LinkSpan, Target, obstacle, target};
use crate::format::{RunProps, format_range};
use crate::structure::{Wrap, cut_point};
use crate::walk::{Kind, Link};
use crate::xml::{self, R, escape_attr, is_w, w_attr};
use crate::{Docx, Result, STYLES, Signature, err, rels_of};
use roxmltree::Node;
use serde::Serialize;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::ops::Range;

const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";
/// Word n'ouvre pas une adresse plus longue.
const LONGEST: usize = 2000;

/// Les adresses que gardent les relations d'une partie.
#[derive(Default)]
pub(crate) struct Links(HashMap<String, String>);

impl Links {
    /// Celles de `part`, dont le texte est `src`.
    pub(crate) fn read(docx: &mut Docx, part: &str, src: &str) -> Result<Links> {
        if !src.contains("<w:hyperlink") {
            return Ok(Links::default());
        }
        let Some(rels) = docx.part(&rels_of(part))? else { return Ok(Links::default()) };
        let Ok(doc) = xml::parse(&rels) else { return Ok(Links::default()) };
        let told = |n: Node, name: &str| n.attribute(name).map(str::to_string);
        let outside = doc.root_element().children().filter(|n| n.attribute("TargetMode") == Some("External"));
        Ok(Links(outside.filter_map(|n| told(n, "Id").zip(told(n, "Target"))).collect()))
    }
}

/// Où mène un lien : son adresse, ou `#signet` dans le document.
pub(crate) fn address_of(link: &Link, links: &Links) -> Option<String> {
    if link.at.is_none() {
        return link.to.clone();
    }
    let url = link.rel.as_ref().and_then(|r| links.0.get(r)).map(String::as_str);
    joined(url, link.to.as_deref())
}

/// Une adresse et le signet qui la précise : il remplace celui qu'elle porte
/// déjà, comme dans Word.
fn joined(url: Option<&str>, anchor: Option<&str>) -> Option<String> {
    let url = url.map(str::trim).filter(|u| !u.is_empty());
    let anchor = anchor.map(|a| a.trim().trim_start_matches('#')).filter(|a| !a.is_empty());
    match (url, anchor) {
        (Some(u), Some(a)) => Some(format!("{}#{a}", u.split_once('#').map_or(u, |(base, _)| base))),
        (Some(u), None) => Some(u.to_string()),
        (None, Some(a)) => Some(format!("#{a}")),
        (None, None) => None,
    }
}

/// Le lien d'un champ `HYPERLINK "adresse" \l "signet"`, d'après son code.
pub(crate) fn of_field(instr: &str) -> Option<Link> {
    // Le code d'un champ court parfois sur des mégaoctets (une citation).
    let is_link = |w: &str| w.eq_ignore_ascii_case("HYPERLINK");
    if !instr.trim_start().get(..9).is_some_and(is_link) {
        return None;
    }
    let words = words(instr);
    let mut words = words.iter().peekable();
    if !words.next().is_some_and(|(w, quoted)| !quoted && is_link(w)) {
        return None;
    }
    let switch = |(w, quoted): &&(String, bool)| !quoted && w.starts_with('\\');
    let (mut url, mut anchor) = (None, None);
    while let Some(word) = words.next() {
        if !switch(&word) {
            url = url.or(Some(word.0.as_str()));
            continue;
        }
        // `\l` nomme un signet, `\o` une bulle, `\t` un cadre, `\*`, `\#` et
        // `\@` un format ; les autres ne prennent rien.
        let name = word.0.to_ascii_lowercase();
        let value = ["\\l", "\\o", "\\t", "\\*", "\\#", "\\@"].contains(&name.as_str()).then(|| words.next_if(|w| !switch(w))).flatten();
        if name == "\\l" {
            anchor = value.map(|(v, _)| v.as_str()).or(anchor);
        }
    }
    Some(Link { at: None, rel: None, to: Some(joined(url, anchor)?) })
}

/// Les mots du code d'un champ, et s'ils étaient entre guillemets (une barre
/// oblique inverse y protège le caractère suivant).
fn words(instr: &str) -> Vec<(String, bool)> {
    let mut out = Vec::new();
    let mut chars = instr.chars().peekable();
    while let Some(c) = chars.next() {
        if c.is_whitespace() {
            continue;
        }
        let mut word = String::new();
        let quoted = c == '"';
        if quoted {
            while let Some(c) = chars.next() {
                match c {
                    '"' => break,
                    '\\' => word.extend(chars.next()),
                    _ => word.push(c),
                }
            }
        } else {
            word.push(c);
            while let Some(c) = chars.next_if(|c| !c.is_whitespace() && *c != '"') {
                word.push(c);
            }
        }
        out.push((word, quoted));
    }
    out
}

/// L'adresse à écrire dans le fichier, d'après ce qu'on a tapé ou collé : un
/// DOI, un nom de site ou un courriel se complètent. Rien d'autre que le web
/// et le courriel : un lien n'ouvre jamais un fichier ni un programme.
pub fn address(typed: &str) -> Result<String> {
    // Une adresse copiée d'un PDF traîne ses fins de ligne et ses traits
    // d'union invisibles.
    let unseen = |c: char| c.is_control() || matches!(c, '\u{AD}' | '\u{200B}'..='\u{200F}' | '\u{2060}' | '\u{FEFF}');
    let s: String = typed.trim().chars().filter(|c| !unseen(*c)).collect();
    let s = s.trim();
    let odd = || err(format!("« {s} » n'est pas une adresse : un site (https://…), un DOI ou un courriel"));
    let whole = if let Some(d) = doi(s) {
        format!("https://doi.org/{}", encoded(d, "#?"))
    } else if let Some((scheme, rest)) = scheme_of(s) {
        match scheme.as_str() {
            "http" | "https" => {
                let Some(rest) = rest.strip_prefix("//") else { return odd() };
                let (host, path) = rest.split_at(rest.find(['/', '?', '#']).unwrap_or(rest.len()));
                if host.is_empty() || host.starts_with(':') || host.contains(|c: char| c.is_whitespace() || "\"<>\\^`{|}".contains(c)) {
                    return odd();
                }
                format!("{scheme}://{host}{}", encoded(path, ""))
            }
            "mailto" if !rest.is_empty() => format!("mailto:{}", encoded(rest, "")),
            "mailto" => return odd(),
            _ => return err("un lien mène à un site (http, https) ou à un courriel, à rien d'autre"),
        }
    } else if s.contains(char::is_whitespace) {
        return odd();
    } else if s.contains('@') && !s.contains('/') {
        format!("mailto:{}", encoded(s, ""))
    } else {
        let s = s.trim_start_matches("//");
        let (host, path) = s.split_at(s.find(['/', '?', '#']).unwrap_or(s.len()));
        if !is_site(host) {
            return odd();
        }
        format!("https://{host}{}", encoded(path, ""))
    };
    if whole.len() > LONGEST {
        return err(format!("adresse trop longue pour Word ({LONGEST} caractères au plus)"));
    }
    Ok(whole)
}

/// Le DOI que dit `s` (`doi:10.5194/…` ou `10.5194/…`).
fn doi(s: &str) -> Option<&str> {
    let d = s.get(..4).filter(|h| h.eq_ignore_ascii_case("doi:")).map_or(s, |_| s[4..].trim_start());
    let (agency, name) = d.strip_prefix("10.")?.split_once('/')?;
    let agency = agency.split('.').next().unwrap_or_default();
    ((4..=9).contains(&agency.len()) && agency.bytes().all(|b| b.is_ascii_digit()) && !name.is_empty() && !d.contains(char::is_whitespace)).then_some(d)
}

/// `https`, `mailto`, `file`… et ce qui suit ; `localhost:8080` n'en a pas.
fn scheme_of(s: &str) -> Option<(String, &str)> {
    let (scheme, rest) = s.split_once(':')?;
    let named = scheme.starts_with(|c: char| c.is_ascii_alphabetic()) && scheme.bytes().all(|b| b.is_ascii_alphanumeric() || b"+-.".contains(&b));
    let port = rest.split(['/', '?', '#']).next().is_some_and(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
    (named && !(port && (scheme.contains('.') || scheme == "localhost"))).then(|| (scheme.to_ascii_lowercase(), rest))
}

/// Un nom de site : des mots séparés de points, le dernier en lettres.
fn is_site(host: &str) -> bool {
    let name = host.rsplit_once(':').filter(|(_, p)| p.bytes().all(|b| b.is_ascii_digit())).map_or(host, |(n, _)| n);
    let labels: Vec<&str> = name.split('.').collect();
    let word = |l: &&str| !l.is_empty() && l.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_');
    name == "localhost" || labels.len() > 1 && labels.iter().all(word) && labels.last().is_some_and(|l| l.chars().count() > 1 && l.chars().all(char::is_alphabetic))
}

/// Ce qu'une adresse ne porte pas tel quel (espaces, guillemets, lettres
/// accentuées, et les signes `also`), écrit `%XX`.
fn encoded(s: &str, also: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if c.is_ascii_graphic() && !"\"<>\\^`{|}".contains(c) && !also.contains(c) {
            out.push(c);
        } else {
            for b in c.encode_utf8(&mut [0; 4]).bytes() {
                let _ = write!(out, "%{b:02X}");
            }
        }
    }
    out
}

#[derive(Debug, Serialize)]
pub struct Linked {
    /// Ce que le lien couvre maintenant du paragraphe.
    pub start: usize,
    pub end: usize,
    /// Son adresse ; absente s'il vient de partir.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Suivis posés par le texte écrit avec lui.
    pub changes: Vec<u32>,
}

/// Met le lien `url` sur les caractères `start..end` ; vide, le retire. Au
/// milieu d'un lien, ou sur une partie de son texte, c'est tout le lien qui
/// change. `text` : ce qu'il affiche ; sans sélection, le texte à écrire
/// (l'adresse, si l'on n'en dit rien).
#[allow(clippy::too_many_arguments)]
pub fn set(docx: &mut Docx, paragraph: &str, start: usize, end: usize, url: &str, text: Option<&str>, tracked: bool, sig: &Signature) -> Result<Linked> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let t = target(&src, &doc, paragraph)?;
    if start > end || end > t.text.chars().count() {
        return err("passage au-delà de la fin du paragraphe");
    }
    let old = t.links().into_iter().find(|l| l.holds(start, end));
    let (start, end) = old.as_ref().map_or((start, end), |l| (l.start, l.end));
    check(&t, start, end)?;
    let shown: String = t.text.chars().skip(start).take(end - start).collect();
    drop(doc);

    let Some(typed) = Some(url.trim()).filter(|u| !u.is_empty()) else {
        let Some(old) = old else { return err("pas de lien à cet endroit") };
        unwrap(docx, &story.part, &src, &old)?;
        look(docx, paragraph, start, end, "", sig)?;
        return Ok(Linked { start, end, url: None, changes: Vec::new() });
    };
    let links = Links::read(docx, &story.part, &src)?;
    let link_at = |l: &LinkSpan| t.inline.pieces.iter().filter_map(|p| p.link.as_ref()).find(|x| x.at.as_ref() == Some(&l.at)).cloned();
    let before = old.as_ref().and_then(link_at).and_then(|l| address_of(&l, &links));
    // Inchangée, l'adresse reste telle que Word l'a écrite.
    let url = match typed.strip_prefix('#') {
        _ if before.as_deref() == Some(typed) => typed.to_string(),
        Some(name) => format!("#{}", bookmark(docx, name)?),
        None => address(typed)?,
    };
    // Tout est vérifié : le texte d'abord, dans le lien s'il existe déjà.
    let wanted = text.map(|t| t.replace(['\r', '\n'], " ")).filter(|t| !t.trim().is_empty()).or_else(|| (start == end).then(|| typed.to_string()));
    let mut changes = Vec::new();
    let mut end = end;
    if let Some(text) = wanted.filter(|t| *t != shown) {
        if t.inline.pieces.iter().zip(&t.spans).any(|(p, s)| s.is_some_and(|(a, b)| a < end && b > start) && p.unit.is_some()) {
            return err("ce texte tient une figure, une note ou un champ : il ne se récrit pas ici");
        }
        changes = edit::replace_range(docx, paragraph, start, end, &text, tracked, sig)?.changes;
        end = start + text.chars().count();
    }
    if old.is_none() {
        let style = style(docx)?;
        look(docx, paragraph, start, end, &style, sig)?;
    }
    if before.as_ref() != Some(&url) {
        wrap(docx, paragraph, start, end, &url)?;
    }
    Ok(Linked { start, end, url: Some(url), changes })
}

/// Ce passage peut-il porter un lien, ou le perdre ?
fn check(t: &Target, start: usize, end: usize) -> Result<()> {
    for (p, span) in t.inline.pieces.iter().zip(&t.spans) {
        if !span.is_some_and(|(a, b)| a < end && b > start) {
            continue;
        }
        if p.link.as_ref().is_some_and(|l| l.at.is_none()) {
            return err("ce lien est un champ de Word : il se change dans Word");
        }
        if p.run.is_none() && p.unit.is_none() && !matches!(p.kind, Kind::Object(_)) {
            return err(format!("ce passage touche {} : pas de lien ici", obstacle(p)));
        }
    }
    Ok(())
}

/// L'allure d'un lien (`style`), ou son retrait s'il est vide.
fn look(docx: &mut Docx, paragraph: &str, start: usize, end: usize, style: &str, sig: &Signature) -> Result<()> {
    if start < end {
        format_range(docx, paragraph, start, end, &RunProps { linked: Some(style.to_string()), ..RunProps::default() }, false, sig)?;
    }
    Ok(())
}

/// Retire les balises du lien, et garde ce qu'il tenait.
fn unwrap(docx: &mut Docx, part: &str, src: &str, link: &LinkSpan) -> Result<()> {
    let (open, close) = tags(src, &link.at);
    let out = xml::splice(src, vec![(open, String::new()), (close, String::new())])?;
    docx.set_part(part, out);
    Ok(())
}

/// Où sont les deux balises du `w:hyperlink` qui occupe `at`.
fn tags(src: &str, at: &Range<usize>) -> (Range<usize>, Range<usize>) {
    let raw = &src[at.clone()];
    // Une valeur d'attribut ne porte jamais de `<` ; elle peut porter un `>`.
    let open = raw[1..].find('<').map_or(raw.len(), |i| raw[..i + 1].rfind('>').map_or(raw.len(), |j| j + 1));
    let close = raw.rfind("</").unwrap_or(raw.len());
    (at.start..at.start + open, at.start + close..at.end)
}

/// Entoure `start..end` d'un lien. Ceux qu'il couvre s'en vont ; celui qu'il
/// entame garde son autre moitié.
fn wrap(docx: &mut Docx, paragraph: &str, start: usize, end: usize, url: &str) -> Result<()> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let t = target(&src, &doc, paragraph)?;
    let p = t.node_in(&doc)?;
    let r = doc.root_element().lookup_prefix(R).map(str::to_string);
    let tag = match url.strip_prefix('#') {
        Some(name) => format!("<w:hyperlink w:anchor=\"{}\" w:history=\"1\">", escape_attr(name)),
        None => {
            let id = docx.add_address(&story.part, REL, url)?;
            match r {
                Some(r) => format!("<w:hyperlink {r}:id=\"{id}\" w:history=\"1\">"),
                None => format!("<w:hyperlink xmlns:r=\"{R}\" r:id=\"{id}\" w:history=\"1\">"),
            }
        }
    };
    if let Some(old) = t.links().into_iter().find(|l| l.holds(start, end)) {
        docx.set_part(&story.part, xml::splice(&src, vec![(tags(&src, &old.at).0, tag)])?);
        return Ok(());
    }
    let (a, b) = (cut_point(&src, p, &t, start)?, cut_point(&src, p, &t, end)?);
    let ids = edit::next_ids(docx, (a.wraps.len() + b.wraps.len()) as u32)?;
    if a.run.is_some() || b.run.is_some() || a.pos > b.pos {
        return err("lien impossible à cet endroit");
    }
    // Un lien n'en contient pas un autre : celui que coupe le début ne se
    // rouvre pas dans le nouveau, celui que coupe la fin ne s'y ferme pas.
    let other = |w: &Wrap| w.name != "hyperlink";
    let (before, after) = ids.split_at(a.wraps.len());
    let opening = format!("{}{tag}{}", a.shut(|_| true), a.again(before, other));
    let closing = format!("{}</w:hyperlink>{}", b.shut(other), b.again(after, |_| true));
    let mut edits = vec![(a.pos..a.pos, opening), (b.pos..b.pos, closing)];
    for l in p.descendants().filter(|n| is_w(*n, "hyperlink")) {
        let (open, close) = tags(&src, &l.range());
        edits.extend([open, close].into_iter().filter(|t| a.pos <= t.start && t.end <= b.pos && !t.is_empty()).map(|t| (t, String::new())));
    }
    docx.set_part(&story.part, xml::splice(&src, edits)?);
    Ok(())
}

/// Le signet `name` du document, tel qu'il s'y écrit.
fn bookmark(docx: &mut Docx, name: &str) -> Result<String> {
    for part in docx.story_parts() {
        let Some(src) = docx.part(&part)?.filter(|s| s.contains("<w:bookmarkStart")) else { continue };
        let doc = xml::parse(&src)?;
        if let Some(found) = doc.descendants().filter(|n| is_w(*n, "bookmarkStart")).filter_map(|n| w_attr(n, "name")).find(|n| n.eq_ignore_ascii_case(name)) {
            return Ok(found.to_string());
        }
    }
    err(format!("aucun signet « {name} » dans le document"))
}

/// Le style « Hyperlink » du document, sous son identifiant (`Lienhypertexte`
/// dans un Word français) ; écrit comme Word s'il manque.
fn style(docx: &mut Docx) -> Result<String> {
    const ID: &str = "Hyperlink";
    let sheet = docx.sheet()?;
    let styles = sheet.styles();
    if let Some(id) = styles.named("hyperlink") {
        return Ok(id.to_string());
    }
    let Some(src) = docx.part(STYLES)? else { return Ok(ID.into()) };
    let Some(end) = src.rfind("</w:styles>").filter(|_| styles.name_of(ID).is_none()) else { return Ok(ID.into()) };
    let base = styles.named("default paragraph font").map(|d| format!("<w:basedOn w:val=\"{}\"/>", escape_attr(d))).unwrap_or_default();
    let made = format!(
        r#"<w:style w:type="character" w:styleId="{ID}"><w:name w:val="Hyperlink"/>{base}<w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="0563C1" w:themeColor="hyperlink"/><w:u w:val="single"/></w:rPr></w:style>"#
    );
    docx.set_part(STYLES, format!("{}{made}{}", &src[..end], &src[end..]));
    Ok(ID.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn un_champ_hyperlink_dit_ou_il_mene() {
        for (code, want) in [
            (r#" HYPERLINK "http://exemple.ca" \l "titre" "#, Some("http://exemple.ca#titre")),
            (r#"HYPERLINK \l "_Toc1""#, Some("#_Toc1")),
            ("HYPERLINK https://exemple.ca/b", Some("https://exemple.ca/b")),
            (r#"HYPERLINK"http://exemple.ca""#, Some("http://exemple.ca")),
            (r#"HYPERLINK "C:\\Données\\carte.tif""#, Some(r"C:\Données\carte.tif")),
            (r#"hyperlink \o "Une bulle" \t "_blank" "https://exemple.ca/""#, Some("https://exemple.ca/")),
            (r#"HYPERLINK "http://exemple.ca/#a" \l "b""#, Some("http://exemple.ca/#b")),
            (r#"HYPERLINK "http://exemple.ca" \l \o "bulle""#, Some("http://exemple.ca")),
            (r#"HYPERLINK "" \o "bulle""#, None),
            ("HYPERLINKS x", None),
            ("PAGEREF _Toc1 \\h", None),
            ("ab日本語", None),
            ("", None),
        ] {
            assert_eq!(of_field(code).and_then(|l| l.to).as_deref(), want, "{code}");
        }
    }

    #[test]
    fn une_adresse_se_complete() {
        for (typed, want) in [
            ("https://exemple.ca/a?b=1&c#d", "https://exemple.ca/a?b=1&c#d"),
            (" HTTP://Exemple.ca ", "http://Exemple.ca"),
            ("exemple.ca", "https://exemple.ca"),
            ("www.exemple.ca/données%20brutes", "https://www.exemple.ca/donn%C3%A9es%20brutes"),
            ("https://exemple.ca/deux mots", "https://exemple.ca/deux%20mots"),
            ("//exemple.ca/x", "https://exemple.ca/x"),
            ("localhost:8080/essai", "https://localhost:8080/essai"),
            ("exemple.ca:8443", "https://exemple.ca:8443"),
            ("doi:10.5194/tc-14-1-2020", "https://doi.org/10.5194/tc-14-1-2020"),
            ("DOI: 10.5194/tc-14-1-2020", "https://doi.org/10.5194/tc-14-1-2020"),
            ("10.1002/(SICI)1097<1::AID>3.0.CO;2-#", "https://doi.org/10.1002/(SICI)1097%3C1::AID%3E3.0.CO;2-%23"),
            ("https://doi.org/10.5194/\ntc-14\u{AD}-1", "https://doi.org/10.5194/tc-14-1"),
            ("marie.roy@exemple.ca", "mailto:marie.roy@exemple.ca"),
            ("mailto:marie.roy@exemple.ca?subject=Relecture du texte", "mailto:marie.roy@exemple.ca?subject=Relecture%20du%20texte"),
        ] {
            assert_eq!(address(typed).unwrap(), want, "{typed}");
        }
        for odd in ["", "glacier", "voir la figure", "https://", "https:///x", "https://a b.ca", "10.5194", "1.5", "a..b", "3.14/2", "mailto:"] {
            assert!(address(odd).unwrap_err().0.contains("n'est pas une adresse"), "{odd}");
        }
        for elsewhere in ["file:///etc/passwd", "javascript:alert(1)", "C:\\carte.tif", "ftp://exemple.ca", "data:text/html,x", "java\nscript:alert(1)"] {
            assert!(address(elsewhere).unwrap_err().0.contains("à rien d'autre"), "{elsewhere}");
        }
        assert!(address(&format!("https://exemple.ca/{}", "a".repeat(LONGEST))).unwrap_err().0.contains("trop longue"));
    }

    #[test]
    fn les_balises_d_un_lien_meme_vide_ou_seul() {
        for (raw, open, close) in [("<w:hyperlink a=\"x>y\"><w:r/></w:hyperlink>", 21, 27), ("<w:hyperlink/>", 14, 14), ("<w:hyperlink></w:hyperlink>", 13, 13)] {
            let src = format!("..{raw}..");
            let (a, b) = tags(&src, &(2..2 + raw.len()));
            assert_eq!((a.len(), b.start - 2, b.end), (open, close, 2 + raw.len()), "{raw}");
        }
    }
}
