//! Effacer ou remplacer d'un geste une sélection qui traverse des paragraphes,
//! des tableaux, des champs ou des équations, comme dans Word. Chaque cas est
//! joué sans suivi puis en suivi : tout accepter doit valoir la version sans
//! suivi, et tout refuser rendre le document d'avant.

mod common;

use atelier_docx::model::Para;
use atelier_docx::ops::{Op, apply};
use atelier_docx::{Docx, check};
use common::*;
use serde_json::{Value, json};

/// Le tableau de `table()`, tel que le montre `lines`.
const T: &str = "[0.0.0] a1 / [0.0.1] b1 / [0.1.0] a2 / [0.1.1] b2";
/// Début et fin d'un champ (une bibliographie Zotero).
const BEGIN: &str = "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText xml:space=\"preserve\"> ADDIN ZOTERO_BIBL </w:instrText></w:r><w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>";
const END: &str = "<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>";
const MATH: &str = "<m:oMath><m:r><m:t>a=b</m:t></m:r></m:oMath>";

fn t(text: &str) -> String {
    if text.is_empty() { String::new() } else { format!("<w:r><w:t xml:space=\"preserve\">{text}</w:t></w:r>") }
}

fn p(ppr: &str, inner: &str) -> String {
    format!("<w:p><w:pPr>{ppr}</w:pPr>{inner}</w:p>")
}

fn para(text: &str) -> String {
    p("", &t(text))
}

fn title(text: &str) -> String {
    p("<w:pStyle w:val=\"Titre1\"/>", &t(text))
}

fn rev(kind: &str, id: u32, author: &str, inner: &str) -> String {
    format!("<w:{kind} w:id=\"{id}\" w:author=\"{author}\" w:date=\"2026-10-01T09:00:00Z\">{inner}</w:{kind}>")
}

fn row(trpr: &str, cells: &[&str]) -> String {
    let cells: String = cells.iter().map(|c| format!("<w:tc><w:tcPr><w:tcW w:w=\"2000\" w:type=\"dxa\"/></w:tcPr>{}</w:tc>", c.split('\n').map(para).collect::<String>())).collect();
    format!("<w:tr>{trpr}{cells}</w:tr>")
}

fn table_of(rows: &str) -> String {
    format!("<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w=\"2000\"/><w:gridCol w:w=\"2000\"/></w:tblGrid>{rows}</w:tbl>")
}

fn table() -> String {
    table_of(&(row("", &["a1", "b1"]) + &row("", &["a2", "b2"])))
}

/// Ce qu'on lit : `[tableau.ligne.cellule] Style| texte`, avec `-effacé-` et
/// `+ajouté+`, et `¶-` ou `¶+` quand la marque de paragraphe est en suivi.
fn lines(d: &mut Docx) -> String {
    let m = d.model().unwrap();
    let mark = |id: Option<u32>| id.and_then(|id| m.changes.iter().find(|c| c.id == id)).map_or("", |c| if c.kind == "paragraph-del" { "¶-" } else { "¶+" });
    let line = |p: &Para| {
        let seat = p.cell.map_or(String::new(), |[t, r, c]| format!("[{t}.{r}.{c}] "));
        let style = p.style.as_deref().filter(|s| *s != "Normal").map_or(String::new(), |s| format!("{s}| "));
        let text: String = p
            .segments
            .iter()
            .map(|s| match s.rev {
                Some("ins") => format!("+{}+", s.text),
                Some("del") => format!("-{}-", s.text),
                _ => s.text.clone(),
            })
            .collect();
        seat + &style + &text + mark(p.mark_change)
    };
    m.paragraphs.iter().map(line).collect::<Vec<_>>().join(" / ")
}

/// Applique une opération, puis relit le paquet : il n'a pris aucun défaut.
fn go(d: &mut Docx, op: Value, tracked: bool) -> Result<Value, String> {
    let op: Op = serde_json::from_value(op).unwrap();
    let before = check::problems(d).unwrap();
    let done = apply(d, &op, tracked, &sig("Thierry")).map_err(|e| e.0)?;
    *d = reopen(d);
    assert_eq!(check::problems(d).unwrap(), before, "défauts après {op:?}");
    Ok(done)
}

/// L'opération qui efface `sel` (« 1:3 6:2 ») et tape `with` à la place.
fn cut(sel: &str, with: &str) -> Value {
    let ends: Vec<(usize, usize)> = sel.split(' ').map(|e| e.split_once(':').unwrap()).map(|(k, at)| (k.parse().unwrap(), at.parse().unwrap())).collect();
    json!({"op": "delete_range", "paragraph": format!("p{}", ends[0].0), "start": ends[0].1, "to": format!("p{}", ends[1].0), "end": ends[1].1, "with": with})
}

fn caret(done: &Value) -> String {
    format!("{}:{}", &done["paragraph"].as_str().unwrap()[1..], done["at"])
}

