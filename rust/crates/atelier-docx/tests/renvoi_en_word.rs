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

/// Ce passage de Word : `/italique/`, `_{indice}`, `$équation$`,
/// `<adresse>`, `{1:passage}` sous le commentaire 1, `«champ»` (un renvoi, ou
/// une citation de Zotero), `‹contrôle de contenu›`, où l'on n'écrit pas,
/// `†note de bas de page†`.
fn runs(text: &str, more: &mut Extras) -> String {
    let run = |look: &str, t: &str| if t.is_empty() { String::new() } else { format!("<w:r><w:rPr>{look}</w:rPr><w:t xml:space=\"preserve\">{t}</w:t></w:r>") };
    let Some(at) = text.find(['/', '_', '$', '<', '{', '«', '‹', '†']) else { return run("", text) };
    let (before, rest) = text.split_at(at);
    let (open, close) = [("/", "/"), ("_{", "}"), ("$", "$"), ("<", ">"), ("«", "»"), ("‹", "›"), ("†", "†"), ("{", "}")].into_iter().find(|m| rest.starts_with(m.0)).unwrap();
    let (inner, after) = rest[open.len()..].split_once(close).unwrap();
    let inside = match open {
        "/" => run("<w:i/>", inner),
        "_{" => run("<w:vertAlign w:val=\"subscript\"/>", inner),
        "$" => format!("<m:oMath xmlns:m=\"http://schemas.openxmlformats.org/officeDocument/2006/math\">{}</m:oMath>", omml(inner)),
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
    let mut out = feedback::carry(&word, tex, &sig("Alex Martin")).unwrap();
    // Relus par l'éditeur, sans défaut que Word réparerait.
    for d in [&mut out.tracked, &mut out.clean] {
        *d = reopen(d);
        assert!(check::problems(d).unwrap().is_empty(), "{:?}", check::problems(d).unwrap());
    }
    // Tout refusé, le Word du relecteur revient.
    let mut back = reopen(&out.tracked);
    decide_all(&mut back, Decision::Reject, None).unwrap();
    assert_eq!(bare(&mut back), bare(&mut word.clone()));
    // Refait depuis la version propre, il n'y a plus rien à changer.
    let again = feedback::carry(&out.clean, tex, &sig("Alex Martin")).unwrap();
    assert_eq!((again.changed, again.added, again.removed, again.listed, again.unlisted), (0, 0, 0, 0, 0), "{:?}", shown(&mut again.tracked.clone()));
    // Ce qui n'a pas pu s'écrire se signale encore ; un champ devenu du texte,
    // non.
    let sorted = |c: &Carried| {
        let mut all: Vec<(&'static str, Option<usize>, String)> = c.left.iter().filter(|l| l.why != "field").map(|l| (l.why, l.line, l.text.clone())).collect();
        all.sort();
        all
    };
    assert_eq!(sorted(&again), sorted(&out));
    out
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

/// Pandoc fait d'un degré une équation : rien devant, « ° » en exposant.
#[test]
fn an_equation_that_shows_the_same_sign_stays() {
    let t = tex("Summer air warmed by 1.3~$^{\\circ}$C at the camp, or 0.05~$^\\circ$C~yr$^{-1}$.");
    let mut c = carry(word(&["Summer air warmed by 1.2\u{a0}$\u{200b}^{\\circ}$C at the camp, or 0.05\u{a0}$\u{200b}^{\\circ}$C\u{a0}yr$\u{200b}^{-1}$."]), &t);
    assert_eq!(shown(&mut c.tracked), ["Summer air warmed by [-1.2-][+1.3+]\u{a0}${}^{\\circ}$C at the camp, or 0.05\u{a0}${}^{\\circ}$C\u{a0}yr${}^{-1}$."]);
}

#[test]
fn a_table_of_the_same_shape_is_compared_cell_by_cell() {
    let table = |v: &str| format!("\\section{{Results}}\nThe zones differ, as the table shows for each of them.\n\\begin{{table}}\n\\begin{{tabular}}{{lr}}\n\\toprule\nZone & Albedo \\\\\n\\midrule\nNorth & {v} \\\\\nSouth & 0.48 \\\\\n\\bottomrule\n\\end{{tabular}}\n\\end{{table}}\nMelt starts late in the north of the range.\n");
    let paras = ["# Results", "The zones differ, as the table shows for each of them.", "| Zone | Albedo", "| North | 0.61", "| South | 0.48", "Melt starts late in the north of the range."];
    let mut c = carry(word(&paras), &tex(&table("0.63")));
    assert_eq!(shown(&mut c.tracked)[2..8], ["Zone", "Albedo", "North", "0.[-61-][+63+]", "South", "0.48"].map(|t| t.replace("0.[-61-][+63+]", "[-0.61-][+0.63+]")));
    // D'une autre forme, il se signale.
    let other = table("0.63").replace("South & 0.48", "Centre & 0.52 \\\\\nSouth & 0.48");
    let mut c = feedback::carry(&word(&paras), &tex(&other), &sig("Alex Martin")).unwrap();
    assert_eq!(left(&c), [("table", "Zone")]);
    assert_eq!(shown(&mut c.clean)[5], "0.61");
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
    assert_eq!(now[2].replace('\u{a0}', " "), paras[2].replace("valley", "valley[+ and Fig. 4 of H_{2}O at 5 °C and 9 m s−1, or “ice”+]"));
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
