//! Le renvoi : ce que dit le .tex, posé en suivi dans le dernier Word du
//! relecteur. Documents fabriqués ici, personnes et ouvrages fictifs.

mod common;

use atelier_docx::feedback::{self, Carried, Label, Reference, TexText};
use atelier_docx::review::{Decision, decide_all};
use atelier_docx::{Docx, check, math};
use common::*;
use std::path::{Path, PathBuf};

const RELS: &str = "word/_rels/document.xml.rels";
const NS: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" xmlns:w15=\"http://schemas.microsoft.com/office/word/2012/wordml\"";

/// Les adresses et les notes de bas de page d'un document.
#[derive(Default)]
struct Extras {
    links: Vec<String>,
    notes: Vec<String>,
}

/// Ce passage de Word : `/italique/`, `‡gras‡`, `_{indice}`, `^{exposant}`,
/// `$équation$`, `<adresse>`, `<#lien vers un endroit du document>`,
/// `{1:passage}` sous le commentaire 1, `«champ»` (un renvoi, ou une citation
/// de Zotero), `‹contrôle de contenu›`, où l'on n'écrit pas, `†note de bas de
/// page†`.
fn runs(text: &str, more: &mut Extras) -> String {
    const TEXT: &str = "<w:t xml:space=\"preserve\">";
    let run = |look: &str, t: &str| if t.is_empty() { String::new() } else { format!("<w:r><w:rPr>{look}</w:rPr>{TEXT}{}</w:t></w:r>", t.replace('\t', &format!("</w:t><w:tab/>{TEXT}"))) };
    let Some(at) = text.find(['/', '‡', '_', '^', '$', '<', '{', '«', '‹', '†']) else { return run("", text) };
    let (before, rest) = text.split_at(at);
    let marks = [("/", "/"), ("‡", "‡"), ("_{", "}"), ("^{", "}"), ("$", "$"), ("<", ">"), ("«", "»"), ("‹", "›"), ("†", "†"), ("{", "}")];
    let (open, close) = marks.into_iter().find(|m| rest.starts_with(m.0)).unwrap();
    let (inner, after) = rest[open.len()..].split_once(close).unwrap();
    let inside = match open {
        "/" => run("<w:i/>", inner),
        "‡" => run("<w:b/>", inner),
        "_{" => run("<w:vertAlign w:val=\"subscript\"/>", inner),
        "^{" => run("<w:vertAlign w:val=\"superscript\"/>", inner),
        "$" => format!("<m:oMath xmlns:m=\"http://schemas.openxmlformats.org/officeDocument/2006/math\">{}</m:oMath>", omml(inner)),
        "<" if inner.starts_with('#') => format!("<w:hyperlink w:anchor=\"Section\">{}</w:hyperlink>", run("", &inner[1..])),
        "<" => {
            more.links.push(inner.into());
            format!("<w:hyperlink r:id=\"rIdL{}\">{}</w:hyperlink>", more.links.len(), run("", inner))
        }
        "«" => {
            let mark = |kind: &str| format!("<w:r><w:fldChar w:fldCharType=\"{kind}\"/></w:r>");
            let code = if inner.starts_with('(') { "ADDIN ZOTERO_ITEM CSL_CITATION {}" } else { "REF _Ref1 \\h" };
            format!("{}<w:r><w:instrText>{code}</w:instrText></w:r>{}{}{}", mark("begin"), mark("separate"), run("", inner), mark("end"))
        }
        "†" => {
            more.notes.push(run("", inner));
            format!("<w:r><w:footnoteReference w:id=\"{}\"/></w:r>", more.notes.len())
        }
        "‹" => format!("<w:sdt><w:sdtPr/><w:sdtContent>{}</w:sdtContent></w:sdt>", run("", inner)),
        _ => {
            let (id, under) = inner.split_once(':').unwrap();
            format!("<w:commentRangeStart w:id=\"{id}\"/>{}<w:commentRangeEnd w:id=\"{id}\"/><w:r><w:commentReference w:id=\"{id}\"/></w:r>", run("", under))
        }
    };
    format!("{}{inside}{}", run("", before), runs(after, more))
}

fn omml(latex: &str) -> String {
    let all = math::from_latex(latex);
    let from = all.find('>').unwrap() + 1;
    all[from..all.rfind("</").unwrap()].to_string()
}

/// Le Word du relecteur : `% Titre du document`, `@ Date`, `# Titre`,
/// `^ Légende`, `* Référence`, sinon du texte ; une ligne de `|` fait une
/// rangée d'un tableau.
fn word(paras: &[&str]) -> Docx {
    let (mut more, mut table) = (Extras::default(), String::new());
    let mut body: Vec<String> = Vec::new();
    for p in paras {
        if let Some(cells) = p.strip_prefix("| ") {
            let cells: String = cells.split(" | ").map(|c| format!("<w:tc><w:p>{}</w:p></w:tc>", runs(c, &mut more))).collect();
            table.push_str(&format!("<w:tr>{cells}</w:tr>"));
            continue;
        }
        if !table.is_empty() {
            body.push(format!("<w:tbl><w:tblPr/><w:tblGrid/>{}</w:tbl>", std::mem::take(&mut table)));
        }
        let (style, text) = match p.split_once(' ') {
            Some(("%", t)) => ("Titre", t),
            Some(("@", t)) => ("Date", t),
            Some(("#", t)) => ("Titre1", t),
            Some(("^", t)) => ("Lgende", t),
            Some(("*", t)) => ("Bibliography", t),
            _ => ("Normal", *p),
        };
        body.push(format!("<w:p><w:pPr><w:pStyle w:val=\"{style}\"/></w:pPr>{}</w:p>", runs(text, &mut more)));
    }
    let said: String = (1..=3)
        .filter(|id| paras.iter().any(|p| p.contains(&format!("{{{id}:"))))
        .map(|id| format!("<w:comment w:id=\"{id}\" w:author=\"Camille Roy\" w:date=\"2026-12-02T09:03:00Z\" w:initials=\"CR\"><w:p w14:paraId=\"5C00000{id}\"><w:r><w:t>Source?</w:t></w:r></w:p></w:comment>"))
        .collect();
    let (_, rels) = entries(&build("christophe")).into_iter().find(|(n, _)| n == RELS).unwrap();
    let links: String = more
        .links
        .iter()
        .enumerate()
        .map(|(k, to)| format!("<Relationship Id=\"rIdL{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"{to}\" TargetMode=\"External\"/>", k + 1))
        .collect();
    let rels = String::from_utf8(rels).unwrap().replace("</Relationships>", &format!("{links}</Relationships>"));
    let notes: String = more.notes.iter().enumerate().map(|(k, run)| format!("<w:footnote w:id=\"{}\"><w:p><w:r><w:footnoteRef/></w:r>{run}</w:p></w:footnote>", k + 1)).collect();
    let notes = format!("<w:footnotes {NS}>{notes}</w:footnotes>");
    let (said, threads) = (format!("<w:comments {NS}>{said}</w:comments>"), format!("<w15:commentsEx {NS}/>"));
    with_body_and(&body, &[("word/comments.xml", &said), ("word/commentsExtended.xml", &threads), ("word/footnotes.xml", &notes), (RELS, &rels)])
}

/// Un Word né d'ailleurs que de pandoc : ses sections numérotées au clavier,
/// et leur sommaire, ligne par ligne.
const TYPED: [&str; 11] = [
    "% Smoke over the glaciers of the north",
    "Contents",
    "<#1. Study zones>",
    "<#2. Snow on 1 June>",
    "<#3. Trends>",
    "# 1. Study zones",
    "Six zones cover the glaciers of the north.",
    "# 2. Snow on 1 June",
    "Snow covers the ice in early June of every year.",
    "# 3. Trends",
    "Smoke arrives earlier in every zone of the north.",
];

/// Le .tex de [`TYPED`] : ces titres, chacun au-dessus de son texte.
fn typed(titles: [&str; 3]) -> String {
    let [zones, snow, trends] = titles;
    format!(
        "\\title{{Smoke over the glaciers of the north}}\n\\maketitle\n\\tableofcontents\n\\clearpage\n{zones}\n{}\n\n{snow}\n{}\n\n{trends}\n{}\n",
        TYPED[6], TYPED[8], TYPED[10]
    )
}

/// Le .tex : ce corps, cette bibliographie.
fn tex(body: &str) -> TexText {
    let source = format!("\\documentclass{{article}}\n\\begin{{document}}\n{body}\n\\end{{document}}\n");
    let mut tex = feedback::read_tex(Path::new("/m/main.tex"), &move |p| (p == Path::new("/m/main.tex")).then(|| source.clone()));
    let card = |key: &str, author: &str, year: &str, title: &str, journal: &str, doi: &str| {
        let fields = [("author", author), ("year", year), ("title", title), ("journal", journal), ("volume", "7"), ("pages", "101--108"), ("doi", doi)];
        Reference::read("article", key, fields.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect())
    };
    tex.bib = vec![
        card("martin2019", "Martin, Alex and Roy, Camille", "2019", "Dark ice in the north", "Annals of Ice", "10.1000/ice.1"),
        card("roy2021", "Roy, Camille", "2021", "Smoke over glaciers", "Journal of Snow", "10.1000/snow.2"),
        card("roy2021ash", "Roy, Camille", "2021", "Ash and algae on a glacier", "Journal of Snow", "10.1000/snow.3"),
        card("tremblay2023", "Tremblay, Lou and Martin, Alex and Roy, Camille", "2023", "A model of melt", "Annals of Ice", "10.1000/ice.4"),
    ];
    tex
}