/// Joue des gestes sur `body` : la sélection, ce qu'on tape, ce qu'on lit
/// ensuite, et le curseur (« 2:0 6:0 » s'il n'a pas le même rang en suivi, où
/// ce qui part reste à l'écran).
fn play(body: &[String], cases: &[(&str, &str, String, &str)]) {
    for (sel, with, want, at) in cases {
        let ctx = format!("{sel} « {with} »");
        let (at, marked) = at.split_once(' ').unwrap_or((at, at));
        let mut d = with_body(body);
        let was = lines(&mut d);
        let done = go(&mut d, cut(sel, with), false).unwrap_or_else(|e| panic!("{ctx} : {e}"));
        assert_eq!((lines(&mut d).as_str(), caret(&done).as_str()), (want.as_str(), at), "{ctx}, sans suivi");

        let mut d = with_body(body);
        let done = go(&mut d, cut(sel, with), true).unwrap_or_else(|e| panic!("{ctx}, en suivi : {e}"));
        let during = lines(&mut d);
        assert_eq!(caret(&done), marked, "{ctx}, en suivi : {during}");
        let mut back = d.clone();
        go(&mut back, json!({"op": "reject_all"}), true).unwrap();
        assert_eq!(lines(&mut back), was, "{ctx}, refusé : {during}");
        go(&mut d, json!({"op": "accept_all"}), true).unwrap();
        assert_eq!(&lines(&mut d), want, "{ctx}, accepté : {during}");
    }
}

/// Ce qu'on lit en suivi, et le document.
fn marked(body: &[String], sel: &str, with: &str) -> (String, Docx) {
    let mut d = with_body(body);
    go(&mut d, cut(sel, with), true).unwrap();
    (lines(&mut d), d)
}

/// Un titre, un paragraphe, un tableau, deux paragraphes.
fn page() -> [String; 5] {
    [title("Un titre"), para("Premier."), table(), para("Après."), para("Fin.")]
}

#[test]
fn des_paragraphes_se_rejoignent() {
    let case = |sel, with, head: &str, at| (sel, with, format!("{head} / {T} / Après. / Fin."), at);
    play(
        &page(),
        &[
            // Le premier garde sa mise en forme, s'il lui reste du texte.
            case("0:3 1:2", "", "Titre1| Un emier.", "0:3"),
            case("0:3 1:2", "X", "Titre1| Un Xemier.", "0:4"),
            case("0:3 1:2", "X\nY\nZ", "Titre1| Un X / Titre1| Y / Titre1| Zemier.", "2:1"),
            case("0:3 1:8", "X\nY\nZ", "Titre1| Un X / Y / Z", "2:1"),
            // Entrée sur une sélection : le reste garde la sienne.
            case("0:3 1:2", "\n", "Titre1| Un  / emier.", "1:0"),
            case("0:3 1:0", "\n", "Titre1| Un  / Premier.", "1:0"),
            // Un titre pris en trois clics : la ligne suivante ne change pas.
            case("0:0 1:0", "", "Premier.", "0:0"),
            case("0:0 1:0", "Neuf", "Titre1| Neuf / Premier.", "0:4"),
            case("0:0 1:0", "Neuf\nDeux", "Titre1| Neuf / Deux / Premier.", "1:4"),
            case("0:0 1:0", "Neuf\n", "Titre1| Neuf / Premier.", "1:0"),
            case("0:0 1:0", "\n", "Titre1|  / Premier.", "1:0"),
            case("0:0 0:8", "Neuf\nDeux", "Titre1| Neuf / Deux / Premier.", "1:4"),
            case("0:0 1:8", "Neuf\nDeux", "Titre1| Neuf / Deux", "1:4"),
        ],
    );
    let doc = [title("Titre"), para(""), para("Suite."), title(""), para("Fin.")];
    let case = |sel, with, want: &str, at| (sel, with, want.to_string(), at);
    play(
        &doc,
        &[
            // Une ligne vide garde la sienne aussi, et part comme une autre.
            case("0:0 1:0", "", " / Suite. / Titre1|  / Fin.", "0:0"),
            case("0:0 1:0", "Neuf\n", "Titre1| Neuf /  / Suite. / Titre1|  / Fin.", "1:0"),
            case("0:0 2:0", "", "Suite. / Titre1|  / Fin.", "0:0"),
            case("1:0 2:0", "", "Titre1| Titre / Suite. / Titre1|  / Fin.", "1:0"),
            case("2:0 3:0", "", "Titre1| Titre /  / Titre1|  / Fin.", "2:0"),
            case("3:0 4:0", "", "Titre1| Titre /  / Suite. / Fin.", "3:0"),
        ],
    );
}

