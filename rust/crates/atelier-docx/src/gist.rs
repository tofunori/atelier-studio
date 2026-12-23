//! En quelques mots : ce qu'une retouche a écrit ou retiré, et qui a laissé
//! un document arrivé de l'extérieur.

use crate::model::change_kind;
use crate::xml::{self, id_of, w_attr};
use crate::{COMMENTS, Docx};
use std::collections::{HashMap, HashSet};
use std::ops::Range;

/// Assez pour reconnaître un passage, sans recopier le document.
const LONG: usize = 90;

/// Ce qu'une retouche a écrit ; `gone` : ce qu'elle a retiré.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Gist {
    pub text: String,
    pub gone: bool,
}

/// Ce qui sépare deux états d'un document : le texte d'un commentaire s'il a
/// changé, sinon celui du corps. Vide quand rien ne se lit (un tableau, une
/// figure) : le nom de la retouche suffit.
pub(crate) fn between(before: &Docx, after: &Docx) -> Gist {
    let (a, b) = (before.glance(COMMENTS).unwrap_or_default(), after.glance(COMMENTS).unwrap_or_default());
    if a != b
        && let Some(g) = of(&a, &b)
    {
        return g;
    }
    of(before.document_xml(), after.document_xml()).unwrap_or_default()
}

/// Longueur du début commun, sans couper un caractère.
fn common_start(a: &[u8], b: &[u8]) -> usize {
    const STEP: usize = 4096;
    let n = a.len().min(b.len());
    let mut at = 0;
    while at + STEP <= n && a[at..at + STEP] == b[at..at + STEP] {
        at += STEP;
    }
    while at < n && a[at] == b[at] {
        at += 1;
    }
    at
}

fn common_end(a: &[u8], b: &[u8], max: usize) -> usize {
    const STEP: usize = 4096;
    let mut n = 0;
    while n + STEP <= max && a[a.len() - n - STEP..a.len() - n] == b[b.len() - n - STEP..b.len() - n] {
        n += STEP;
    }
    while n < max && a[a.len() - n - 1] == b[b.len() - n - 1] {
        n += 1;
    }
    n
}

/// La fenêtre qui a changé, dans chacun des deux textes.
fn window(a: &str, b: &str) -> Option<(Range<usize>, Range<usize>)> {
    if a == b {
        return None;
    }
    let mut start = common_start(a.as_bytes(), b.as_bytes());
    while !a.is_char_boundary(start) || !b.is_char_boundary(start) {
        start -= 1;
    }
    let mut end = common_end(a.as_bytes(), b.as_bytes(), a.len().min(b.len()) - start);
    while !a.is_char_boundary(a.len() - end) || !b.is_char_boundary(b.len() - end) {
        end -= 1;
    }
    Some((start..a.len() - end, start..b.len() - end))
}

#[derive(Clone, Copy, PartialEq)]
enum Ink {
    /// Hors du texte du document.
    None,
    Text,
    /// Texte barré en suivi.
    Struck,
}

fn ink_of(tag: &str) -> Ink {
    if tag.ends_with("/>") || tag.starts_with("</") {
        return Ink::None;
    }
    match tag[1..].split([' ', '>', '\n', '\t', '\r']).next() {
        Some("w:t") => Ink::Text,
        Some("w:delText") => Ink::Struck,
        _ => Ink::None,
    }
}

/// Où l'on est, à la position `at` : dans le texte de quel élément, et où ce
/// texte commence ; ou dans une balise, et où elle commence.
fn standing(xml: &str, at: usize) -> (Ink, usize, bool) {
    let head = &xml[..at];
    match (head.rfind('<'), head.rfind('>')) {
        (Some(lt), gt) if gt.is_none_or(|gt| lt > gt) => (Ink::None, lt, true),
        (Some(lt), Some(gt)) => (ink_of(&xml[lt..=gt]), gt + 1, false),
        _ => (Ink::None, at, false),
    }
}