fn carry(word: Docx, tex: &TexText) -> Carried {
    let out = feedback::carry(&word, tex, &sig("Alex Martin")).unwrap();
    let (out, again) = twice(word, tex, out);
    // Ce qui n'a pas pu s'écrire se signale encore ; un champ devenu du texte,
    // non.
    let doubts = |c: &Carried| {
        let mut all: Vec<(&'static str, Option<usize>, String)> = c.left.iter().filter(|l| l.why != "field").map(|l| (l.why, l.line, l.text.clone())).collect();
        all.sort();
        all
    };
    assert_eq!(doubts(&again), doubts(&out));
    out
}

/// Ce que tout renvoi garantit, même au milieu d'une frappe : un fichier que
/// Word n'a pas à réparer, et tout refusé, le Word du relecteur.
fn sound(word: &Docx, out: &mut Carried) {
    for d in [&mut out.tracked, &mut out.clean] {
        *d = reopen(d);
        assert!(check::problems(d).unwrap().is_empty(), "{:?}", check::problems(d).unwrap());
    }
    let mut back = reopen(&out.tracked);
    decide_all(&mut back, Decision::Reject, None).unwrap();
    assert_eq!(bare(&mut back), bare(&mut word.clone()));
}

/// Refait depuis la version propre, un renvoi n'a plus rien à changer.
fn twice(word: Docx, tex: &TexText, mut out: Carried) -> (Carried, Carried) {
    sound(&word, &mut out);
    let again = feedback::carry(&out.clean, tex, &sig("Alex Martin")).unwrap();
    assert_eq!((again.changed, again.added, again.removed, again.listed, again.unlisted), (0, 0, 0, 0, 0), "{:?}", shown(&mut again.tracked.clone()));
    (out, again)
}

fn bare(d: &mut Docx) -> Vec<String> {
    d.model().unwrap().paragraphs.into_iter().map(|p| p.text).collect()
}

/// Ce que montre ce Word, dans l'écriture de `runs` ; `[+ajouté+]`,
/// `[-retiré-]`, et `¶` devant la marque d'un paragraphe suivi.
fn shown(d: &mut Docx) -> Vec<String> {
    let model = d.model().unwrap();
    let mut out = Vec::new();
    for p in &model.paragraphs {
        let mut line = String::new();
        let (mut rev, mut said): (Option<&str>, Vec<u32>) = (None, Vec::new());
        let close = |rev: Option<&str>| rev.map_or("", |r| if r == "ins" { "+]" } else { "-]" });
        for s in p.segments.iter().filter(|s| !s.text.is_empty() || s.latex.is_some()) {
            if s.rev != rev || s.comments != said {
                line.push_str(close(rev));
                if s.comments != said {
                    line.push_str(if said.is_empty() { "" } else { "}" });
                    line.push_str(&s.comments.iter().map(|c| format!("{{{c}:")).collect::<String>());
                }
                line.push_str(s.rev.map_or("", |r| if r == "ins" { "[+" } else { "[-" }));
                (rev, said) = (s.rev, s.comments.clone());
            }
            line.push_str(&match (&s.latex, &s.link) {
                (Some(latex), _) => format!("${latex}$"),
                _ if s.kind == "field" && s.label.as_deref() != Some("hyperlink") => format!("«{}»", s.text),
                (_, Some(_)) => format!("<{}>", s.text),
                _ if s.label.as_deref() == Some("note") => format!("†{}†", s.text),
                _ if s.sub => format!("_{{{}}}", s.text),
                _ if s.sup => format!("^{{{}}}", s.text),
                _ if s.b == Some(true) => format!("‡{}‡", s.text),
                _ if s.i == Some(true) => format!("/{}/", s.text),
                _ => s.text.clone(),
            });
        }
        line.push_str(close(rev));
        line.push_str(if said.is_empty() { "" } else { "}" });
        if let Some(c) = p.mark_change.and_then(|id| model.changes.iter().find(|c| c.id == id)) {
            line.push_str(if c.kind == "paragraph-ins" { "[+¶+]" } else { "[-¶-]" });
        }
        out.push(line);
    }
    out
}

fn left(c: &Carried) -> Vec<(&str, &str)> {
    c.left.iter().map(|l| (l.why, l.text.as_str())).collect()
}

const TEXT: [&str; 5] = [
    "# Introduction",
    "Glaciers darken in summer when smoke arrives (Roy 2021).",
    "Snow covers the ice in early June. Melt starts late in the north.",
    "# Methods",
    "The model converges in every zone, as Martin and Roy (2019) found.",
];

const BODY: &str = "\\section{Introduction}\nGlaciers darken in summer when smoke arrives \\citep{roy2021}.\n\n\
Snow covers the ice in early June. Melt starts late in the north.\n\n\
\\section{Methods}\nThe model converges in every zone, as \\citet{martin2019} found.\n";

#[test]
fn a_word_that_says_what_the_tex_says_is_left_alone() {
    let mut c = carry(word(&TEXT), &tex(BODY));
    assert_eq!(shown(&mut c.tracked), TEXT.map(|p| p.trim_start_matches("# ").to_string()));
    assert_eq!(left(&c), []);
}

#[test]
fn a_title_that_latex_writes_itself_stays() {
    let mut paras = vec!["Abstract", "Smoke darkens the ice of six zones in the north."];
    paras.extend(TEXT);
    let mut c = carry(word(&paras), &tex(&format!("\\begin{{abstract}}\nSmoke darkens the ice of six zones in the north.\n\\end{{abstract}}\n{BODY}")));
    assert_eq!(shown(&mut c.tracked)[..3], ["Abstract", paras[1], "Introduction"]);
    // Écrit dans le .tex, il est déjà là.
    paras[0] = "# Abstract";
    let mut c = carry(word(&paras), &tex(&format!("\\section*{{Abstract}}\n\\addcontentsline{{toc}}{{section}}{{Abstract}}\nSmoke darkens the ice of six zones in the north.\n\n{BODY}")));
    assert_eq!(shown(&mut c.tracked)[..3], ["Abstract", paras[1], "Introduction"]);
}

#[test]
fn a_title_on_two_lines_is_one_paragraph() {
    let mut paras = vec!["% Supplement: Glacier darkening by smoke in the north"];
    paras.extend(TEXT);
    let mut c = carry(word(&paras), &tex(&format!("\\title{{Supplement:\\\\[4pt] Glacier darkening by smoke in the east}}\n\\maketitle\n{BODY}")));
    assert_eq!(shown(&mut c.tracked)[0], "Supplement: Glacier darkening by smoke in the [-north-][+east+]");
}

#[test]
fn a_rewritten_sentence_is_tracked_word_by_word_and_signed() {
    let body = BODY.replace("in early June. Melt", "until late June. Melt");
    let mut c = carry(word(&TEXT), &tex(&body));
    assert_eq!(shown(&mut c.tracked)[2], "Snow covers the ice [-in early-][+until late+] June. Melt starts late in the north.");
    assert_eq!(c.changed, 1);
    let changes = c.tracked.model().unwrap().changes;
    assert!(changes.iter().all(|c| c.author == "Alex Martin"), "{changes:?}");
    assert_eq!(shown(&mut c.clean)[2], "Snow covers the ice until late June. Melt starts late in the north.");
    assert!(c.clean.model().unwrap().changes.is_empty());
}

#[test]
fn a_new_paragraph_takes_its_place_and_a_dropped_one_leaves() {
    let body = BODY.replace("Snow covers the ice in early June. Melt starts late in the north.", "Rain falls on the lower zones in most years, and it warms the snow there.");
    let body = body.replace("\\section{Methods}\n", "\\section{Methods}\nWe use daily images of six zones from 2002 to 2025.\n\n");
    let mut c = carry(word(&TEXT), &tex(&body));
    let clean = shown(&mut c.clean);
    assert_eq!(clean[2..], [
        "Rain falls on the lower zones in most years, and it warms the snow there.",
        "Methods",
        "We use daily images of six zones from 2002 to 2025.",
        "The model converges in every zone, as Martin and Roy (2019) found."
    ]);
    // Le neuf prend le style du texte, pas celui du titre qu'il suit.
    let model = c.clean.model().unwrap();
    assert_eq!(model.paragraphs[4].style, model.paragraphs[1].style);
    assert_eq!((c.added, c.removed), (1, 0));

    let body = BODY.replace("Snow covers the ice in early June. Melt starts late in the north.\n\n", "");
    let mut c = carry(word(&TEXT), &tex(&body));
    assert_eq!(shown(&mut c.clean).len(), 4);
    assert_eq!((c.changed, c.added, c.removed), (1, 0, 1));
}

#[test]
fn a_paragraph_cut_in_two_or_joined_keeps_its_words() {
    let body = BODY.replace("early June. Melt", "early June.\n\nMelt");
    let mut c = carry(word(&TEXT), &tex(&body));
    assert_eq!(shown(&mut c.tracked)[2..4], ["Snow covers the ice in early June.[- -][+¶+]", "Melt starts late in the north."]);

    let body = BODY.replace("\\citep{roy2021}.\n\nSnow", "\\citep{roy2021}. Snow");
    let mut c = carry(word(&TEXT), &tex(&body));
    assert_eq!(shown(&mut c.clean)[1], "Glaciers darken in summer when smoke arrives (Roy 2021). Snow covers the ice in early June. Melt starts late in the north.");
}

#[test]
fn a_comment_follows_the_sentence_that_replaces_its_own() {
    let mut paras = TEXT;
    paras[2] = "Snow covers the ice in early June. {1:Melt starts late in the north.}";
    let body = BODY.replace("Melt starts late in the north.", "In the north, the first melt comes three weeks later than elsewhere.");
    let mut c = carry(word(&paras), &tex(&body));
    let clean = shown(&mut c.clean);
    assert_eq!(clean[2], "Snow covers the ice in early June. {1:In the north, the first melt comes three weeks later than elsewhere.}");
    // Un mot changé hors de son passage ne le déplace pas.
    let body = BODY.replace("early June", "late June");
    assert_eq!(shown(&mut carry(word(&paras), &tex(&body)).clean)[2], "Snow covers the ice in late June. {1:Melt starts late in the north.}");
}

#[test]
fn equations_are_written_as_word_equations() {
    let paras = ["# Methods", "Melt is $M=fT_{air}$ in each zone, where the ice is bare.", "Values below zero are removed."];
    let body = "\\section{Methods}\nMelt is $M=fT_{air}+c$ in each zone, where the ice is bare.\n\n\
The energy left for melt is\n\\begin{equation*}\nE = \\frac{Q}{L_f}\n\\end{equation*}\n\nValues below zero are removed.\n";
    let mut c = carry(word(&paras), &tex(body));
    let clean = shown(&mut c.clean);
    assert_eq!(clean[1], "Melt is $M=fT_{air}+c$ in each zone, where the ice is bare.");
    assert_eq!(clean[2..], ["The energy left for melt is", "$E=\\frac{Q}{L_{f}}$", "Values below zero are removed."]);
    let model = c.clean.model().unwrap();
    assert!(model.paragraphs[3].segments.iter().any(|s| s.display));
}

/// Une équation que Word écrit en toutes lettres dit la même chose que celle
/// du .tex : rien à récrire. Changée, une fraction ou un accent devient une
/// équation de Word ; le reste s'écrit comme il l'était.
#[test]
fn an_equation_typed_as_text_stays_until_it_changes() {
    let paras = [
        "# Methods",
        "The chains agree (R\u{302} ≤ 1.01) and the mean is K = (1∕22) Σ_{y} B_{y} in each zone.",
        "The gain is Δelpd, with a width of √(w_{a} + w_{b})∕(22 × 1.96) over bare ice at 10^{−3}.",
    ];
    let body = "\\section{Methods}\nThe chains agree ($\\hat{R} \\leq 1.01$) and the mean is $K = \\frac{1}{22}\\sum_{y} B_y$ in each zone.\n\n\
The gain is $\\Delta$elpd, with a width of $\\sqrt{w_a+w_b}/(22\\times1.96)$ over bare ice at $10^{-3}$.\n";
    let mut c = carry(word(&paras), &tex(body));
    assert_eq!(shown(&mut c.tracked)[1..], paras[1..]);
    assert_eq!((c.changed, left(&c)), (0, vec![]));

    let body = body.replace("1.01", "1.02").replace("each zone", "every zone").replace("w_a+w_b", "w_a-w_b").replace("elpd", "loo").replace("10^{-3}", "10^{-4}");
    let mut c = carry(word(&paras), &tex(&body));
    assert_eq!(shown(&mut c.tracked)[1..], [
        "The chains agree ([-R\u{302} ≤ 1.01-][+$\\hat{R}\\leq 1.02$+]) and the mean is K = (1∕22) Σ_{y} B_{y} in [-each-][+every+] zone.",
        "The gain is [-Δelpd-][+Δloo+], with a width of [-√(w_{a} + w_{b})∕(22 × 1.96)-][+$\\sqrt{w_{a}-w_{b}}/(22\\times 1.96)$+] over bare ice at 10[-^{−3}-][+^{−4}+].",
    ]);
    assert_eq!(left(&c), []);
}

/// `\paragraph` : son titre ouvre le paragraphe, en gras.
#[test]
fn a_title_that_opens_its_paragraph_stays_there() {
    let paras = [
        "# Limits",
        "‡Site bias.‡ The northern camp is warmer than the rest of the range.",
        "‡Cloud bias.‡ Clouds hide the lower zones in most summers.",
        "Rain falls late.",
    ];
    let body = "\\section{Limits}\n\\paragraph{Site bias.} The northern camp is warmer than the rest of the range.\n\n\
\\paragraph{Cloud bias.}\\label{par:cloud}\nClouds hide the lower zones in most summers.\n\nRain falls late.\n";
    let mut c = carry(word(&paras), &tex(body));
    assert_eq!(shown(&mut c.tracked), paras.map(|p| p.trim_start_matches("# ")));
    assert_eq!(left(&c), []);

    let body = body.replace("{Site bias.}", "{Site and slope bias.}").replace("{Cloud bias.}", "{Fog at night.}").replace("Rain falls", "\\paragraph{Wind bias.} Wind moves the snow between two visits.\n\nRain falls");
    let mut c = carry(word(&paras), &tex(&body));
    assert_eq!(shown(&mut c.tracked)[1..], [
        "‡Site ‡[+‡and slope ‡+]‡bias.‡ The northern camp is warmer than the rest of the range.",
        "[-‡Cloud bias‡-][+‡Fog at night‡+]‡.‡ Clouds hide the lower zones in most summers.",
        "[+‡Wind bias.‡ Wind moves the snow between two visits.+][+¶+]",
        "Rain falls late.",
    ]);
}

/// Pandoc fait d'un degré une équation : rien devant, « ° » en exposant.
#[test]
fn typed_section_numbers_and_their_contents_stay() {
    let mut c = carry(word(&TYPED), &tex(&typed(["\\section{Study zones}", "\\section{Snow on 1 June}", "\\section{Trends}"])));
    assert_eq!(shown(&mut c.tracked), TYPED.map(|p| p.trim_start_matches(['#', '%', ' ']).replace("<#", "<")));
    assert_eq!(left(&c), []);
}

#[test]
fn typed_section_numbers_and_their_contents_follow_the_sections() {
    // Une section de plus, une autre renommée.
    let body = typed(["\\section{Study zones}", "\\section{Fog}\nFog hides the ice at night.\n\n\\section{Snow on 1 July and rain}", "\\section{Trends}"]);
    let mut c = carry(word(&TYPED), &tex(&body));
    let all = shown(&mut c.tracked);
    assert_eq!(all[2..6], ["<1. Study zones>", "[+2. Fog+][+¶+]", "[-<2>-][+<3>+]<. Snow on 1 >[-<June>-][+<July and rain>+]", "[-<3>-][+<4>+]<. Trends>"]);
    assert_eq!(
        all[6..],
        ["1. Study zones", TYPED[6], "[+2. Fog+][+¶+]", "[+Fog hides the ice at night.+][+¶+]", "[-2-][+3+]. Snow on 1 [-June-][+July and rain+]", TYPED[8], "[-3-][+4+]. Trends", TYPED[10]]
    );
    assert_eq!(left(&c), []);
    // Une section qui s'en va.
    let body = typed(["\\section{Study zones}", "\\section{Snow on 1 June}", "\\section{Trends}"]).replace(&format!("\\section{{Snow on 1 June}}\n{}\n", TYPED[8]), "");
    let mut c = carry(word(&TYPED), &tex(&body));
    assert_eq!(shown(&mut c.clean)[2..], ["<1. Study zones>", "<2. Trends>", "1. Study zones", TYPED[6], "2. Trends", TYPED[10]]);
    assert_eq!(left(&c), []);
    // Un titre que le relecteur a changé sans toucher au sommaire.
    let mut paras = TYPED;
    paras[7] = "# 2. Snowpack at the start of summer";
    let mut c = carry(word(&paras), &tex(&typed(["\\section{Study zones}", "\\section{Snowpack at the start of summer}", "\\section{Trends}"])));
    assert_eq!(shown(&mut c.clean)[2..5], ["<1. Study zones>", "<2. Snowpack at the start of summer>", "<3. Trends>"]);
    assert_eq!(left(&c), []);
}

#[test]
fn a_number_typed_at_every_level_is_counted_as_latex_counts() {
    let paras = [
        "# 1. Study zones", TYPED[6], "# 1.1. Snow on 1 June", TYPED[8], "# 1.2. Trends", TYPED[10], "# 2. Models", "The model converges in every zone.", "# 3. Thanks", "The authors thank the crews of the six zones.",
    ];
    let body = format!(
        "\\section{{Study zones}}\n{}\n\n\\subsection{{Trends}}\n{}\n\n\\section{{Fires}}\nFires start in the south.\n\n\\section{{Models}}\nThe model converges in every zone.\n\n\\section*{{Thanks}}\nThe authors thank the crews of the six zones.\n\n\\appendix\n\\section{{Codes}}\nThe codes are on a public server.\n",
        paras[1], paras[5]
    );
    let mut c = carry(word(&paras), &tex(&body));
    let titles = |d: &mut Docx| shown(d).into_iter().step_by(2).collect::<Vec<_>>();
    assert_eq!(titles(&mut c.clean), ["1. Study zones", "1.1. Trends", "2. Fires", "3. Models", "Thanks", "A. Codes"]);
    assert_eq!(left(&c), []);
    // Un supplément : « S1 », « S2 ».
    let paras = ["# S1 Study zones", TYPED[6], "# S2 Trends", TYPED[10]];
    let mut c = carry(word(&paras), &tex(&format!("\\section{{Study zones}}\n{}\n\n\\section{{Fires}}\nFires start in the south.\n\n\\section{{Trends in snow}}\n{}\n", paras[1], paras[3])));
    assert_eq!(titles(&mut c.tracked), ["S1 Study zones", "[+S2 Fires+][+¶+]", "S[-2-][+3+] Trends[+ in snow+]"]);
}

#[test]
fn numbers_that_latex_does_not_count_stay_and_are_told() {
    // Le compteur part d'ailleurs : les numéros de Word restent, et un titre
    // de plus se signale.
    let paras = ["# 5. Study zones", TYPED[6], "# 6. Trends", TYPED[10]];
    let body = |more: &str| format!("\\setcounter{{section}}{{4}}\n\\section{{Study zones}}\n{}\n\n{more}\\section{{Trends}}\n{}\n", TYPED[6], TYPED[10]);
    let mut c = carry(word(&paras), &tex(&body("")));
    assert_eq!((shown(&mut c.tracked)[2].as_str(), left(&c)), ("6. Trends", vec![]));
    let mut c = carry(word(&paras), &tex(&body("\\section{Fog}\nFog hides the ice at night.\n\n")));
    assert_eq!(shown(&mut c.clean), ["5. Study zones", paras[1], "Fog", "Fog hides the ice at night.", "6. Trends", paras[3]]);
    assert_eq!(left(&c), [("number", "Fog")]);
    // Un de moins aussi : 7 ne suit pas 5.
    let mut paras: Vec<&str> = paras.to_vec();
    paras.splice(2..2, ["# 6. Fog", "Fog hides the ice at night."]);
    paras[4] = "# 7. Trends";
    let mut c = carry(word(&paras), &tex(&body("")));
    assert_eq!(shown(&mut c.clean)[2..], ["7. Trends", TYPED[10]]);
    assert_eq!(left(&c), [("number", "Trends")]);
}

#[test]
fn the_numbers_pandoc_writes_follow_too() {
    // `pandoc --number-sections` : le numéro, une tabulation, le titre.
    let paras = ["# 1\tStudy zones", TYPED[6], "# 2\tTrends", TYPED[10]];
    let mut c = carry(word(&paras), &tex(&format!("\\section{{Study zones}}\n{}\n\n\\section{{Trends}}\n{}\n", paras[1], paras[3])));
    assert_eq!(shown(&mut c.tracked), ["1\tStudy zones", paras[1], "2\tTrends", paras[3]]);
    let mut c = carry(word(&paras), &tex(&format!("\\section{{Study zones}}\n{}\n\n\\section{{Fires}}\nFires start in the south.\n\n\\section{{Trends}}\n{}\n", paras[1], paras[3])));
    assert_eq!(shown(&mut c.clean), ["1\tStudy zones", paras[1], "2\tFires", "Fires start in the south.", "3\tTrends", paras[3]]);
}

#[test]
fn an_equation_that_shows_the_same_sign_stays() {
    let t = tex("Summer air warmed by 1.3~$^{\\circ}$C at the camp, or 0.05~$^\\circ$C~yr$^{-1}$.");
    let mut c = carry(word(&["Summer air warmed by 1.2\u{a0}$\u{200b}^{\\circ}$C at the camp, or 0.05\u{a0}$\u{200b}^{\\circ}$C\u{a0}yr$\u{200b}^{-1}$."]), &t);
    assert_eq!(shown(&mut c.tracked), ["Summer air warmed by [-1.2-][+1.3+]\u{a0}${}^{\\circ}$C at the camp, or 0.05\u{a0}${}^{\\circ}$C\u{a0}yr${}^{-1}$."]);
}

/// Un tableau entre deux paragraphes : ses colonnes, ses rangées.
fn table(columns: &str, rows: &str) -> String {
    format!("\\section{{Results}}\nThe zones differ, as the table shows for each of them.\n\\begin{{table}}\n\\begin{{tabular}}{{{columns}}}\n\\toprule\n{rows}\\bottomrule\n\\end{{tabular}}\n\\end{{table}}\nMelt starts late in the north of the range.\n")
}

/// Le même dans Word.
fn tabled(rows: &[&str]) -> Docx {
    let paras = [&["# Results", "The zones differ, as the table shows for each of them."], rows, &["Melt starts late in the north of the range."]].concat();
    word(&paras)
}

/// Ce que dit le tableau de Word, case par case.
fn cells(d: &mut Docx) -> Vec<String> {
    let all = shown(d);
    all[2..all.len() - 1].to_vec()
}

#[test]
fn a_table_of_the_same_shape_is_compared_cell_by_cell() {
    let rows = ["| Zone | Albedo", "| North | 0.61", "| South | 0.48"];
    let mut c = carry(tabled(&rows), &tex(&table("lr", "Zone & Albedo \\\\\n\\midrule\nNorth & 0.63 \\\\\nSouth & 0.48 \\\\\n")));
    assert_eq!(cells(&mut c.tracked), ["Zone", "Albedo", "North", "[-0.61-][+0.63+]", "South", "0.48"]);
    assert_eq!(left(&c), []);
}

#[test]
fn a_cell_left_empty_without_even_a_space_is_a_cell() {
    let rows = ["| Zone | Albedo | Slope", "| North | 0.61 | 12", "| South |  | 7"];
    let all = |south: &str| tex(&table("lrr", &format!("Zone&Albedo&Slope\\\\\nNorth&0.61&12\\\\\nSouth&{south}\\\\\n")));
    let c = carry(tabled(&rows), &all("&7"));
    assert_eq!((c.changed, left(&c)), (0, vec![]));
    let mut c = carry(tabled(&rows), &all("&9"));
    assert_eq!((cells(&mut c.tracked)[6..].join(" | "), left(&c)), ("South |  | [-7-][+9+]".into(), vec![]));
    let mut c = carry(tabled(&rows), &all("0.48&7"));
    assert_eq!((cells(&mut c.tracked)[6..].join(" | "), left(&c)), ("South | [+0.48+] | 7".into(), vec![]));
}

#[test]
fn a_table_that_gains_or_loses_a_row_is_followed_for_the_others() {
    let rows = ["| Zone | Albedo", "| North | 0.61", "| Centre | 0.52", "| South | 0.48"];
    let all = |north: &str, more: &str, south: &str| table("lr", &format!("Zone & Albedo \\\\\n\\midrule\nNorth & {north} \\\\\n{more}{south} & 0.48 \\\\\n"));
    // Une rangée de plus : elle seule se place à la main.
    let mut c = carry(tabled(&rows), &tex(&all("0.63", "Centre & 0.52 \\\\\nCoast & 0.33 \\\\\n\\addlinespace\n", "South")));
    assert_eq!(cells(&mut c.tracked), ["Zone", "Albedo", "North", "[-0.61-][+0.63+]", "Centre", "0.52", "South", "0.48"]);
    assert_eq!(c.left.iter().map(|l| (l.why, l.text.as_str(), l.line)).collect::<Vec<_>>(), [("table", "Coast 0.33", Some(12))]);
    // Une de moins, et une autre renommée.
    let mut c = carry(tabled(&rows), &tex(&all("0.63", "", "Far south")));
    assert_eq!(cells(&mut c.tracked), ["Zone", "Albedo", "North", "[-0.61-][+0.63+]", "Centre", "0.52", "[-South-][+Far south+]", "0.48"]);
    assert_eq!(left(&c), [("extra", "Centre")]);
    // Une colonne de plus : c'est un autre tableau, il se place en entier.
    let wider = table("lrr", "Zone & Albedo & Slope \\\\\nNorth & 0.63 & 12 \\\\\nCentre & 0.52 & 9 \\\\\nSouth & 0.48 & 7 \\\\\n");
    let mut c = carry(tabled(&rows), &tex(&wider));
    assert_eq!((left(&c), c.changed), (vec![("table", "Zone")], 0));
    assert_eq!(cells(&mut c.clean).len(), 8);
}

#[test]
fn a_header_that_word_writes_on_one_row_is_the_same() {
    let header = |unit: &str| {
        format!(
            " & & \\multicolumn{{2}}{{c}}{{Melt of every summer}} \\\\\n\\cmidrule{{3-4}}\nZone & \\shortstack[r]{{Days of\\\\smoke}} & First & Last \\\\\n & & ({unit}) & ({unit}) \\\\\n\\midrule\nNorth & 12 & 3.1 & 4.2 \\\\\n & 9 & 2.5 & 2.6 \\\\\nSouth & 3 & 1.1 & 1.4 \\\\\n"
        )
    };
    let rows = ["|  | Melt of every summer", "| Zone | Days of smoke | First (mm) | Last (mm)", "| North | 12 | 3.1 | 4.2", "|  | 9 | 2.5 | 2.6", "| South | 3 | 1.1 | 1.4"];
    let c = carry(tabled(&rows), &tex(&table("lrrr", &header("mm"))));
    assert_eq!((c.changed, left(&c)), (0, vec![]));
    // L'unité change : la rangée se signale, les autres suivent.
    let mut c = carry(tabled(&rows), &tex(&table("lrrr", &header("cm").replace("2.6", "2.8"))));
    assert_eq!((c.changed, left(&c)), (1, vec![("table", "Zone Days of smoke First Last (cm) (cm)")]));
    assert_eq!(cells(&mut c.tracked)[13], "[-2.6-][+2.8+]");
}

/// Un supplément où tout est tapé : les numéros, le sommaire, l'équation, les
/// titres au fil du texte.
const SUPPLEMENT: [&str; 18] = [
    "% Supplementary information",
    "Contents",
    "<#1. Study zones>",
    "<#2. Melt>",
    "<#Supplementary References>",
    "# 1. Study zones",
    "Six zones cover the glaciers of the north (Martin and Roy 2019).",
    "‡Mask.‡ Every pixel holds ice in both images of the pair.",
    "# 2. Melt",
    "The energy left for melt comes from the balance of each zone.",
    "| E_{r} = (1 ∕ w_{r}) Σ_{p} f_{p} | (1)",
    "Equation (1) gives the melt of each zone in the table.",
    "^ ‡Table 1.‡ Melt by zone.",
    "| Zone | Days of smoke | Melt (mm)",
    "| North | 12 | 3.1",
    "| South | 3 | 1.1",
    "# Supplementary References",
    "Alex Martin and Camille Roy. Dark ice in the north. /Annals of Ice/, 7:101–108, 2019.",
];

/// Son .tex.
const SUPPLEMENT_BODY: &str = "\\title{Supplementary information}\n\\maketitle\n\\tableofcontents\n\\section{Study zones}\nSix zones cover the glaciers of the north \\citep{martin2019}.\n\n\
    \\paragraph{Mask.} Every pixel holds ice in both images of the pair.\n\n\\section{Melt}\nThe energy left for melt comes from the balance of each zone.\n\
    \\begin{equation}\\label{eq:energy}\nE_r = \\frac{1}{w_r} \\sum_p f_p\n\\end{equation}\nEquation~\\eqref{eq:energy} gives the melt of each zone in the table.\n\
    \\begin{table}\n\\caption{Melt by zone.}\\label{tab:melt}\n\\begin{tabular}{lrr}\n\\toprule\nZone & \\shortstack[r]{Days of\\\\smoke} & Melt \\\\\n & & (mm) \\\\\n\\midrule\n\
    North & 12 & 3.1 \\\\\nSouth & 3 & 1.1 \\\\\n\\bottomrule\n\\end{tabular}\n\\end{table}\n\\bibliography{refs}\n";

#[test]
fn a_supplement_made_by_another_converter_is_left_alone() {
    let carried = |body: &str, equation: &str| {
        let mut tex = tex(body);
        tex.labels = numbers(&[("eq:energy", equation), ("tab:melt", "1")]);
        carry(word(&SUPPLEMENT), &tex)
    };
    let c = carried(SUPPLEMENT_BODY, "1");
    assert_eq!((c.changed, c.added, c.removed, c.listed, c.unlisted, left(&c)), (0, 0, 0, 0, 0, vec![]));
    // Une section, une équation et une rangée de plus : le reste suit.
    let more = SUPPLEMENT_BODY
        .replace("\\section{Melt}\n", "\\section{Snow}\nSnow hides the ice until the end of June.\n\n\\section{Melt}\n")
        .replace("3.1 \\\\\n", "3.4 \\\\\nCoast & 8 & 2.2 \\\\\n");
    let mut c = carried(&more, "2");
    let all = shown(&mut c.clean);
    assert_eq!(all[2..6], ["<1. Study zones>", "2. Snow", "<3. Melt>", "<Supplementary References>"]);
    assert_eq!(all[9..16], ["2. Snow", "Snow hides the ice until the end of June.", "3. Melt", "The energy left for melt comes from the balance of each zone.", "E_{r} = (1 ∕ w_{r}) Σ_{p} f_{p}", "(2)", "Equation (2) gives the melt of each zone in the table."]);
    assert_eq!((&all[17..26].join(" "), left(&c)), (&"Zone Days of smoke Melt (mm) North 12 3.4 South 3 1.1".to_string(), vec![("table", "Coast 8 2.2")]));
}

#[test]
fn a_figure_word_does_not_have_is_told_and_not_made_up() {
    let body = BODY.replace("\\section{Methods}", "\\begin{figure}\n\\includegraphics{map}\n\\caption{Albedo of the six zones, by year.}\n\\end{figure}\n\\section{Methods}");
    let c = carry(word(&TEXT), &tex(&body));
    let l = &c.left[0];
    assert_eq!((l.why, l.text.as_str(), l.file.as_deref(), l.line), ("figure", "Albedo of the six zones, by year.", Some(Path::new("/m/main.tex")), Some(10)));
    assert_eq!(c.left.len(), 1);
}

#[test]
fn a_file_that_cannot_be_read_removes_nothing() {
    let body = BODY.replace("\\section{Methods}\nThe model converges in every zone, as \\citet{martin2019} found.\n", "\\input{methods}\n");
    let mut c = carry(word(&TEXT), &tex(&body));
    assert_eq!(shown(&mut c.clean).len(), TEXT.len());
    assert_eq!(c.removed, 0);
    assert!(left(&c).contains(&("file", "methods")), "{:?}", left(&c));
}

/// Le manuscrit et sa liste, chaque entrée avec son lien.
fn listed(more: &[&str]) -> Docx {
    let mut paras: Vec<&str> = TEXT.to_vec();
    paras.push("# References");
    paras.extend(more);
    word(&paras)
}

/// Chicago, avant sa 18e édition : un tiret pour les auteurs qui se répètent.
#[test]
fn authors_that_repeat_stay_a_dash() {
    let entry = |names: &str, year: &str, title: &str, doi: &str| format!("{names}. {year}. “{title}.” /Journal of Snow/ 7: 101–8. <https://doi.org/10.1000/snow.{doi}>.");
    let (ash, smoke) = (entry("Roy, Camille", "2021a", "Ash and Algae on a Glacier", "3"), entry("———", "2021b", "Smoke over Glaciers", "2"));
    let mut paras = TEXT.to_vec();
    paras[1] = "Glaciers darken in summer when smoke arrives (Roy 2021b, 2021a).";
    paras.extend(["# References", MARTIN, &ash, &smoke]);
    let body = BODY.replace("{roy2021}", "{roy2021,roy2021ash}");
    let c = carry(word(&paras), &tex(&body));
    assert_eq!((c.changed, c.listed, c.unlisted, left(&c)), (0, 0, 0, vec![]));
    // Un troisième ouvrage prend le tiret à son tour.
    let mut more = tex(&body.replace("{roy2021,", "{roy2021,roy2024,"));
    let fields = [("author", "Roy, Camille"), ("year", "2024"), ("title", "Late snow"), ("journal", "Journal of Snow"), ("volume", "9"), ("pages", "1--9")];
    more.bib.push(Reference::read("article", "roy2024", fields.map(|(n, v)| (n.to_string(), v.to_string())).to_vec()));
    let mut c = carry(word(&paras), &more);
    assert_eq!(shown(&mut c.clean)[7..], [ash.clone(), smoke.clone(), "———. 2024. “Late Snow.” /Journal of Snow/ 9: 1–9.".into()]);
    // Quand le premier s'en va, le suivant retrouve son nom.
    let mut c = carry(word(&paras), &tex(BODY));
    assert_eq!(shown(&mut c.clean)[7..], [entry("Roy, Camille", "2021", "Smoke over Glaciers", "2")]);
}

/// Pandoc n'écrit pas de titre, et une colonne peut s'appeler « Reference ».
#[test]
fn a_list_without_its_title_is_known_by_its_style() {
    let (martin, roy) = (format!("* {MARTIN}"), format!("* {ROY}"));
    let mut paras = TEXT.to_vec();
    paras.extend(["^ Table 1. Images of the six zones.", "| Images | Reference", "| Daily | Roy (2021)", &martin, &roy]);
    let table = "\n\\begin{table}\n\\caption{Images of the six zones.}\n\\begin{tabular}{ll}\nImages & Reference \\\\\nDaily & \\citet{roy2021} \\\\\n\\end{tabular}\n\\end{table}\n";
    let c = carry(word(&paras), &tex(&format!("{BODY}{table}")));
    assert_eq!((c.changed, c.added, c.removed, c.listed, c.unlisted, left(&c)), (0, 0, 0, 0, 0, vec![]));
    let body = BODY.replace("\\citep{roy2021}", "\\citep{roy2021,tremblay2023}");
    let mut c = carry(word(&paras), &tex(&format!("{body}{table}")));
    assert_eq!((c.listed, c.unlisted), (1, 0));
    assert!(shown(&mut c.clean).last().unwrap().starts_with("Tremblay, Lou, Alex Martin, and Camille Roy. 2023."));
}

const MARTIN: &str = "Martin, Alex, and Camille Roy. 2019. “Dark Ice in the North.” /Annals of Ice/ 7: 101–8. <https://doi.org/10.1000/ice.1>.";
const ROY: &str = "Roy, Camille. 2021. “Smoke over Glaciers.” /Journal of Snow/ 7: 101–8. <https://doi.org/10.1000/snow.2>.";
const TREMBLAY: &str = "Tremblay, Lou, Alex Martin, and Camille Roy. 2023. “A Model of Melt.” /Annals of Ice/ 7: 101–8. <https://doi.org/10.1000/ice.4>.";

#[test]
fn a_new_citation_enters_the_list_and_a_dropped_one_leaves_it() {
    let body = BODY.replace("as \\citet{martin2019} found", "as \\citet{tremblay2023} found");
    let mut c = carry(listed(&[MARTIN, ROY]), &tex(&body));
    let clean = shown(&mut c.clean);
    assert_eq!(clean[4], "The model converges in every zone, as Tremblay et al. (2023) found.");
    assert_eq!(clean[6..], [ROY, TREMBLAY]);
    assert_eq!((c.listed, c.unlisted), (1, 1));
    assert_eq!(left(&c), []);
}

#[test]
fn what_surrounds_a_citation_is_read_as_latex_prints_it() {
    let around = |options: &str| {
        let mut c = carry(word(&TEXT), &tex(&BODY.replace("\\citep{roy2021}", &format!("\\citep{options}{{roy2021}}"))));
        shown(&mut c.clean)[1].clone()
    };
    assert_eq!(around("[e.g.,][\\S3, p.~4--5]"), "Glaciers darken in summer when smoke arrives (e.g., Roy 2021, §3, p.\u{a0}4–5).");
    assert_eq!(around("[\\S12.2--12.3]"), "Glaciers darken in summer when smoke arrives (Roy 2021, §12.2–12.3).");
    let body = BODY.replace("smoke arrives \\citep{roy2021}.", "smoke arrives. With thin snow~\\citep[\\S12.2--12.3]{martin2019}, the ice darkens sooner.");
    let mut c = carry(word(&TEXT), &tex(&body));
    assert_eq!(shown(&mut c.clean)[1], "Glaciers darken in summer when smoke arrives. With thin snow\u{a0}(Martin and Roy 2019, §12.2–12.3), the ice darkens sooner.");
    // Le point de « p. » n'est pas celui de la phrase.
    let said = "Dark ice melts faster, see also (e.g., Roy 2021; Tremblay, Martin, and Roy 2023, 3). The effect has been known since the 1950s.";
    let mut c = carry(word(&[said]), &tex("Dark ice melts faster, see also \\citep[e.g.,][p.~3]{roy2021,tremblay2023}. The effect has been known since the 1950s."));
    assert_eq!(shown(&mut c.tracked), [said.replace("2023, 3)", "2023, [+p.\u{a0}+]3)")]);
    assert_eq!(left(&c), []);
}

#[test]
fn two_works_of_one_year_get_their_letters_everywhere() {
    let body = BODY.replace("Melt starts late in the north.", "Algae grow in the ash \\citep{roy2021ash}.");
    let mut c = carry(listed(&[MARTIN, ROY]), &tex(&body));
    let clean = shown(&mut c.clean);
    assert_eq!(clean[1], "Glaciers darken in summer when smoke arrives (Roy 2021a).");
    assert_eq!(clean[2], "Snow covers the ice in early June. Algae grow in the ash (Roy 2021b).");
    let ash = "Roy, Camille. 2021b. “Ash and Algae on a Glacier.” /Journal of Snow/ 7: 101–8. <https://doi.org/10.1000/snow.3>.";
    assert_eq!(clean[6..], [MARTIN, &ROY.replace("2021.", "2021a."), ash]);
    assert_eq!(left(&c), []);
}

#[test]
fn a_corrected_card_corrects_its_entry() {
    let mut tex = tex(&BODY.replace("in the north.", "in the north \\citep{tremblay2023}."));
    let title = tex.bib[1].fields.iter_mut().find(|f| f.0 == "title").unwrap();
    title.1 = "Smoke over alpine glaciers".into();
    let mut c = carry(listed(&[MARTIN, ROY, TREMBLAY]), &tex);
    assert_eq!(shown(&mut c.tracked)[6..], [MARTIN, &ROY.replace("over Glaciers", "over [+Alpine +]Glaciers"), TREMBLAY]);
}

/// Sous presse, sans date, sans auteur : comme Pandoc les écrit.
#[test]
fn a_work_without_a_year_or_an_author_is_written_as_pandoc_writes_it() {
    let card = |kind: &str, key: &str, fields: &[(&str, &str)]| Reference::read(kind, key, fields.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect());
    let with = |body: &str| {
        let mut tex = tex(body);
        tex.bib.extend([
            card("article", "late", &[("author", "Martin, Alex"), ("title", "Late ice"), ("year", "in press"), ("journal", "Annals of Ice")]),
            card("misc", "pits", &[("author", "Roy, Camille"), ("title", "Snow pits"), ("howpublished", "Available at \\url{https://example.org/pits}")]),
            card("misc", "atlas", &[("title", "The atlas of ice"), ("year", "2002"), ("howpublished", "\\url{https://example.org/atlas}")]),
        ]);
        tex
    };
    let late = "Martin, Alex. in press. “Late Ice.” /Annals of Ice/.";
    let pits = "Roy, Camille. n.d. /Snow Pits/. Available at <https://example.org/pits>.";
    let atlas = "/The Atlas of Ice/. 2002. <https://example.org/atlas>.";
    let body = BODY.replace("in the north.", "in the north \\citep{late}, where pits were dug \\citep{pits}.");
    let c = carry(listed(&[MARTIN, late, pits, ROY]), &with(&body));
    assert_eq!((c.changed, c.listed, c.unlisted, left(&c)), (1, 0, 0, vec![]));
    let mut c = carry(listed(&[MARTIN, ROY]), &with(&body));
    assert_eq!(shown(&mut c.clean)[2], "Snow covers the ice in early June. Melt starts late in the north (Martin in press), where pits were dug (Roy, n.d.).");
    assert_eq!(shown(&mut c.clean)[6..], [late, MARTIN, ROY, pits]);
    let mut c = carry(listed(&[MARTIN, ROY]), &with(&BODY.replace("in the north.", "in the north \\citep{atlas}.")));
    assert_eq!(shown(&mut c.clean)[6..], [MARTIN, ROY, atlas]);
    // La fiche reçoit sa date : l'entrée aussi, sans se dédoubler.
    let mut dated = with(&body);
    let year = dated.bib.iter_mut().find(|r| r.key == "late").unwrap();
    *year = card("article", "late", &[("author", "Martin, Alex"), ("title", "Late ice"), ("year", "2026"), ("journal", "Annals of Ice")]);
    let mut c = carry(listed(&[late, MARTIN, pits, ROY]), &dated);
    assert_eq!(shown(&mut c.tracked)[6..], [&late.replace("in press", "[-in press-][+2026+]"), MARTIN, pits, ROY]);
}

#[test]
fn a_list_composed_another_way_is_not_written_in() {
    let theirs = ["[1] A. Martin, C. Roy, Dark ice in the north, Annals of Ice 7 (2019) 101-108.", "[2] C. Roy, Smoke over glaciers, Journal of Snow 7 (2021) 101-108."];
    let body = BODY.replace("as \\citet{martin2019} found", "as \\citet{tremblay2023} found");
    let mut c = carry(listed(&theirs), &tex(&body));
    assert_eq!(shown(&mut c.clean)[6..], theirs);
    assert!(left(&c).contains(&("work", "Tremblay et al. 2023")), "{:?}", left(&c));
}

#[test]
fn a_list_as_latex_prints_it_stays_under_its_own_title() {
    // Comme l'écrit « plainnat » : le prénom d'abord, l'année à la fin.
    let paras = [
        "Contents",
        "<#1. Results>",
        "<#Supplementary References>",
        "# 1. Results",
        "Ice was dark in the north (Martin and Roy 2019), and smoke came (Roy 2021).",
        "# Supplementary References",
        "Alex Martin and Camille Roy. Dark ice in the north. /Annals of Ice/, 7:101–108, 2019. URL <https://doi.org/10.1000/ice.1>.",
        "C. Roy. Smoke over glaciers. /Journal of Snow/, 7:101–108, 2021.",
    ];
    let body = |cites: &str| format!("\\tableofcontents\n\\section{{Results}}\nIce was dark in the north \\citep{{martin2019}}, and smoke came \\citep{{{cites}}}.\n\\bibliography{{refs}}\n");
    let c = carry(word(&paras), &tex(&body("roy2021")));
    assert_eq!((c.changed, c.added, c.removed, c.listed, c.unlisted, left(&c)), (0, 0, 0, 0, 0, vec![]));
    // Un ouvrage de plus ne sait pas s'y écrire : il est dit, et une seule fois.
    let c = carry(word(&paras), &tex(&body("roy2021, tremblay2023")));
    assert_eq!((c.changed, c.listed, c.unlisted, left(&c)), (1, 0, 0, vec![("work", "Tremblay et al. 2023")]));
    // Un ouvrage que le .tex ne cite plus la quitte, la liste reste.
    let mut c = carry(word(&paras), &tex(&body("martin2019")));
    assert_eq!((c.listed, c.unlisted, left(&c)), (0, 1, vec![]));
    assert_eq!(shown(&mut c.clean)[5..], ["Supplementary References", "Alex Martin and Camille Roy. Dark ice in the north. /Annals of Ice/, 7:101–108, 2019. URL <https://doi.org/10.1000/ice.1>."]);
}

#[test]
fn a_cross_reference_takes_its_number_from_the_last_build() {
    let paras = ["# Results", "The albedo falls in the north (Fig. 2), where smoke is common in July.", "Melt starts late in the north."];
    let body = "\\section{Results}\nThe albedo falls in the north (Fig.~\\ref{fig:map}), where smoke is common in July.\n\nMelt starts late in the north, before the rain (Fig.~\\ref{fig:rain}).\n";
    let mut tex = tex(body);
    tex.labels = vec![Label { name: "fig:map".into(), number: "3".into(), target: "f3".into() }, Label { name: "fig:rain".into(), number: "4".into(), target: "f4".into() }];
    let mut c = carry(word(&paras), &tex);
    let clean = shown(&mut c.clean);
    assert_eq!(clean[1], "The albedo falls in the north (Fig. 3), where smoke is common in July.");
    assert_eq!(clean[2].replace('\u{a0}', " "), "Melt starts late in the north, before the rain (Fig. 4).");
}

#[test]
fn what_packages_print_is_not_written_again() {
    let paras = [
        "# Results",
        "The surface mass balance (SMB) falls by 1.3\u{a0}°C per year, and the SMB follows the wind, 12 m s⁻¹ in a gust.",
        "Snow traps CO_{2} for a long time (Fig. 2), “the long winter” of the camp, as Fig. 3 says of the whole valley.",
    ];
    let body = |value: &str, more: &str| {
        format!(
            "\\newacronym{{smb}}{{SMB}}{{surface mass balance}}\n\\newcommand{{\\degC}}[1]{{\\SI{{#1}}{{\\celsius}}}}\n\\section{{Results}}\n\
             The \\gls{{smb}} falls by \\degC{{{value}}} per year, and the \\gls{{smb}} follows the wind, \\SI{{12}}{{\\metre\\per\\second}} in a gust.\n\n\
             Snow traps \\ce{{CO2}} for a long time (\\cref{{fig:map}}), \\enquote{{the long winter}} of the camp, as \\cref{{fig:days}} says of the whole valley{more}.\n"
        )
    };
    let tex = |value: &str, more: &str| {
        let mut tex = tex(&body(value, more));
        tex.labels = numbers(&[("fig:map", "2"), ("fig:days", "3"), ("fig:rain", "4")]);
        tex
    };
    let mut c = carry(word(&paras), &tex("1.3", ""));
    assert_eq!(shown(&mut c.tracked), paras.map(|p| p.trim_start_matches("# ").to_string()));
    assert_eq!(left(&c), []);
    let mut c = carry(word(&paras), &tex("1.4", " and \\cref{fig:rain} of \\ce{H2O} at \\degC{5} and \\SI{9}{\\metre\\per\\second}, or \\enquote{ice}"));
    let now = shown(&mut c.tracked);
    assert_eq!(now[1], paras[1].replace("1.3", "[-1.3-][+1.4+]"));
    assert_eq!(now[2].replace('\u{a0}', " "), paras[2].replace("valley", "valley[+ and Fig. 4 of H_{2}O at 5 °C and 9 m s^{−1}, or “ice”+]"));
    assert_eq!(left(&c), []);
}

#[test]
fn a_passage_word_does_not_let_go_stays_whole_and_is_told() {
    let mut paras = TEXT;
    paras[2] = "Snow covers the ice ‹in early› June. Melt starts late in the north.";
    let body = BODY.replace("in early June. Melt starts", "until late June. Melt often starts");
    let mut c = feedback::carry(&word(&paras), &tex(&body), &sig("Alex Martin")).unwrap();
    // Ni la moitié du changement, ni les autres en moins.
    assert_eq!(shown(&mut c.tracked)[2], "Snow covers the ice in early June. Melt [+often +]starts late in the north.");
    assert_eq!(left(&c), [("refused", "Snow covers the ice in early June. Melt often starts late in the north.")]);
    assert_eq!(c.left[0].line, Some(6));
}

#[test]
fn a_field_stays_or_leaves_whole() {
    let paras = ["# Results", "The albedo falls in the north («Fig. 2»), where smoke is common in July «(Roy 2021)»."];
    let body = "\\section{Results}\nThe albedo falls in the north (Fig.~\\ref{fig:map}), where smoke is common in July \\citep{roy2021}.\n";
    let labelled = |number: &str, body: &str| {
        let mut tex = tex(body);
        tex.labels = vec![Label { name: "fig:map".into(), number: number.into(), target: "f".into() }];
        tex
    };
    let mut c = carry(word(&paras), &labelled("2", body));
    assert_eq!(shown(&mut c.tracked)[1], paras[1]);
    // Le numéro change : le champ dirait encore l'ancien.
    let mut c = carry(word(&paras), &labelled("3", body));
    assert_eq!(shown(&mut c.tracked)[1].replace('\u{a0}', " "), paras[1].replace("«Fig. 2»", "[-«Fig. 2»-][+Fig. 3+]"));
    // Zotero ne tient plus la citation récrite : cela se dit.
    let more = body.replace("{roy2021}", "{roy2021,martin2019}");
    let mut c = carry(word(&paras), &labelled("2", &more));
    assert_eq!(shown(&mut c.clean)[1], paras[1].replace("«(Roy 2021)»", "(Roy 2021; Martin and Roy 2019)"));
    assert_eq!(left(&c), [("field", "(Roy 2021; Martin and Roy 2019)")]);
}

#[test]
fn a_word_that_numbers_its_citations_is_refused() {
    let mut paras = TEXT;
    paras[1] = "Glaciers darken in summer when smoke arrives [2].";
    paras[4] = "The model converges in every zone, as Martin and Roy [1] found.";
    let why = feedback::carry(&word(&paras), &tex(BODY), &sig("Alex Martin")).err().expect("refusé");
    assert!(why.0.contains("numérote"), "{why}");
}

#[test]
fn the_file_of_the_change_is_named() {
    let files = [("/m/main.tex", "\\documentclass{article}\n\\begin{document}\n\\input{a}\n\\end{document}\n"), ("/m/a.tex", "Snow covers the ice in early June.\n\n\\begin{figure}\\caption{Rain on the ice.}\\end{figure}\n")];
    let tex = feedback::read_tex(Path::new("/m/main.tex"), &|p: &Path| files.iter().find(|f| Path::new(f.0) == p).map(|f| f.1.to_string()));
    let c = carry(word(&["Snow covers the ice in early June."]), &tex);
    assert_eq!(c.left[0].file, Some(PathBuf::from("/m/a.tex")));
}

/// Des étiquettes et leurs numéros, tels que la dernière compilation les
/// donne.
fn numbers(all: &[(&str, &str)]) -> Vec<Label> {
    all.iter().map(|(name, number)| Label { name: name.to_string(), number: number.to_string(), target: format!("main#{name}") }).collect()
}

#[test]
fn a_caption_takes_the_number_latex_gives_its_figure() {
    let paras = [
        "# Results",
        "Snow covers the ice in early June. Melt starts late in the north.",
        "^ Fig. 1 | Albedo of the six zones, by year.",
        "^ Supplementary Fig. S4. Stations on the lower glacier.",
        "^ Table 2: Days without a cloud in each summer.",
        "^ Fig. «5» | Melt that comes with the smoke of each fire.",
        "^ Fig. 6 | Rain over the zones that have no label.",
    ];
    let figure = |env: &str, caption: &str| format!("\\begin{{{env}}}\n\\includegraphics{{plot}}\n\\caption{{{caption}}}\n\\end{{{env}}}\n");
    let body = format!(
        "\\section{{Results}}\\label{{sec:results}}\nSnow covers the ice in early June. Melt starts late in the north.\n\n{}{}{}{}{}",
        figure("figure", "\\label{fig:albedo}Albedo of the six zones, by year."),
        figure("figure*", "Stations on the lower glacier.}\\label{fig:stations"),
        "\\begin{longtable}{l}\n\\caption{Days without a cloud in each summer.}\\label{tab:days}\\\\\n\\end{longtable}\n",
        figure("figure", "Melt that comes with the smoke of each fire.}\n\\label{fig:melt"),
        // Avant sa légende, une étiquette porte le numéro de la section.
        "\\begin{figure}\n\\label{fig:rain}\n\\caption{Rain over the zones that have no label.}\n\\end{figure}\n",
    );
    let mut tex = tex(&body);
    tex.labels = numbers(&[("sec:results", "9"), ("fig:albedo", "2"), ("fig:stations", "5"), ("tab:days", "3.1"), ("fig:melt", "7"), ("fig:rain", "9")]);
    let mut c = carry(word(&paras), &tex);
    assert_eq!(shown(&mut c.tracked)[2..], [
        "Fig. [-1-][+2+] | Albedo of the six zones, by year.",
        "Supplementary Fig. [-S4-][+S5+]. Stations on the lower glacier.",
        "Table [-2-][+3.1+]: Days without a cloud in each summer.",
        "Fig. «5» | Melt that comes with the smoke of each fire.",
        "Fig. 6 | Rain over the zones that have no label.",
    ]);
    // Un champ se recompte dans Word.
    assert_eq!(left(&c), [("number", "Melt that comes with the smoke of each fire.")]);
}

#[test]
fn a_numbered_equation_takes_the_number_latex_gives_it() {
    let paras = ["# Methods", "The energy left for melt comes from the balance.", "| $E=Q-L$ | (1)", "The melt of each day follows from it.", "$M=\\frac{E}{L_{f}}$ (2)"];
    let body = "\\section{Methods}\nThe energy left for melt comes from the balance.\n\\begin{equation}\nE = Q - L \\label{eq:energy}\n\\end{equation}\n\
The melt of each day follows from it.\n\\begin{equation}\\label{eq:melt}\nM = \\frac{E}{L_f} + r\n\\end{equation}\n";
    let mut tex = tex(body);
    tex.labels = numbers(&[("eq:energy", "2"), ("eq:melt", "3")]);
    let mut c = carry(word(&paras), &tex);
    assert_eq!(shown(&mut c.clean)[2..], ["$E=Q-L$", "(2)", "The melt of each day follows from it.", "$M=\\frac{E}{L_{f}}+r$ (3)"]);
    assert_eq!(left(&c), []);
}

#[test]
fn an_equation_typed_alone_stays_until_it_changes() {
    // Sans éditeur d'équations : tapée dans un tableau d'une rangée, son
    // numéro à côté, ou au bout de sa ligne.
    let paras = [
        "# Methods",
        "The energy left for melt comes from the balance.",
        "| E_{r} = (1 ∕ w_{r}) Σ_{p} f_{p} | (1)",
        "The melt of each day follows from it.",
        "| M_{r} = [E_{r} D_{r}] ∕ |B̄_{r}|. | ",
        "Its sum over the summer is a depth of water.",
        "H_{r} = Σ_{t=1}^{92} M_{r,t} \t(2)",
        "The depth is in millimetres.",
    ];
    let body = |sum: &str| {
        format!(
            "\\section{{Methods}}\n{}\n\\begin{{equation}}\\label{{eq:energy}}\nE_r = \\frac{{1}}{{w_r}} \\sum_p f_p{sum},\n\\end{{equation}}\n{}\n\\[\nM_r = \\frac{{E_r D_r}}{{|\\bar{{B}}_r|}}\n\\]\n{}\n\\begin{{equation}}\\label{{eq:depth}}\nH_r = \\sum_{{t=1}}^{{92}} M_{{r,t}}{sum}.\n\\end{{equation}}\n{}\n",
            paras[1], paras[3], paras[5], paras[7]
        )
    };
    let carried = |sum: &str, labels: [&str; 2]| {
        let mut tex = tex(&body(sum));
        tex.labels = numbers(&[("eq:energy", labels[0]), ("eq:depth", labels[1])]);
        carry(word(&paras), &tex)
    };
    let c = carried("", ["1", "2"]);
    assert_eq!((c.changed, c.added, c.removed, left(&c)), (0, 0, 0, vec![]));
    // Le numéro seul, puis l'équation : elle devient une vraie équation.
    let mut c = carried("", ["2", "3"]);
    assert_eq!((shown(&mut c.clean)[3].as_str(), c.changed), ("(2)", 2));
    let mut c = carried(" D_p", ["1", "2"]);
    let all = shown(&mut c.tracked);
    assert_eq!(all[2..4], ["[-E_{r} = (1 ∕ w_{r}) Σ_{p} f_{p}-][+$E_{r}=\\frac{1}{w_{r}}\\sum_{p} f_{p}D_{p},$+]", "(1)"]);
    assert_eq!(shown(&mut c.clean)[8], "$H_{r}=\\sum_{t=1}^{92} M_{r,t}D_{p}.$ \t(2)");
    assert_eq!(left(&c), []);
}

#[test]
fn the_date_of_the_tex_is_written_the_way_word_writes_its_own() {
    let title = "Glacier darkening by smoke in the north";
    let under = |shown: &str, date: &str| {
        let (first, second) = (format!("% {title}"), shown.to_string());
        let mut paras = vec![first.as_str(), &second];
        paras.extend(TEXT);
        let mut c = carry(word(&paras), &tex(&format!("\\title{{{title}}}\n{date}\n\\maketitle\n{BODY}")));
        assert_eq!(left(&c), []);
        shown_at(&mut c, 1)
    };
    // `sig` date tout du 19 octobre 2026.
    let today = "Draft, [-2 June 2026-][+19 October 2026+]";
    assert_eq!(under("@ Draft, 2 June 2026", "\\date{\\today \\quad \\todo{Revise.}}"), today);
    assert_eq!(under("@ Draft, 2 June 2026", ""), today);
    assert_eq!(under("June 2, 2026", "\\date{3 December 2026}"), "[-June 2, 2026-][+December 3, 2026+]");
    // Sans date dans le .tex, celle de Word reste.
    for none in ["\\date{}", "% \\date{\\today}\n\\date{Winter}"] {
        assert_eq!(under("@ Draft, 2 June 2026", none), "Draft, 2 June 2026");
    }
}

#[test]
fn what_word_says_under_the_title_stays_and_a_missing_author_is_told() {
    let mut paras = vec!["% Glacier darkening by smoke", "Alex Martin, Camille Roy", "University of the North", "2 June 2026", "Please write to the first of them."];
    paras.extend(TEXT);
    let with = |authors: &str| tex(&format!("\\title{{Glacier darkening by smoke}}\n\\author{{{authors}}}\n\\affil[1]{{University of the North}}\n\\date{{}}\n\\maketitle\n{BODY}"));
    let funded = with("Alex Martin\\thanks{Funded by the North.} \\and Camille Roy");
    let mut c = carry(word(&paras), &funded);
    assert_eq!(shown(&mut c.tracked)[1..5], paras[1..5]);
    let odd = ("extra", "Please write to the first of them.");
    assert_eq!(left(&c), [odd]);
    let mut noted = paras.clone();
    noted[1] = "Alex Martin†Funded by the North.†, Camille Roy";
    assert_eq!(left(&carry(word(&noted), &funded)), [odd]);
    let c = carry(word(&paras), &with("Alex Martin \\and Lou Tremblay \\and Camille Roy"));
    assert_eq!(left(&c), [odd, ("front", "Alex Martin Lou Tremblay Camille Roy")]);
    assert_eq!(c.left[1].line, Some(4));
}

#[test]
fn a_footnote_that_differs_is_told() {
    let mut paras = TEXT;
    paras[2] = "Snow covers the ice†Seen on daily images (https://example.org/map).† in early June. Melt starts late in the north.†After Roy (2021), $M>0$.†";
    let body = BODY.replace("the ice in", "the ice\\footnote{Seen on daily images (\\url{https://example.org/map}).} in").replace("in the north.", "in the north.\\footnote{After \\citet{roy2021}, $M > 0$.}");
    assert_eq!(left(&carry(word(&paras), &tex(&body))), []);
    // Une note corrigée ne se dit qu'une fois.
    assert_eq!(left(&carry(word(&paras), &tex(&body.replace("daily", "weekly")))), [("note", "Seen on weekly images (https://example.org/map).")]);
    assert_eq!(left(&carry(word(&paras), &tex(&body.replace("\\footnote{Seen on daily images (\\url{https://example.org/map}).}", "")))), [("extra", "Seen on daily images (https://example.org/map).")]);
    let c = carry(word(&paras), &tex(&body.replace("arrives", "arrives\\footnote{By the end of July.}")));
    assert_eq!(left(&c), [("note", "By the end of July.")]);
    assert_eq!(c.left[0].line, Some(4));
    // Partie avec son paragraphe, elle ne manque plus.
    let gone = BODY.replace("Snow covers the ice in early June. Melt starts late in the north.\n\n", "");
    let mut c = carry(word(&paras), &tex(&gone));
    assert_eq!((shown(&mut c.clean).len(), left(&c)), (4, vec![]));
}

#[test]
fn a_figure_that_changed_place_is_told() {
    let figure = |caption: &str| format!("\\begin{{figure}}\n\\includegraphics{{plot}}\n\\caption{{{caption}}}\n\\end{{figure}}\n");
    let captions = ["Albedo of the six zones, by year.", "Stations on the lower glacier.", "Rain over the coldest zones."];
    let titles = ["^ Fig. 1 | ", "^ Fig. 2 | ", "^ Fig. 3 | "].iter().zip(captions).map(|(n, c)| format!("{n}{c}")).collect::<Vec<_>>();
    let mut paras = TEXT.to_vec();
    paras.extend(titles.iter().map(String::as_str));
    let order = |all: [usize; 3]| tex(&format!("{BODY}\n{}", all.map(|k| figure(captions[k])).concat()));
    assert_eq!(left(&carry(word(&paras), &order([0, 1, 2]))), []);
    // Une seule a bougé, les deux autres se suivent encore.
    assert_eq!(left(&carry(word(&paras), &order([2, 0, 1]))), [("place", captions[2])]);
}

fn shown_at(c: &mut Carried, k: usize) -> String {
    shown(&mut c.tracked)[k].clone()
}

/// Le numéro ou la puce que Word met devant chaque paragraphe, puis son texte.
fn items(d: &mut Docx) -> Vec<String> {
    let label = |p: &atelier_docx::model::Para| p.num.as_ref().map_or(String::new(), |n| if n.bullet { "• ".into() } else { format!("{} ", n.label) });
    d.model().unwrap().paragraphs.iter().map(|p| format!("{}{}", label(p), p.text)).collect()
}

#[test]
fn a_list_of_the_tex_becomes_a_list_of_word() {
    let list = |kind: &str, all: &[&str]| format!("\\begin{{{kind}}}\n{}\\end{{{kind}}}\n", all.iter().map(|t| format!("\\item {t}\n")).collect::<String>());
    let steps = ["Read the images of each day.", "Mask the clouds.\n\nThin ones stay in the images.", "Fit the model in every zone."];
    let zones = ["The lower zone, bare in July.", "The upper zone, under snow."];
    let body = |steps: &[&str]| {
        let body = BODY.replace("\\section{Methods}\n", &format!("\\section{{Methods}}\nThe work has three steps.\n{}Two zones are kept.\n{}", list("enumerate", steps), list("itemize", &zones)));
        format!("{body}\nThe zones are read in this order.\n{}", list("enumerate", &zones))
    };
    let mut c = carry(word(&TEXT), &tex(&body(&steps)));
    let new = [
        "The work has three steps.",
        "1. Read the images of each day.",
        "2. Mask the clouds.",
        "Thin ones stay in the images.",
        "3. Fit the model in every zone.",
        "Two zones are kept.",
        "• The lower zone, bare in July.",
        "• The upper zone, under snow.",
        "The model converges in every zone, as Martin and Roy (2019) found.",
        "The zones are read in this order.",
        "1. The lower zone, bare in July.",
        "2. The upper zone, under snow.",
    ];
    assert_eq!(items(&mut c.clean)[4..], new);
    assert_eq!(left(&c), []);
    // Un élément de plus entre dans la liste que Word a déjà.
    let more = [steps[0], "Keep those of summer.", steps[1], steps[2], "Compare the zones."];
    let mut c = carry(c.clean, &tex(&body(&more)));
    let numbers: Vec<String> = items(&mut c.clean)[5..12].iter().map(|t| t.chars().take(2).collect()).collect();
    assert_eq!(numbers, ["1.", "2.", "3.", "Th", "4.", "5.", "Tw"]);
}

#[test]
fn a_named_item_keeps_its_name() {
    let body = BODY.replace("\\section{Methods}\n", "\\section{Methods}\n\\begin{description}\n\\item[Zone] a band of one glacier.\n\\item[Season] from June to August.\n\\end{description}\n");
    let mut c = carry(word(&TEXT), &tex(&body));
    assert_eq!(items(&mut c.clean)[4..6], ["Zone a band of one glacier.", "Season from June to August."]);
}

/// Une adresse est d'un seul tenant, et le lien qui la montre y mène.
#[test]
fn a_web_address_stays_and_its_link_follows_it() {
    let said = |latex: &str, there: &str| {
        let mut c = carry(word(&[&format!("The daily maps are free at {there} since 2021.")]), &tex(&format!("The daily maps are free at {latex} since 2021.")));
        let mut links: Vec<String> = c.clean.model().unwrap().paragraphs[0].segments.iter().filter_map(|s| s.link.clone()).collect();
        links.dedup();
        assert_eq!(left(&c), []);
        [shown(&mut c.tracked)[0].replace("The daily maps are free at ", "").replace(" since 2021.", ""), links.join(" ")]
    };
    let map = "https://example.org/~alex/snow_line%20map";
    assert_eq!(said("\\url{https://example.org/~alex/snow\\_line%20map}", &format!("<{map}>")), [&format!("<{map}>"), map]);
    assert_eq!(said("\\url{https://example.org/new}", "<https://example.org/old>"), ["<https://example.org/>[-<old>-][+<new>+]", "https://example.org/new"]);
    assert_eq!(said("\\href{https://example.org/new}{this page}", "<that page>"), ["[-<that>-][+<this>+]< page>", "https://example.org/new"]);
}

/// Un article comme pandoc le met en Word, et son .tex, un élément par ligne.
const ARTICLE: [&str; 16] = [
    "% Smoke over the glaciers of the north",
    "# Introduction",
    "Glaciers darken in summer when {1:smoke arrives} (Roy 2021). Dust adds to it.",
    "Snow covers the ice in early June. Melt starts late in the north.†Not in every year.†",
    "# Methods",
    "The model converges in every zone, with $\\alpha = 0.3$ on the ice, as Martin and Roy (2019) found.",
    "The daily maps are free at <https://example.org/maps> since 2021.",
    "| $E = mc^{2}$ | (1)",
    "^ Figure 1: Albedo of the six zones, by year.",
    "^ Table 1: Albedo of the ice in July.",
    "| Zone | Albedo",
    "| North | 0.61",
    "| South | 0.48",
    "# References",
    MARTIN,
    ROY,
];
const ARTICLE_BODY: [&str; 12] = [
    "\\title{Smoke over the glaciers of the north}",
    "\\maketitle",
    "\\section{Introduction}",
    "Glaciers darken in summer when smoke arrives \\citep{roy2021}. Dust adds to it.",
    "Snow covers the ice in early June. Melt starts late in the north.\\footnote{Not in every year.}",
    "\\section{Methods}",
    "The model converges in every zone, with $\\alpha = 0.3$ on the ice, as \\citet{martin2019} found.",
    "The daily maps are free at \\url{https://example.org/maps} since 2021.",
    "\\begin{equation}\nE = mc^2\n\\end{equation}",
    "\\begin{figure}\n\\includegraphics{map}\n\\caption{Albedo of the six zones, by year.}\n\\end{figure}",
    "\\begin{table}\n\\caption{Albedo of the ice in July.}\n\\begin{tabular}{lr}\nZone & Albedo \\\\\nNorth & 0.61 \\\\\nSouth & 0.48 \\\\\n\\end{tabular}\n\\end{table}",
    "\\bibliography{refs}",
];

/// L'article une fois ses éléments retouchés.
fn reworked(edit: impl Fn(&mut Vec<&'static str>)) -> Carried {
    let mut all = ARTICLE_BODY.to_vec();
    edit(&mut all);
    carry(word(&ARTICLE), &tex(&all.join("\n\n")))
}

const MELT: &str = "\\begin{equation}\nM = \\frac{Q}{\\rho L}\n\\end{equation}";

#[test]
fn text_keeps_the_order_of_the_tex_around_what_moved() {
    let place = |all: &[String], said: &str| all.iter().position(|t| t.starts_with(said)).unwrap();
    // Le dernier paragraphe passe devant : il s'écrit là, et quitte sa place.
    let mut c = reworked(|all| {
        let maps = all.remove(7);
        all.insert(3, maps);
    });
    assert_eq!(left(&c), []);
    assert_eq!(shown_at(&mut c, 2), "[+The daily maps are free at https://example.org/maps since 2021.+][+¶+]");
    assert_eq!(bare(&mut c.clean).iter().filter(|t| t.starts_with("The daily maps")).count(), 1);
    // Une figure et un tableau échangent leur place, un paragraphe après
    // chacun : la figure se déplace à la main, le texte se suit.
    let mut c = reworked(|all| {
        all.swap(9, 10);
        all.insert(11, "Smoke comes from the west.");
        all.insert(10, "Ice darkens in July.");
    });
    let all = bare(&mut c.clean);
    assert!(place(&all, "Ice darkens") < place(&all, "Smoke comes"), "{all:?}");
}

#[test]
fn an_equation_that_moved_keeps_its_number() {
    // Une autre a pris sa place : elle n'en prend pas le numéro.
    let mut c = reworked(|all| {
        let energy = std::mem::replace(&mut all[8], "\\[ a_t = a_0 + b t \\]");
        all.push(energy);
    });
    let all = shown(&mut c.clean);
    let at = all.iter().position(|t| t == "(1)").unwrap();
    assert_eq!(all[at - 1], "$E=mc^{2}$");
}

#[test]
fn a_new_equation_without_its_number_is_told() {
    let mut c = reworked(|all| all.insert(9, MELT));
    assert_eq!(left(&c), [("number", "M = \\frac{Q}{\\rho L}")]);
    assert!(shown(&mut c.clean).contains(&"$M=\\frac{Q}{\\rho L}$".to_string()));
}

#[test]
fn a_figure_caption_never_becomes_that_of_a_table() {
    // La figure est partie, un tableau de plus est arrivé.
    let mut c = reworked(|all| {
        all[9] = "\\begin{table}\n\\caption{Days of smoke.}\n\\begin{tabular}{lr}\nZone & Days \\\\\nNorth & 12 \\\\\n\\end{tabular}\n\\end{table}";
    });
    assert!(bare(&mut c.clean).contains(&"Figure 1: Albedo of the six zones, by year.".to_string()));
    assert_eq!(left(&c), [("figure", "Days of smoke."), ("table", "Zone"), ("extra", "Figure 1: Albedo of the six zones, by year.")]);
}

#[test]
fn a_new_subtitle_takes_the_style_of_its_level() {
    let mut c = reworked(|all| all.insert(6, "\\subsection{Ice of July}"));
    let all = c.clean.model().unwrap().paragraphs;
    let new = all.iter().find(|p| p.text == "Ice of July").unwrap();
    assert_eq!((new.heading, left(&c)), (Some(2), vec![]));
}

#[test]
fn a_footnote_whose_text_went_elsewhere_keeps_its_place_and_is_told() {
    let mut c = reworked(|all| {
        let snow = all.remove(4);
        all.insert(6, snow);
    });
    assert_eq!(left(&c), [("note", "Not in every year.")]);
    assert_eq!(bare(&mut c.clean)[3], "1");
}

struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }

    fn pick(&mut self, all: &[&'static str]) -> &'static str {
        all[self.below(all.len())]
    }
}

/// L'article que l'on vient de retravailler : des éléments ajoutés, retirés,
/// déplacés, des mots changés. Il se compile encore.
fn edited(rng: &mut Rng) -> String {
    const NEW: [&str; 12] = [
        "Thin clouds stay in the images of every summer.",
        "\\section{Trends}",
        "\\subsection{Ice of July}",
        "\\paragraph{Ash.} It falls for a few days and stays until the snow.",
        "\\begin{itemize}\n\\item The lower zone, bare in July.\n\\item The upper zone, under snow.\n\\end{itemize}",
        "\\begin{enumerate}\n\\item Read the images.\n\\item Mask the clouds.\n\\end{enumerate}",
        "\\begin{equation}\nM = \\frac{Q}{\\rho L}\n\\end{equation}",
        "\\[ a_t = a_0 + b t \\]",
        "\\begin{quote}\nIce never sleeps, says the guide.\n\\end{quote}",
        "\\begin{table}\n\\caption{Days of smoke.}\n\\begin{tabular}{lr}\nZone & Days \\\\\nNorth & 12 \\\\\n\\end{tabular}\n\\end{table}",
        "\\begin{figure}\n\\includegraphics{days}\n\\caption{Days of smoke in every zone.}\n\\end{figure}",
        "\\clearpage",
    ];
    const INLINE: [&str; 20] = [
        "very", "\\emph{dark}", "\\textbf{red}", "$x$", "$\\beta_1 = 0.5$", "\\SI{1.3}{\\kilo\\metre}", "\\citep{tremblay2023}", "\\citet{roy2021}", "\\footnote{A wet snow.}", "(see \\url{https://example.org/a})", "30--40\\%",
        "12~km", "---", "``dark''", "\\'ecole", "CO\\textsubscript{2}", "m\\textsuperscript{2}", "and\\ldots{}", "\\og glace \\fg{}", "% to check\n",
    ];
    let mut all: Vec<String> = ARTICLE_BODY.iter().map(|e| e.to_string()).collect();
    for _ in 0..=rng.below(4) {
        // Le titre, la première section et la bibliographie restent en place.
        let (k, to) = (3 + rng.below(all.len() - 4), 3 + rng.below(all.len() - 3));
        let prose = |e: &str| !e.starts_with('\\');
        match rng.below(9) {
            0 => all.insert(to, all[k].clone()),
            1 if all.len() > 6 => drop(all.remove(k)),
            2 => {
                let e = all.remove(k);
                all.insert(to.min(all.len() - 1), e);
            }
            3 => all.insert(to, rng.pick(&NEW).into()),
            4 if all[k].contains("\\\\\n") => {
                let mut rows: Vec<String> = all[k].split_inclusive("\\\\\n").map(Into::into).collect();
                let (from, to) = (rng.below(rows.len() - 1), rng.below(rows.len() - 1));
                match rng.below(3) {
                    0 if from > 0 => rows.insert(to.max(1), rows[from].clone()),
                    1 if from > 0 => drop(rows.remove(from)),
                    _ => rows[to] = rows[to].replace("0.61", "0.63").replace("South", "Far south"),
                }
                all[k] = rows.concat();
            }
            // Un paragraphe coupé en deux, ou joint à celui d'avant.
            5 if prose(&all[k]) => all[k] = all[k].replacen(". ", ".\n\n", 1),
            6 if prose(&all[k]) && prose(&all[k - 1]) => {
                let e = all.remove(k);
                all[k - 1] = format!("{} {e}", all[k - 1]);
            }
            _ if prose(&all[k]) => {
                let mut words: Vec<&str> = all[k].split(' ').collect();
                let at = rng.below(words.len());
                let end = (at + rng.below(4)).min(words.len());
                let inside = words[..at].concat().matches('$').count() % 2 == 1;
                if !inside && !words[at..end].concat().contains(['\\', '$', '{', '}']) {
                    let new = (rng.below(3) > 0).then(|| rng.pick(&INLINE));
                    words.splice(at..end, new);
                    all[k] = words.join(" ");
                }
            }
            _ => {}
        }
    }
    all.join("\n\n")
}

/// L'article au milieu d'une frappe : une accolade, une équation, un tableau
/// restés ouverts, une ligne en double. Il ne se compile pas toujours.
fn unfinished(rng: &mut Rng) -> String {
    const BITS: [&str; 40] = [
        "é", "{", "}", "[", "]", "$", "\\", "^", "_", "%", "~", "&", "&&", "\n\n", "\\\\\n", "\\cite{", "\\citep{roy2021}", "\\ref{", "\\SI{1.3}{", "\\text{é", "\\begin{figure}", "\\end{figure}", "\\begin{equation}",
        "\\end{equation}", "\\begin{tabular}{ll}", "\\end{tabular}", "\\begin{itemize}", "\\end{itemize}", "\\item ", "\\caption{", "\\footnote{", "\\section{", "\\subsection{Ice}\n", "\\paragraph{", "\\shortstack{a\\\\",
        "\\multicolumn{2}{c}{", "\\frac{1}{", "\\[", "\\url{", "\\input{",
    ];
    let mut text = ARTICLE_BODY.join("\n\n");
    for _ in 0..=rng.below(4) {
        let mut lines: Vec<&str> = text.split('\n').collect();
        let (k, to) = (rng.below(lines.len()), rng.below(lines.len()));
        match rng.below(6) {
            0 => lines.insert(to, lines[k]),
            1 => drop(lines.remove(k)),
            _ => {
                let chars: Vec<char> = text.chars().collect();
                let at = rng.below(chars.len());
                let (gone, new) = if rng.below(3) == 0 { (rng.below(60), "") } else { (0, rng.pick(&BITS)) };
                text = chars[..at].iter().chain(&new.chars().collect::<Vec<_>>()).chain(chars.iter().skip(at + gone)).collect();
                continue;
            }
        }
        text = lines.join("\n");
    }
    text
}

/// Renvoie des .tex tirés au hasard ; en cas d'échec, le .tex fautif.
fn by_chance(rounds: usize, seed: u64, body: fn(&mut Rng) -> String, check: fn(Docx, &TexText, Carried)) {
    let (word, mut rng) = (word(&ARTICLE), Rng(seed));
    for _ in 0..rounds {
        let body = body(&mut rng);
        let sent = std::panic::catch_unwind(|| match feedback::carry(&word, &tex(&body), &sig("Alex Martin")) {
            Ok(out) => check(word.clone(), &tex(&body), out),
            Err(e) => assert!(["ne ressemble pas", "numérote ses citations"].iter().any(|why| e.to_string().contains(why)), "{e}"),
        });
        assert!(sent.is_ok(), "ce .tex, graine {seed} :\n{body}");
    }
}

/// Le texte s'écrit en entier du premier coup, et ce qui n'a pas pu s'écrire
/// se redit.
fn written_whole(word: Docx, tex: &TexText, out: Carried) {
    let (mut out, again) = twice(word, tex, out);
    // Sauf une équation devenue du texte, et le numéro d'une équation dans un
    // Word qui n'en montre plus aucun.
    let numbered = bare(&mut out.clean).iter().any(|t| t == "(1)");
    let doubts = |c: &Carried| {
        let told = c.left.iter().filter(|l| l.why != "math" && (numbered || l.why != "number"));
        let mut all: Vec<(&'static str, String)> = told.map(|l| (l.why, l.text.clone())).collect();
        all.sort();
        all
    };
    assert_eq!(doubts(&again), doubts(&out));
}

fn kept_sound(word: Docx, _: &TexText, mut out: Carried) {
    sound(&word, &mut out);
}

#[test]
fn a_reworked_article_is_written_whole() {
    by_chance(60, 304, edited, written_whole);
}

#[test]
fn an_unfinished_article_never_breaks_the_word() {
    by_chance(60, 304, unfinished, kept_sound);
}

/// `RENVOIS=20000 cargo test --release -p atelier-docx --test renvoi_en_word -- --ignored`
#[test]
#[ignore = "exploration longue, lancée à la main"]
fn thousands_of_articles() {
    let read = |name: &str| std::env::var(name).ok().and_then(|v| v.parse().ok());
    let (rounds, seed) = (read("RENVOIS").unwrap_or(5000), read("GRAINE").unwrap_or(1) as u64);
    by_chance(rounds, seed, edited, written_whole);
    by_chance(rounds, seed, unfinished, kept_sound);
}