#[test]
fn un_tableau_couvert_part_avec_la_selection() {
    let case = |sel, with, want: &str, at| (sel, with, want.to_string(), at);
    play(
        &page(),
        &[
            case("0:0 7:4", "", "", "0:0"),
            case("0:0 7:4", "Neuf\nDeux", "Titre1| Neuf / Deux", "1:4"),
            // Des lignes entières ne laissent pas de ligne vide.
            case("1:0 6:0", "", "Titre1| Un titre / Après. / Fin.", "1:0"),
            case("1:0 5:2", "", "Titre1| Un titre / Après. / Fin.", "1:0"),
            case("1:3 6:2", "", "Titre1| Un titre / Prerès. / Fin.", "1:3"),
            case("1:3 5:2", "", "Titre1| Un titre / Pre / Après. / Fin.", "1:3"),
            case("1:2 5:2", "X\nY", "Titre1| Un titre / PrX / Y / Après. / Fin.", "2:1"),
            case("1:2 6:2", "\u{b}", "Titre1| Un titre / Pr\nrès. / Fin.", "1:3"),
            case("1:2 6:2", "\n", "Titre1| Un titre / Pr / rès. / Fin.", "2:0 6:0"),
            // Commencée dans le tableau : on écrit après lui.
            case("2:0 6:0", "", "Titre1| Un titre / Premier. / Après. / Fin.", "2:0 6:0"),
            case("2:0 6:0", "X", "Titre1| Un titre / Premier. / XAprès. / Fin.", "2:1 6:1"),
            case("2:0 6:3", "", "Titre1| Un titre / Premier. / ès. / Fin.", "2:0 6:0"),
            case("2:0 6:3", "X\nY", "Titre1| Un titre / Premier. / X / Yès. / Fin.", "3:1 7:1"),
            case("2:0 6:3", "X\n", "Titre1| Un titre / Premier. / X / ès. / Fin.", "3:0 7:0"),
            case("2:0 7:1", "X\n", "Titre1| Un titre / Premier. / X / in.", "3:0 7:0"),
        ],
    );
    // En suivi, les lignes sont barrées avec leur texte et restent à l'écran.
    let struck = "[0.0.0] -a1- / [0.0.1] -b1- / [0.1.0] -a2- / [0.1.1] -b2-";
    let (seen, mut d) = marked(&page(), "1:3 6:2", "");
    assert_eq!(seen, format!("Titre1| Un titre / Pre-mier.-¶- / {struck} / -Ap-rès. / Fin."));
    assert_eq!(d.document_xml().matches("<w:trPr><w:del ").count(), 2);
    go(&mut d, json!({"op": "accept_all"}), true).unwrap();
    assert!(!d.document_xml().contains("<w:tbl"));
    if let Some(txt) = libreoffice_text(&d.to_bytes().unwrap()) {
        assert!(txt.contains("Un titre\nPrerès.\nFin."), "{txt}");
    }
}

#[test]
fn dans_un_tableau_seul_le_texte_part() {
    let case = |sel, with, want: String, at| (sel, with, format!("Titre1| Un titre / {want} / Fin."), at);
    play(
        &page(),
        &[
            // Tout le tableau, et rien d'autre : ses cellules se vident.
            case("2:0 5:2", "", "Premier. / [0.0.0]  / [0.0.1]  / [0.1.0]  / [0.1.1]  / Après.".into(), "2:0"),
            case("2:1 3:1", "", "Premier. / [0.0.0] a / [0.0.1] 1 / [0.1.0] a2 / [0.1.1] b2 / Après.".into(), "2:1"),
            case("2:1 3:1", "X\nY", "Premier. / [0.0.0] aX / [0.0.0] Y / [0.0.1] 1 / [0.1.0] a2 / [0.1.1] b2 / Après.".into(), "3:1"),
            // Un tableau pris en partie reste, avec toutes ses cellules.
            case("1:3 3:1", "", "Pre / [0.0.0]  / [0.0.1] 1 / [0.1.0] a2 / [0.1.1] b2 / Après.".into(), "1:3"),
            case("4:1 6:2", "", "Premier. / [0.0.0] a1 / [0.0.1] b1 / [0.1.0] a / [0.1.1]  / rès.".into(), "4:1"),
            case("4:1 6:2", "X", "Premier. / [0.0.0] a1 / [0.0.1] b1 / [0.1.0] aX / [0.1.1]  / rès.".into(), "4:2"),
            // Un paragraphe entier devant un tableau : pas de ligne vide.
            case("1:0 2:0", "", format!("{T} / Après."), "1:0"),
            case("1:0 2:0", "X", format!("X / {T} / Après."), "1:1"),
        ],
    );
    let doc = [para("Un."), table_of(&(row("", &["a\nb\nc", "d"]) + &row("", &["e", "f"]))), para("Fin.")];
    let case = |sel, want: &str, at| (sel, "", format!("Un. / {want} / [0.1.0] e / [0.1.1] f / Fin."), at);
    play(
        &doc,
        &[
            case("1:1 3:0", "[0.0.0] ac / [0.0.1] d", "1:1"),
            case("2:0 4:1", "[0.0.0] a / [0.0.0]  / [0.0.1] ", "2:0"),
            case("1:0 3:1", "[0.0.0]  / [0.0.1] d", "1:0"),
            case("3:0 4:0", "[0.0.0] a / [0.0.0] b / [0.0.0]  / [0.0.1] d", "3:0"),
        ],
    );
}