fn unescape(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

/// Le texte écrit, et le texte barré, d'une fenêtre du XML.
fn inks(xml: &str, range: Range<usize>) -> (String, String) {
    let (mut ink, from, inside) = standing(xml, range.start);
    let mut at = if inside { from } else { range.start };
    let (mut text, mut struck) = (String::new(), String::new());
    while at < range.end {
        let rest = &xml[at..];
        if rest.starts_with('<') {
            let Some(close) = rest.find('>') else { break };
            let tag = &rest[..=close];
            ink = ink_of(tag);
            // Un paragraphe, une cellule ou un saut de ligne sépare les mots.
            if tag.starts_with("</w:p>") || tag.starts_with("<w:br") || tag.starts_with("<w:tab/") {
                text.push(' ');
                struck.push(' ');
            }
            at += close + 1;
        } else {
            let next = rest.find('<').unwrap_or(rest.len()).min(range.end - at);
            let piece = unescape(&rest[..next]);
            match ink {
                Ink::Text => text.push_str(&piece),
                Ink::Struck => struck.push_str(&piece),
                Ink::None => {}
            }
            at += next;
        }
    }
    (text, struck)
}

/// Une balise qui sépare deux mots.
fn parts_words(tag: &str) -> bool {
    let name = tag.trim_start_matches(['<', '/']).split([' ', '>', '/', '\n', '\t', '\r']).next().unwrap_or("");
    matches!(name, "w:p" | "w:tab" | "w:br" | "w:cr" | "w:tc" | "w:tbl" | "w:drawing" | "w:pict" | "m:oMath")
}

/// Les lettres collées avant `at`, à travers les balises et le texte barré :
/// le début du mot où l'on se trouve.
fn word_before(xml: &str, at: usize) -> String {
    let (_, from, inside) = standing(xml, at);
    let mut end = if inside { from } else { at };
    let mut word = String::new();
    loop {
        let head = &xml[..end];
        if head.ends_with('>') {
            let Some(lt) = head.rfind('<').filter(|lt| !parts_words(&head[*lt..])) else { break };
            end = lt;
            continue;
        }
        let (ink, from, _) = standing(xml, end);
        let text = &xml[from..end];
        if ink == Ink::Text {
            let tail = text.len() - text.chars().rev().take_while(|c| c.is_alphanumeric()).map(char::len_utf8).sum::<usize>();
            word.insert_str(0, &text[tail..]);
            if tail > 0 {
                break;
            }
        }
        if from == 0 || from == end {
            break;
        }
        end = from;
    }
    word
}

/// Les lettres collées après `at` : la fin du mot.
fn word_after(xml: &str, at: usize) -> String {
    let (mut ink, from, inside) = standing(xml, at);
    let mut at = if inside { from } else { at };
    let mut word = String::new();
    while at < xml.len() {
        let rest = &xml[at..];
        if rest.starts_with('<') {
            let Some(close) = rest.find('>').filter(|c| !parts_words(&rest[..=*c])) else { break };
            ink = ink_of(&rest[..=close]);
            at += close + 1;
            continue;
        }
        let text = &rest[..rest.find('<').unwrap_or(rest.len())];
        if ink == Ink::Text {
            let head: String = text.chars().take_while(|c| c.is_alphanumeric()).collect();
            word.push_str(&head);
            if head.len() < text.len() {
                break;
            }
        }
        at += text.len();
    }
    word
}

/// Longueur de ce que deux suites de caractères ont de commun à leur tête.
fn common(a: impl Iterator<Item = char>, b: impl Iterator<Item = char>) -> usize {
    a.zip(b).take_while(|(x, y)| x == y).map(|(x, _)| x.len_utf8()).sum()
}

/// Longueur des lettres qui ouvrent une suite de caractères.
fn letters(chars: impl Iterator<Item = char>) -> usize {
    chars.take_while(|c| c.is_alphanumeric()).map(char::len_utf8).sum()
}

/// Ce que deux textes ne partagent pas, une fois ôtés leur début et leur fin
/// communs. La fenêtre du XML peut être bien plus large que ce qui a été
/// écrit : un identifiant donné au paragraphe l'ouvre dès sa balise.
fn apart(new: &str, old: &str) -> (Range<usize>, Range<usize>) {
    let head = common(new.chars(), old.chars());
    let tail = common(new[head..].chars().rev(), old[head..].chars().rev());
    (head..new.len() - tail, head..old.len() - tail)
}

/// Le passage `r` de `text`, le contenu de la fenêtre `at` du XML, complété
/// des mots qu'il coupe à ses bords (vide : le mot où il tombe).
fn whole_words(xml: &str, at: Range<usize>, text: &str, r: Range<usize>) -> String {
    let cuts = |c: Option<char>| c.is_none_or(char::is_alphanumeric);
    let (first, last) = (cuts(text[r.clone()].chars().next()), cuts(text[r.clone()].chars().next_back()));
    let from = r.start - if first { letters(text[..r.start].chars().rev()) } else { 0 };
    let to = r.end + if last { letters(text[r.end..].chars()) } else { 0 };
    // Un mot que la fenêtre elle-même coupe se lit dans le XML.
    let before = if first && from == 0 { word_before(xml, at.start) } else { String::new() };
    let after = if last && to == text.len() { word_after(xml, at.end) } else { String::new() };
    format!("{before}{}{after}", &text[from..to])
}

/// Le texte du premier passage qui suit `at`, dans le même paragraphe : ce
/// que vise un changement de mise en forme.
fn text_after(xml: &str, at: usize) -> String {
    let rest = &xml[at..];
    let rest = &rest[..rest.find("</w:p>").unwrap_or(rest.len())];
    let run = &rest[..rest.find("</w:r>").unwrap_or(rest.len())];
    inks(run, 0..run.len()).0
}

/// Sur une ligne, et pas plus long qu'il ne faut.
fn tidy(s: &str) -> String {
    let words = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if words.chars().count() <= LONG {
        return words;
    }
    let cut: String = words.chars().take(LONG).collect();
    let at = cut.rfind(' ').filter(|i| *i > LONG / 2).unwrap_or(cut.len());
    format!("{}…", cut[..at].trim_end())
}

/// Ce que `after` a de plus que `before`, sinon ce qu'il a de moins.
fn of(before: &str, after: &str) -> Option<Gist> {
    let (a, b) = window(before, after)?;
    let ((new, struck), (old, was_struck)) = (inks(after, b.clone()), inks(before, a));
    let says = |text: &str, gone: bool| Some(Gist { text: tidy(text), gone }).filter(|g| !g.text.is_empty());
    let (wrote, lost) = apart(&new, &old);
    if !new[wrote.clone()].trim().is_empty() {
        return says(&whole_words(after, b, &new, wrote), false);
    }
    let (cut, uncut) = apart(&struck, &was_struck);
    if !struck[cut.clone()].trim().is_empty() {
        return says(&struck[cut], true);
    }
    let lost = old[lost].trim();
    if !lost.is_empty() {
        // Une lettre retirée d'un mot : le mot qui reste en dit plus.
        let left = whole_words(after, b, &new, wrote);
        return if left.trim().is_empty() || lost.contains(char::is_whitespace) { says(lost, true) } else { says(&left, false) };
    }
    if new.trim().is_empty() && !was_struck[uncut.clone()].trim().is_empty() {
        return says(&was_struck[uncut], true);
    }
    says(&new, false).or_else(|| says(&text_after(after, b.end), false))
}

/// Un document arrivé de l'extérieur : qui l'a enregistré, avec quoi, et les
/// suivis et commentaires qu'il porte à son nom.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Arrival {
    pub author: String,
    pub app: String,
    pub changes: u32,
    pub comments: u32,
}