#[test]
fn les_lignes_vides_autour_des_tableaux() {
    let doc = [para("Un."), para(""), table(), para(""), table(), para("Fin.")];
    let u = T.replace("[0.", "[1.");
    let case = |sel, want: String, at| (sel, "", format!("Un. / {want}Fin."), at);
    play(
        &doc,
        &[
            // Devant un tableau, elle part, et le curseur va dans sa première
            // cellule ; entre deux tableaux elle reste : sans elle, Word n'en
            // ferait qu'un.
            case("1:0 2:0", format!("{T} /  / {u} / "), "1:0"),
            case("6:0 7:0", format!(" / {T} /  / {u} / "), "6:0"),
            case("0:3 2:0", format!("{T} /  / {u} / "), "0:3"),
            case("2:0 10:2", " / ".into(), "2:0 6:0"),
            case("2:0 6:0", format!(" /  / {T} / "), "2:0 6:0"),
            case("6:0 10:2", format!(" / {T} / "), "6:0"),
        ],
    );
    // Deux tableaux qui se touchent, barrés puis acceptés d'un coup.
    let doc = [para("Un."), table(), table(), para("Fin.")];
    let (_, mut d) = marked(&doc, "1:0 9:0", "");
    go(&mut d, json!({"op": "accept_all"}), true).unwrap();
    assert_eq!(lines(&mut d), "Un. / Fin.");
}

#[test]
fn un_controle_de_contenu_ne_part_que_sans_suivi() {
    let doc = [para("Un."), format!("<w:sdt><w:sdtPr/><w:sdtContent>{}{}</w:sdtContent></w:sdt>", para("Dedans."), para("Encore.")), para("Fin.")];
    for (sel, tracked, want) in [
        ("0:1 3:1", false, "Uin."),
        ("0:1 3:1", true, "U-n.- / -Dedans.-¶- / -Encore.- / -F-in."),
        ("0:0 1:0", false, "Dedans. / Encore. / Fin."),
        ("0:0 1:3", true, "-Un.-¶- / -Ded-ans. / Encore. / Fin."),
        ("2:2 3:1", false, "Un. / Dedans. / En / in."),
    ] {
        let mut d = with_body(&doc);
        go(&mut d, cut(sel, ""), tracked).unwrap();
        assert_eq!(lines(&mut d), want, "{sel}");
        assert_eq!(d.document_xml().contains("<w:sdt>"), want != "Uin.");
    }
}

#[test]
fn un_champ_sur_plusieurs_paragraphes_garde_sa_structure() {
    let doc = [para("Avant."), p("", &(BEGIN.to_string() + &t("Ref un"))), para("Ref deux"), p("", &(t("Ref trois") + END)), para("Après.")];
    let case = |sel, with, want: &str, at| (sel, with, want.to_string(), at);
    play(
        &doc,
        &[
            // Couvert en entier, il part avec la sélection.
            case("1:0 4:0", "", "Avant. / Après.", "1:0"),
            case("1:0 3:9", "", "Avant. /  / Après.", "1:0"),
            case("0:3 3:9", "X", "AvaX / Après.", "0:4"),
            // Une de ses lignes s'efface comme une autre.
            case("1:0 2:0", "", "Avant. / Ref deux / Ref trois / Après.", "1:0"),
            case("2:0 3:0", "", "Avant. / Ref un / Ref trois / Après.", "2:0"),
            case("2:0 4:0", "", "Avant. / Ref un / Après.", "2:0"),
            case("0:3 2:0", "", "AvaRef deux / Ref trois / Après.", "0:3"),
        ],
    );
    for (sel, tracked, bounds) in [("1:0 4:0", false, 0), ("1:0 2:0", false, 3), ("1:0 2:0", true, 3), ("2:0 4:0", false, 3)] {
        let mut d = with_body(&doc);
        go(&mut d, cut(sel, ""), tracked).unwrap();
        let x = d.document_xml();
        assert_eq!((x.matches("<w:fldChar").count(), x.contains("delInstrText")), (bounds, false), "{sel}");
    }
    // En suivi, son code se barre avec lui.
    let (_, d) = marked(&doc, "1:0 4:0", "");
    assert!(d.document_xml().contains("<w:delInstrText") && !d.document_xml().contains("<w:instrText"));
    // Au milieu d'une référence, non : Zotero la réécrirait.
    let mut d = with_body(&doc);
    for sel in ["2:2 2:5", "0:3 2:3"] {
        assert!(go(&mut d, cut(sel, ""), true).unwrap_err().contains("citation Zotero"));
    }
}

#[test]
fn un_champ_simple_se_barre_sous_sa_forme_longue() {
    let seq = format!("<w:fldSimple w:instr=\" SEQ Figure \">{}</w:fldSimple>", t("1"));
    let doc = [p("", &(t("Figure ") + &seq + &t(". Carte"))), para("Fin.")];
    let case = |sel, want: &str, at| (sel, "", want.to_string(), at);
    play(&doc, &[case("0:7 0:8", "Figure . Carte / Fin.", "0:7"), case("0:0 1:0", "Fin.", "0:0"), case("0:3 1:1", "Figin.", "0:3")]);
    // Un `w:del` ne peut pas contenir de `w:fldSimple`.
    let (seen, mut d) = marked(&doc, "0:7 0:8", "");
    assert_eq!(seen, "Figure -1-. Carte / Fin.");
    let x = d.document_xml();
    assert!(!x.contains("w:fldSimple") && x.contains("<w:delInstrText xml:space=\"preserve\"> SEQ Figure </w:delInstrText>"), "{x}");
    go(&mut d, json!({"op": "reject_all"}), true).unwrap();
    assert!(d.document_xml().contains("<w:instrText xml:space=\"preserve\"> SEQ Figure </w:instrText>"));
}

#[test]
fn un_renvoi_qu_on_vient_d_ajouter_s_efface_sans_trace() {
    let mark = |kind: &str| format!("<w:r><w:fldChar w:fldCharType=\"{kind}\"/></w:r>");
    let cite = [mark("begin"), "<w:r><w:instrText xml:space=\"preserve\"> REF _Ref1 \\h </w:instrText></w:r>".into(), mark("separate"), t("Figure 1"), mark("end")].concat();
    let page = |who: &str, inner: &str| [p("", &(t("Voir ") + &rev("ins", 90, who, inner) + &t(" ici."))), para("Fin.")];
    let among = t("la ") + &cite + &t(" belle");
    for (inner, sel, with, want) in [
        // Seul dans son ajout, ou entre deux mots du même ajout.
        (&cite, "0:5 0:13", "", "Voir  ici. / Fin."),
        (&cite, "0:5 0:13", "x", "Voir +x+ ici. / Fin."),
        (&cite, "0:2 0:15", "", "Vo-ir  i-ci. / Fin."),
        (&among, "0:8 0:16", "", "Voir +la  belle+ ici. / Fin."),
        (&among, "0:2 1:1", "", "Vo-ir  ici.-¶- / -F-in."),
    ] {
        let (seen, d) = marked(&page("Thierry", inner), sel, with);
        assert_eq!(seen, want, "{sel} « {with} »");
        let x = d.document_xml();
        assert!(!x.contains("w:fldChar") && !x.contains("nstrText"), "{sel} : {x}");
    }
    // Entrée passe devant ou derrière, jamais dedans.
    for (at, want) in [(5, "Voir ¶+ / +Figure 1+ ici. / Fin."), (13, "Voir +Figure 1+¶+ /  ici. / Fin.")] {
        let mut d = with_body(&page("Thierry", &cite));
        go(&mut d, json!({"op": "split", "paragraph": "p0", "at": at}), true).unwrap();
        assert_eq!(lines(&mut d), want);
    }
    let mut d = with_body(&page("Thierry", &cite));
    assert!(go(&mut d, json!({"op": "split", "paragraph": "p0", "at": 8}), true).unwrap_err().contains("champ"));
    // Celui d'un autre se refuse, il ne se barre pas.
    let mut d = with_body(&page("Marie Roy", &cite));
    assert!(go(&mut d, cut("0:5 0:13", ""), true).unwrap_err().contains("ajouté en suivi par Marie Roy"));
}

#[test]
fn une_equation_se_barre_d_un_bloc() {
    let doc = [p("", &(t("Soit ") + MATH + &t(" ici."))), p("", MATH), p("", &format!("<m:oMathPara>{MATH}</m:oMathPara>")), para("Fin.")];
    let case = |sel, with, want: &str, at| (sel, with, want.to_string(), at);
    play(
        &doc,
        &[
            case("0:5 0:8", "", "Soit  ici. / a=b / a=b / Fin.", "0:5"),
            case("0:5 0:8", "x", "Soit x ici. / a=b / a=b / Fin.", "0:6"),
            case("0:3 1:3", "", "Soi / a=b / Fin.", "0:3"),
            case("1:0 2:0", "", "Soit a=b ici. / a=b / Fin.", "1:0"),
            case("2:0 3:0", "", "Soit a=b ici. / a=b / Fin.", "2:0"),
        ],
    );
    let (seen, d) = marked(&doc, "0:5 0:8", "x");
    assert_eq!(seen, "Soit -a=b-+x+ ici. / a=b / a=b / Fin.");
    assert!(d.document_xml().contains(&format!("{MATH}</w:del>")), "{}", d.document_xml());
    if let Some(txt) = libreoffice_text(&d.to_bytes().unwrap()) {
        assert!(txt.contains("Fin."), "{txt}");
    }

    // Celle qu'on vient soi-même d'ajouter part sans trace ; celle d'un autre
    // se barre dans son ajout, avec le paragraphe entier.
    let mine = [p("", &(t("Et ") + &rev("ins", 90, "Thierry", MATH) + &t(" là."))), para("Fin.")];
    assert_eq!(marked(&mine, "0:3 0:6", "").0, "Et  là. / Fin.");
    let other = [p("", &(t("Et ") + &rev("ins", 90, "Marie Roy", MATH) + &t(" là."))), para("Fin.")];
    let (seen, mut d) = marked(&other, "0:0 1:0", "");
    assert_eq!(seen, "-Et --a=b-- là.-¶- / Fin.");
    go(&mut d, json!({"op": "accept_all"}), true).unwrap();
    assert_eq!(lines(&mut d), "Fin.");
}

fn tr_mark(kind: &str, author: &str) -> String {
    format!("<w:trPr><w:{kind} w:id=\"95\" w:author=\"{author}\" w:date=\"2026-10-01T09:00:00Z\"/></w:trPr>")
}