/// Texte du premier élément de ce nom, sans regarder son préfixe.
fn element(xml: &str, name: &str) -> String {
    xml::parse(xml)
        .ok()
        .and_then(|d| d.descendants().find(|n| n.tag_name().name() == name).and_then(|n| n.text()).map(|t| t.trim().to_string()))
        .unwrap_or_default()
}

pub(crate) fn arrival(docx: &Docx) -> Arrival {
    let core = docx.glance("docProps/core.xml").unwrap_or_default();
    let app = element(&docx.glance("docProps/app.xml").unwrap_or_default(), "Application");
    let app = if app.contains("Word") { "Word".to_string() } else { app.split(['/', ' ']).next().unwrap_or("").chars().take(30).collect() };
    let mut author: String = element(&core, "lastModifiedBy").chars().take(80).collect();
    // Les suivis et les commentaires de chacun.
    let mut by: HashMap<String, (u32, u32)> = HashMap::new();
    let mut seen: HashSet<u32> = HashSet::new();
    for part in docx.story_parts() {
        let Some(text) = docx.glance(&part) else { continue };
        let Ok(doc) = xml::parse(&text) else { continue };
        for n in doc.descendants().filter(|n| n.is_element() && change_kind(*n).is_some()) {
            if seen.insert(id_of(n).unwrap_or(0)) {
                by.entry(w_attr(n, "author").unwrap_or("").to_string()).or_default().0 += 1;
            }
        }
    }
    if let Some(text) = docx.glance(COMMENTS)
        && let Ok(doc) = xml::parse(&text)
    {
        for c in doc.root_element().children().filter(|n| xml::is_w(*n, "comment")) {
            by.entry(w_attr(c, "author").unwrap_or("").to_string()).or_default().1 += 1;
        }
    }
    // Un fichier sans nom d'auteur : celui qui y a le plus écrit.
    if author.is_empty() {
        author = by.iter().filter(|(a, _)| !a.is_empty()).max_by_key(|(a, (x, y))| (x + y, std::cmp::Reverse(a.as_str()))).map(|(a, _)| a.clone()).unwrap_or_default();
    }
    let (changes, comments) = by.get(&author).copied().unwrap_or_default();
    Arrival { author, app, changes, comments }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gist(a: &str, b: &str) -> (String, bool) {
        let wrap = |s: &str| format!("<w:document><w:body><w:p><w:r><w:t>Le début. </w:t></w:r>{s}<w:r><w:t> La fin.</w:t></w:r></w:p></w:body></w:document>");
        let g = of(&wrap(a), &wrap(b)).unwrap_or_default();
        (g.text, g.gone)
    }

    fn run(t: &str) -> String {
        format!("<w:r><w:t>{t}</w:t></w:r>")
    }

    #[test]
    fn a_typed_word_reads_whole() {
        assert_eq!(gist(&run("la gla"), &run("la glacier fond")), ("glacier fond".into(), false));
        assert_eq!(gist(&run("le glacier"), &run("le glacier estival")), ("estival".into(), false));
        assert_eq!(gist(&run("a &lt; b"), &run("a &lt; b &amp; c")), ("& c".into(), false));
        assert_eq!(gist(&run("été"), &run("été é")), ("é".into(), false), "jamais coupé au milieu d'un caractère");
    }

    #[test]
    fn a_tracked_edit_reads_like_a_plain_one() {
        let cut = r#"<w:r><w:t>la </w:t></w:r><w:del w:id="1"><w:r><w:delText>fonte</w:delText></w:r></w:del><w:r><w:t> du glacier</w:t></w:r>"#;
        assert_eq!(gist(&run("la fonte du glacier"), cut), ("fonte".into(), true));
        let swap = r#"<w:r><w:t>la </w:t></w:r><w:del w:id="1"><w:r><w:delText>fonte</w:delText></w:r></w:del><w:ins w:id="2"><w:r><w:t>perte</w:t></w:r></w:ins><w:r><w:t> du glacier</w:t></w:r>"#;
        assert_eq!(gist(&run("la fonte du glacier"), swap), ("perte".into(), false));
        let more = r#"<w:r><w:t>la fonte</w:t></w:r><w:ins w:id="2"><w:r><w:t> estivale</w:t></w:r></w:ins>"#;
        assert_eq!(gist(&run("la fonte"), more), ("estivale".into(), false));
        let longer = r#"<w:r><w:t>la font</w:t></w:r><w:ins w:id="2"><w:r><w:t>e</w:t></w:r></w:ins>"#;
        assert_eq!(gist(&run("la font"), longer), ("fonte".into(), false));
    }

    #[test]
    fn a_decision_names_the_passage_it_settles() {
        let ins = r#"<w:ins w:id="2"><w:r><w:t>perte nette</w:t></w:r></w:ins>"#;
        let del = r#"<w:del w:id="2"><w:r><w:delText>perte nette</w:delText></w:r></w:del>"#;
        assert_eq!(gist(ins, &run("perte nette")), ("perte nette".into(), false), "ajout accepté");
        assert_eq!(gist(ins, ""), ("perte nette".into(), true), "ajout refusé");
        assert_eq!(gist(del, ""), ("perte nette".into(), true), "suppression acceptée");
        assert_eq!(gist(del, &run("perte nette")), ("perte nette".into(), false), "suppression refusée");
    }

    #[test]
    fn a_removed_letter_shows_the_word_left() {
        assert_eq!(gist(&run("les glaciers"), &run("les glacier")), ("glacier".into(), false));
        assert_eq!(gist(&run("les grands glaciers"), &run("les ")), ("grands glaciers".into(), true));
    }

    #[test]
    fn what_stands_around_a_change_stays_out_of_it() {
        // Un paragraphe qui reçoit un identifiant en même temps que la
        // retouche : la fenêtre s'ouvre dès sa balise.
        let of = |before: &str, after: &str| {
            let doc = |id: &str, s: &str| format!("<w:document><w:body><w:p{id}>{s}<w:r><w:t> La fin.</w:t></w:r></w:p></w:body></w:document>");
            let g = of(&doc("", before), &doc(r#" w14:paraId="0000002A""#, after)).unwrap_or_default();
            (g.text, g.gone)
        };
        assert_eq!(of(&run("Au bord du glacier"), &run("Au bord du grand glacier")), ("grand".into(), false));
        assert_eq!(of(&run("les glaciers"), &run("les glacier")), ("glacier".into(), false));
        assert_eq!(of(&run("Au bord du grand glacier"), &run("Au glacier")), ("bord du grand".into(), true));
        let kept = r#"<w:del w:id="1"><w:r><w:delText>été</w:delText></w:r></w:del>"#;
        let cut = r#"<w:r><w:t>la </w:t></w:r><w:del w:id="2"><w:r><w:delText>fonte</w:delText></w:r></w:del>"#;
        assert_eq!(of(&format!("{kept}{}", run("la fonte")), &format!("{kept}{cut}")), ("fonte".into(), true), "pas ce qui était déjà barré");
        assert_eq!(of(&run("mot clé"), &run("mot clé")), ("mot clé".into(), false));
    }

    #[test]
    fn a_reply_reads_alone() {
        // Les commentaires d'un fichier sans identifiants en reçoivent tous un.
        let note = |id: &str, t: &str| format!(r#"<w:comment w:id="1"><w:p{id}>{}</w:p></w:comment>"#, run(t));
        let before = format!("<w:comments>{}{}</w:comments>", note("", "Une référence ?"), note("", "Laquelle ?"));
        let after = format!("<w:comments>{}{}{}</w:comments>", note(r#" w14:paraId="1""#, "Une référence ?"), note(r#" w14:paraId="2""#, "Laquelle ?"), note(r#" w14:paraId="3""#, "C'est fait."));
        assert_eq!(of(&before, &after), Some(Gist { text: "C'est fait.".into(), gone: false }));
    }

    #[test]
    fn formatting_names_the_passage_it_dresses() {
        assert_eq!(gist("<w:r><w:rPr></w:rPr><w:t>mot clé</w:t></w:r>", "<w:r><w:rPr><w:b/></w:rPr><w:t>mot clé</w:t></w:r>"), ("mot clé".into(), false));
        assert_eq!(gist("", "<w:tbl><w:tr/></w:tbl>"), ("La fin.".into(), false));
    }

    #[test]
    fn a_long_passage_is_cut_at_a_word() {
        let long = "mot ".repeat(60);
        let (t, _) = gist("", &run(&long));
        assert!(t.ends_with("mot…") && t.chars().count() <= LONG + 1, "{t}");
    }

    #[test]
    fn nothing_changed_says_nothing() {
        assert_eq!(gist(&run("un"), &run("un")), (String::new(), false));
    }
}