#[test]
fn des_lignes_deja_en_suivi() {
    let doc = |first: &str| [para("Un."), table_of(&(row(first, &["a1", "b1"]) + &row("", &["a2", "b2"]))), para("Fin.")];
    // Celle qu'on vient d'ajouter part sans trace, celle d'un autre se barre.
    let (seen, _) = marked(&doc(&tr_mark("ins", "Thierry")), "0:1 5:1", "");
    assert_eq!(seen, "U-n.-¶- / [0.0.0] -a2- / [0.0.1] -b2- / -F-in.");
    let (seen, d) = marked(&doc(&tr_mark("ins", "Marie Roy")), "0:1 5:1", "");
    assert_eq!(seen, "U-n.-¶- / [0.0.0] -a1- / [0.0.1] -b1- / [0.1.0] -a2- / [0.1.1] -b2- / -F-in.");
    assert_eq!(d.document_xml().matches("<w:del w:id").count(), 9);
    // Une ligne déjà barrée le reste sous le nom de qui l'a barrée.
    let (_, d) = marked(&doc(&tr_mark("del", "Marie Roy")), "0:1 5:1", "");
    assert_eq!(d.document_xml().matches("<w:del w:id=\"95\" w:author=\"Marie Roy\"").count(), 1);
    // Un tableau tout neuf disparaît, et les deux paragraphes n'en font qu'un.
    let ins = tr_mark("ins", "Thierry");
    let neuf = [para("Un."), table_of(&(row(&ins, &["a1", "b1"]) + &row(&ins, &["a2", "b2"]))), para("Fin.")];
    assert_eq!(marked(&neuf, "0:1 5:1", "").0, "U-n.-¶- / -F-in.");
}

#[test]
fn supprimer_un_tableau_ou_une_ligne() {
    let outer = table_of(&format!("<w:tr><w:tc><w:tcPr/>{}{}</w:tc></w:tr>", table(), para("fin de cellule")));
    for (body, at, want, seat) in [
        (vec![para("Un."), table(), para("Fin.")], "p3", "Un. / Fin.", "1:0 5:0"),
        // Dernier bloc avant la fin du document, ou entre deux tableaux.
        (vec![para("Un."), table(), table(), para("Fin.")], "p2", &format!("Un. / {T} / Fin."), "1:0 5:0"),
        // Un tableau dans une cellule : lui seul.
        (vec![para("Un."), outer, para("Fin.")], "p2", "Un. / [0.0.0] fin de cellule / Fin.", "1:0 5:0"),
    ] {
        let (seat, marked) = seat.split_once(' ').unwrap();
        let mut d = with_body(&body);
        let was = lines(&mut d);
        let mut back = d.clone();
        let done = go(&mut d, json!({"op": "delete_table", "paragraph": at}), false).unwrap();
        assert_eq!((lines(&mut d).as_str(), caret(&done).as_str()), (want, seat));
        let done = go(&mut back, json!({"op": "delete_table", "paragraph": at}), true).unwrap();
        assert_eq!(caret(&done), marked, "{}", lines(&mut back));
        // Barré une fois, il ne se barre pas deux.
        assert!(go(&mut back, json!({"op": "delete_table", "paragraph": at}), true).unwrap_err().contains("déjà supprimé"));
        let mut yes = back.clone();
        go(&mut yes, json!({"op": "accept_all"}), true).unwrap();
        assert_eq!(lines(&mut yes), want);
        go(&mut back, json!({"op": "reject_all"}), true).unwrap();
        assert_eq!(lines(&mut back), was);
    }
    // Ligne par ligne, la dernière emporte le tableau.
    let mut d = with_body(&page());
    let done = go(&mut d, json!({"op": "delete_row", "paragraph": "p3"}), false).unwrap();
    assert_eq!(lines(&mut d), "Titre1| Un titre / Premier. / [0.0.0] a2 / [0.0.1] b2 / Après. / Fin.");
    assert_eq!(caret(&done), "2:0");
    let done = go(&mut d, json!({"op": "delete_row", "paragraph": "p3"}), false).unwrap();
    assert_eq!(lines(&mut d), "Titre1| Un titre / Premier. / Après. / Fin.");
    assert_eq!(caret(&done), "2:0");
    assert!(!d.document_xml().contains("<w:tbl"));
    // Hors d'un tableau, rien à supprimer.
    assert!(go(&mut d, json!({"op": "delete_table", "paragraph": "p0"}), true).is_err());
}

#[test]
fn commentaires_signets_et_notes_restent() {
    let ids: Vec<u32> = open("christophe").model().unwrap().comments.iter().filter(|c| c.parent.is_none()).map(|c| c.id).collect();
    let id = ids[0];
    let from = format!("<w:commentRangeStart w:id=\"{id}\"/><w:bookmarkStart w:id=\"300\" w:name=\"_Ref1\"/>");
    let to = format!("<w:bookmarkEnd w:id=\"300\"/><w:commentRangeEnd w:id=\"{id}\"/><w:r><w:commentReference w:id=\"{id}\"/></w:r>");
    // Commentaire et signet pris en entier : ils restent, au point où était
    // leur texte.
    let doc = [para("Avant."), p("", &(from.clone() + &t("Dedans."))), table(), p("", &(t("Encore.") + &to)), para("Fin.")];
    for tracked in [false, true] {
        let mut d = with_body(&doc);
        go(&mut d, cut("0:3 7:2", ""), tracked).unwrap();
        if tracked {
            go(&mut d, json!({"op": "accept_all"}), true).unwrap();
        }
        assert_eq!(lines(&mut d), "Avan.");
        let m = d.model().unwrap();
        let c = m.comments.iter().find(|c| c.id == id).unwrap();
        assert_eq!((c.paragraph.as_deref(), c.quote.as_str()), (Some("p0"), ""));
        let x = d.document_xml();
        assert!(x.contains("w:name=\"_Ref1\"") && x.contains("<w:bookmarkEnd w:id=\"300\"/>") && x.contains("<w:commentReference"), "{x}");
    }

    // Une borne laissée entre deux blocs ferme le commentaire où elle est.
    let end = format!("<w:commentRangeEnd w:id=\"{id}\"/>");
    let doc = [p("", &(t("Le ") + &from + &t("névé."))), end, para("Suite."), p("", &format!("<w:r><w:commentReference w:id=\"{id}\"/></w:r>{}", t("Fin.")))];
    let m = with_body(&doc).model().unwrap();
    assert_eq!(m.comments.iter().find(|c| c.id == id).unwrap().quote, "névé.");

    // Appel de note : sans suivi, sa note part avec lui ; en suivi, elle reste.
    let call = "<w:r><w:rPr><w:rStyle w:val=\"Appelnotedebasdep\"/></w:rPr><w:footnoteReference w:id=\"1\"/></w:r>";
    let doc = [para("Un."), p("", &(t("Deux") + call)), para("Fin.")];
    for (tracked, notes) in [(false, 0), (true, 1)] {
        let mut d = with_body(&doc);
        go(&mut d, cut("0:1 2:1", ""), tracked).unwrap();
        assert_eq!(d.model().unwrap().notes.len(), notes);
    }

    // Tout le texte d'une note : son numéro reste.
    let mut d = open("christophe");
    let n = d.model().unwrap().notes[0].paragraphs[0].text.chars().count();
    go(&mut d, json!({"op": "delete_range", "paragraph": "n1.p0", "start": 0, "to": "n1.p0", "end": n}), false).unwrap();
    assert!(d.part("word/footnotes.xml").unwrap().unwrap().contains("<w:footnoteRef/>"));
}

#[test]
fn le_modele_dit_ce_que_la_lecture_et_l_original_ne_montrent_pas() {
    // Par paragraphe : `.` partout, `L` absent de la Lecture, `O` de l'Original, `x` des deux.
    let seen = |d: &mut Docx| {
        let sign = |p: &atelier_docx::model::Para| match (p.no_read, p.no_original) {
            (false, false) => '.',
            (true, false) => 'L',
            (false, true) => 'O',
            (true, true) => 'x',
        };
        d.model().unwrap().paragraphs.iter().map(sign).collect::<String>()
    };
    let mut d = with_body(&page());
    assert_eq!(seen(&mut d), "........");
    go(&mut d, json!({"op": "insert_row", "paragraph": "p2"}), true).unwrap();
    assert_eq!(seen(&mut d), "....OO....");
    // Tout le tableau s'en va : la ligne qu'on vient d'ajouter, sans trace.
    go(&mut d, json!({"op": "delete_table", "paragraph": "p2"}), true).unwrap();
    assert_eq!(seen(&mut d), "..LLLL..");
    // Barrée par l'un, ajoutée par l'autre : ni en Lecture, ni dans l'Original.
    let both = row(&format!("<w:trPr>{}{}</w:trPr>", rev("ins", 95, "Marie Roy", ""), rev("del", 96, "Thierry", "")), &["a1", "b1"]);
    assert_eq!(seen(&mut with_body(&[table_of(&both), para("Fin.")])), "xx.");

    let text = ["Un.", "Deux.", "Trois.", "Quatre."].map(para);
    for (sel, want) in [
        // De la fin d'un paragraphe à la fin d'un autre : pas de ligne vide de trop.
        ("0:3 2:6", ".LL."),
        ("0:1 1:5", ".L.."),
        // Des paragraphes entiers, sans la dernière marque : sa ligne vide reste.
        ("1:0 2:6", ".L.."),
        ("1:0 3:0", ".LL."),
        // Tout le document : il en reste une ligne vide.
        ("0:0 3:7", "LLL."),
    ] {
        let mut d = with_body(&text);
        go(&mut d, cut(sel, ""), true).unwrap();
        assert_eq!(seen(&mut d), want, "{sel}");
    }
    // Une Entrée en fin de paragraphe, puis du texte : l'Original n'a pas de ligne vide.
    let mut d = with_body(&text);
    go(&mut d, cut("1:5 1:5", "\nNeuf.\nEncore."), true).unwrap();
    assert_eq!(seen(&mut d), "..OO..");
    // Le texte barré autour d'un tableau barré n'en fait qu'un, pas autour d'un tableau gardé.
    let mut d = with_body(&page());
    go(&mut d, cut("1:2 6:6", ""), true).unwrap();
    assert_eq!(seen(&mut d).replace("LLLL", "T"), "..TL.");
    // La fin d'un champ ne se voit pas, mais demande un paragraphe : devant un
    // tableau elle garde sa ligne vide, ailleurs elle rejoint le suivant.
    let refs = |after: String| [p("", &(BEGIN.to_string() + &t("Ref un"))), p("", &(t("Ref deux") + END)), after, para("Fin.")];
    for (after, want, accepted) in [(table(), ".......", "Ref un /  / ["), (para("Suite."), ".L..", "Ref un / Suite. / Fin.")] {
        let mut d = with_body(&refs(after));
        go(&mut d, cut("1:0 2:0", ""), true).unwrap();
        assert_eq!(seen(&mut d), want);
        go(&mut d, json!({"op": "accept_all"}), true).unwrap();
        let now = lines(&mut d);
        assert!(now.starts_with(accepted), "{now}");
    }
}

#[test]
fn plusieurs_lignes_au_curseur_prennent_la_mise_en_forme_de_gauche() {
    let bold = "<w:r><w:rPr><w:b/></w:rPr><w:t>gras</w:t></w:r>";
    let body = [p("", &(bold.to_string() + &t(" maigre"))), para("Fin.")];
    for tracked in [false, true] {
        for (sel, want) in [("0:4 0:4", "[gras][X] / [Y] maigre / Fin."), ("0:0 0:0", "[X] / [Y][gras] maigre / Fin."), ("0:7 0:7", "[gras] maX / Yigre / Fin."), ("0:4 0:6", "[gras]X / Yaigre / Fin.")] {
            let mut d = with_body(&body);
            let done = go(&mut d, cut(sel, "X\nY"), tracked).unwrap();
            assert_eq!(caret(&done), "1:1", "{sel}");
            let shown: Vec<String> = d.model().unwrap().paragraphs.iter().map(|p| p.segments.iter().filter(|s| s.rev != Some("del")).map(|s| if s.b == Some(true) { format!("[{}]", s.text) } else { s.text.clone() }).collect()).collect();
            assert_eq!(shown.join(" / ").replace("][", ""), want.replace("][", ""), "{sel}, suivi : {tracked}");
        }
    }
}

#[test]
fn ce_qui_est_refuse_l_est_avec_sa_raison() {
    let mut d = open("christophe");
    let op = |a: &str, s: usize, b: &str, e: usize| json!({"op": "delete_range", "paragraph": a, "start": s, "to": b, "end": e});
    let before = d.document_xml().to_string();
    for (o, why) in [
        (op("p2", 3, "p0", 1), "à l'envers"),
        (op("p2", 0, "n1.p0", 1), "d'une partie du document à une autre"),
        (op("p0", 0, "p2", 9999), "au-delà de la fin"),
        (op("p0", 9999, "p2", 0), "au-delà de la fin"),
        (op("p0", 0, "p9999", 0), "introuvable"),
    ] {
        let e = go(&mut d, o, true).unwrap_err();
        assert!(e.contains(why), "{e}");
    }
    assert_eq!(d.document_xml(), before);

    // Écrire entre deux morceaux du même champ enverrait le texte après lui.
    let two = p("", &(t("Voir ") + BEGIN + &t("(Ren ") + &t("2021)") + END + &t(".")));
    let mut d = with_body(&[two, para("Fin.")]);
    for o in [json!({"op": "insert", "paragraph": "p0", "at": 10, "with": "x"}), json!({"op": "split", "paragraph": "p0", "at": 10})] {
        let e = go(&mut d, o, true).unwrap_err();
        assert!(e.contains("champ") || e.contains("citation"), "{e}");
    }
}

#[test]
fn entree_dans_l_ajout_d_un_autre() {
    // Marie a ajouté « abcdef » puis barré « cd » : Entrée après « ab ».
    let gone = "<w:r><w:delText>cd</w:delText></w:r>";
    let doc = [p("", &rev("ins", 90, "Marie Roy", &(t("ab") + &rev("del", 91, "Marie Roy", gone) + &t("ef")))), para("Fin.")];
    let mut d = with_body(&doc);
    go(&mut d, json!({"op": "split", "paragraph": "p0", "at": 2}), true).unwrap();
    assert_eq!(lines(&mut d), "+ab+¶+ / -cd-+ef+ / Fin.");
    go(&mut d, json!({"op": "accept_all"}), true).unwrap();
    assert_eq!(lines(&mut d), "ab / ef / Fin.");
}

#[test]
fn un_titre_garde_son_style_quand_on_annule_entree() {
    let mut d = with_body(&[title("Un titre"), para("Suite.")]);
    go(&mut d, json!({"op": "split", "paragraph": "p0", "at": 8}), true).unwrap();
    assert_eq!(lines(&mut d), "Titre1| Un titre¶+ /  / Suite.");
    go(&mut d, json!({"op": "reject_all"}), true).unwrap();
    assert_eq!(lines(&mut d), "Titre1| Un titre / Suite.");
}
