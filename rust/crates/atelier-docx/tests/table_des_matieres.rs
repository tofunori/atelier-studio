//! Table des matières et listes des figures : ce qu'elles retiennent, comment elles
//! suivent les titres, et ce qu'elles laissent intact.

mod common;

use atelier_docx::check::problems;
use atelier_docx::history;
use atelier_docx::model::Para;
use atelier_docx::session::{Session, apply_delta};
use atelier_docx::toc::Of;
use atelier_docx::{Docx, revision_of};
use common::legende::{NS, caption, chapter, field, figure, outline, para, run, shown, title, typed};
use common::pose::{changes, play, refused, styled, text, texts};
use common::*;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Once;

fn part(t: &str) -> String {
    styled(t, r#"<w:pStyle w:val="Titre2"/>"#)
}

/// Une introduction, deux chapitres, une partie.
fn paper() -> Docx {
    with_body(&[title("Introduction"), text("Du texte."), title("Méthode"), part("Le terrain"), text("Encore."), title("Résultats")])
}

fn insert(d: &mut Docx, paragraph: &str, at: usize) -> Value {
    play(d, json!({"op": "insert_toc", "paragraph": paragraph, "at": at}), true, "Thierry")
}

/// Ce que montre la table : « titre|page », sans son nom.
fn lines(d: &mut Docx) -> Vec<String> {
    let m = d.model().unwrap();
    m.paragraphs.iter().filter(|p| p.toc.is_some()).skip(1).map(|p| p.text.replace('\t', "|")).collect()
}

/// Le signet où mène une ligne.
fn goal(line: &Para) -> String {
    line.segments[0].link.as_deref().unwrap().trim_start_matches('#').to_string()
}

fn sound(d: &Docx) {
    let kept = problems(&mut open("christophe")).unwrap();
    let new: Vec<_> = problems(&mut d.clone()).unwrap().into_iter().filter(|(p, n)| kept.get(p).is_none_or(|k| k < n)).collect();
    assert!(new.is_empty(), "{new:?}");
}

#[test]
fn une_table_dit_les_titres_leur_niveau_et_mene_a_chacun() {
    let mut d = paper();
    let told = insert(&mut d, "p0", 0);
    assert_eq!(texts(&mut d)[..6], ["Table des matières", "Introduction\t1", "Méthode\t1", "Le terrain\t1", "Résultats\t1", "Introduction"]);
    assert_eq!(told["paragraph"], "p5", "le curseur va juste après");
    assert_eq!(told["tracked"], false);
    let m = d.model().unwrap();
    assert_eq!((m.tocs.len(), m.tocs[0].of, m.tocs[0].levels, m.tocs[0].ours, m.tocs[0].word), (1, Of::Contents, Some(3), true, false));
    assert_eq!(m.paragraphs.iter().map(|p| p.toc).collect::<Vec<_>>()[..6], [Some(0), Some(0), Some(0), Some(0), Some(0), None]);
    let named = |k: usize| m.paragraphs[k].style.clone().unwrap();
    assert_eq!([named(0), named(1), named(3)], ["TOCHeading", "TOC1", "TOC2"]);
    // Chaque ligne mène à son titre, et sa page aussi.
    for (line, home) in [(1, 5), (2, 7), (3, 8), (4, 10)] {
        let to: Vec<&str> = m.paragraphs[line].segments.iter().filter_map(|s| s.link.as_deref()?.strip_prefix('#')).collect();
        assert!(!to.is_empty() && to.iter().all(|t| m.paragraphs[home].anchors.iter().any(|a| a == t)), "ligne {line} : {to:?} / {:?}", m.paragraphs[home].anchors);
    }
    // Le champ de Word, et son titre hors de la numérotation et de la table.
    let xml = d.document_xml().to_string();
    assert!(xml.contains(r#"TOC \o "1-3" \h \z \u"#) && xml.contains(r#"w:val="Table of Contents""#));
    assert!(changes(&mut d).is_empty(), "jamais en suivi");
    sound(&d);
}

#[test]
fn elle_se_pose_au_debut_au_milieu_et_a_la_fin() {
    // Au milieu d'un paragraphe : entre ses deux moitiés.
    let mut d = paper();
    insert(&mut d, "p1", 3);
    let t = texts(&mut d);
    assert_eq!((t[1].as_str(), t[2].as_str(), t[7].as_str()), ("Du ", "Table des matières", "texte."));
    sound(&d);
    // À la fin d'un paragraphe : après lui.
    let mut d = paper();
    let told = insert(&mut d, "p1", 9);
    let t = texts(&mut d);
    assert_eq!((t[1].as_str(), t[2].as_str()), ("Du texte.", "Table des matières"));
    assert_eq!((told["paragraph"].as_str(), t[7].as_str()), (Some("p7"), "Méthode"));
    sound(&d);
    // À la toute fin : un paragraphe vide reste pour écrire la suite.
    let mut d = paper();
    let told = insert(&mut d, "p5", 9);
    let t = texts(&mut d);
    assert_eq!((t.len(), t.last().unwrap().as_str(), told["paragraph"].as_str()), (12, "", Some("p11")));
    sound(&d);
    // Dans un paragraphe vide : devant lui, qui reste.
    let mut d = with_body(&[text(""), title("Un")]);
    insert(&mut d, "p0", 0);
    assert_eq!(texts(&mut d), ["Table des matières", "Un\t1", "", "Un"]);
    sound(&d);
}

#[test]
fn elle_suit_les_titres_sans_suivi() {
    let mut d = paper();
    insert(&mut d, "p0", 0);
    // Un titre récrit.
    play(&mut d, json!({"op": "insert", "paragraph": "p7", "at": 7, "with": " de mesure"}), true, "Thierry");
    assert_eq!(lines(&mut d), ["Introduction|1", "Méthode de mesure|1", "Le terrain|1", "Résultats|1"]);
    assert_eq!(changes(&mut d).len(), 1, "seul le titre est suivi");
    // Du texte ordinaire devient un titre : une ligne de plus, et tout ce qui suit avance.
    let told = play(&mut d, json!({"op": "format_paragraph", "paragraph": "p6", "props": {"style": "Titre2"}}), false, "Thierry");
    assert_eq!(lines(&mut d), ["Introduction|1", "Du texte.|1", "Méthode de mesure|1", "Le terrain|1", "Résultats|1"]);
    assert_eq!(told["moved"], json!([{"from": 5, "by": 1}]));
    // Du texte ordinaire coupé en deux n'y change rien ; un titre, si.
    let told = play(&mut d, json!({"op": "split", "paragraph": "p10", "at": 3}), false, "Thierry");
    assert_eq!((lines(&mut d).len(), told.get("moved")), (5, None));
    let told = play(&mut d, json!({"op": "split", "paragraph": "p12", "at": 3}), false, "Thierry");
    assert_eq!(lines(&mut d)[4..], ["Rés|1", "ultats|1"]);
    assert_eq!(told["moved"], json!([{"from": 6, "by": 1}]), "le panneau sait où le curseur est passé");
    sound(&d);
}

#[test]
fn un_titre_retire_quitte_la_table() {
    let mut d = paper();
    insert(&mut d, "p0", 0);
    play(&mut d, json!({"op": "delete_range", "paragraph": "p8", "start": 0, "to": "p9", "end": 0}), false, "Thierry");
    assert_eq!(lines(&mut d), ["Introduction|1", "Méthode|1", "Résultats|1"]);
    // Barré, il n'y est plus non plus ; refusé, il revient.
    let last = texts(&mut d).len() - 1;
    play(&mut d, json!({"op": "delete_range", "paragraph": format!("p{last}"), "start": 0, "to": format!("p{last}"), "end": 9}), true, "Thierry");
    assert_eq!(lines(&mut d), ["Introduction|1", "Méthode|1"]);
    let id = changes(&mut d)[0].id;
    play(&mut d, json!({"op": "reject", "id": id}), false, "Thierry");
    assert_eq!(lines(&mut d), ["Introduction|1", "Méthode|1", "Résultats|1"]);
    sound(&d);
}

#[test]
fn les_numeros_ont_leur_colonne() {
    let body = [chapter("Introduction", 0), chapter("Le lieu", 1), text("Du texte."), chapter("Méthode", 0)];
    let mut d = with_body_and(&body, &[("word/numbering.xml", &outline())]);
    insert(&mut d, "p0", 0);
    assert_eq!(lines(&mut d), ["1.|Introduction|1", "1.1.|Le lieu|1", "2.|Méthode|1"]);
    let m = d.model().unwrap();
    // Le titre part après son numéro, sa suite s'aligne dessous.
    let set = |k: usize| (m.paragraphs[k].look.left, m.paragraphs[k].look.first);
    assert_eq!([set(1), set(2)], [(Some(16.0), Some(-16.0)), (Some(36.0), Some(-22.0))], "les colonnes de la maquette");
    sound(&d);
    // Un numéro qui n'a plus la place dans sa colonne : elle s'élargit.
    let mut body = vec![];
    for k in 0..12 {
        body.push(chapter(&format!("Chapitre {k}"), 0));
        body.push(chapter("Partie", 1));
    }
    let mut d = with_body_and(&body, &[("word/numbering.xml", &outline())]);
    insert(&mut d, "p0", 0);
    let m = d.model().unwrap();
    let wide = m.paragraphs[2].look.clone();
    assert!(wide.left.is_some_and(|l| l > 36.0) && wide.first.is_some_and(|f| f < -22.0), "{wide:?}");
    sound(&d);
}

#[test]
fn ses_niveaux_se_reglent() {
    let mut d = paper();
    insert(&mut d, "p0", 0);
    let told = play(&mut d, json!({"op": "update_toc", "paragraph": "p2", "levels": 1}), true, "Thierry");
    assert_eq!(lines(&mut d), ["Introduction|1", "Méthode|1", "Résultats|1"]);
    assert_eq!((told["paragraph"].as_str(), &told["moved"]), (Some("p0"), &json!({"from": 5, "by": -1})));
    assert_eq!(d.model().unwrap().tocs[0].levels, Some(1));
    assert!(d.document_xml().contains(r#"TOC \o "1-1" \h \z \u"#), "{}", d.document_xml());
    play(&mut d, json!({"op": "update_toc", "paragraph": "p0", "levels": 2}), true, "Thierry");
    assert_eq!(lines(&mut d), ["Introduction|1", "Méthode|1", "Le terrain|1", "Résultats|1"]);
    sound(&d);
}

#[test]
fn elle_part_avec_son_titre() {
    let mut d = paper();
    let before = texts(&mut d);
    insert(&mut d, "p1", 9);
    let told = play(&mut d, json!({"op": "delete_toc", "paragraph": "p4"}), true, "Thierry");
    assert_eq!(texts(&mut d), before);
    assert_eq!((told["paragraph"].as_str(), told["removed"].as_u64()), (Some("p2"), Some(5)));
    assert!(d.model().unwrap().tocs.is_empty());
    sound(&d);
    assert!(refused(&d, json!({"op": "delete_toc", "paragraph": "p1"}), false, "Thierry").contains("pas dans une table"));
}

#[test]
fn une_seconde_insertion_met_a_jour_la_premiere() {
    let mut d = paper();
    insert(&mut d, "p0", 0);
    let told = insert(&mut d, "p9", 2);
    assert_eq!((told["existing"].as_bool(), told["paragraph"].as_str()), (Some(true), Some("p0")));
    assert_eq!(d.model().unwrap().tocs.len(), 1);
    // La liste des figures est une autre table : elle vient après, jamais dedans.
    play(&mut d, json!({"op": "insert_toc", "paragraph": "p2", "at": 0, "of": "figure"}), true, "Thierry");
    let m = d.model().unwrap();
    assert_eq!(m.tocs.iter().map(|t| t.of).collect::<Vec<_>>(), [Of::Contents, Of::Figure]);
    assert_eq!(m.paragraphs[5].text, "Figures");
    assert_eq!(m.paragraphs[6].text, "Aucune entrée de table d'illustration n'a été trouvée.");
    sound(&d);
}

#[test]
fn les_listes_des_figures_et_des_tableaux() {
    let table = |n: &str, said: &str| format!(r#"<w:p><w:pPr><w:pStyle w:val="Lgende"/></w:pPr>{}{}{}</w:p>"#, run("Tableau "), field(r"SEQ Tableau \* ARABIC", n), run(&format!(". {said}")));
    let body = [text("Début."), figure(), caption(1, "1", "Le glacier."), table("1", "Les mesures."), text("Au milieu."), figure(), caption(2, "2", "La neige.")];
    let mut d = with_body(&body);
    play(&mut d, json!({"op": "insert_toc", "paragraph": "p0", "at": 0, "of": "figure"}), true, "Thierry");
    assert_eq!(texts(&mut d)[..4], ["Figures", "Figure 1. Le glacier.\t1", "Figure 2. La neige.\t1", "Début."]);
    play(&mut d, json!({"op": "insert_toc", "paragraph": "p3", "at": 0, "of": "table"}), true, "Thierry");
    assert_eq!(texts(&mut d)[3..6], ["Tableaux", "Tableau 1. Les mesures.\t1", "Début."]);
    let xml = d.document_xml().to_string();
    assert!(xml.contains(r#"TOC \h \z \c "Figure""#) && xml.contains(r#"TOC \h \z \c "Tableau""#));
    sound(&d);
    // Une figure de plus entre les deux : les numéros et la liste suivent ensemble.
    let k = texts(&mut d).iter().position(|t| t == "Au milieu.").unwrap();
    let image = json!({"op": "insert_image", "paragraph": format!("p{k}"), "at": 10, "data": common::pose::data(96, 96), "name": "a.png"});
    let told = play(&mut d, image, false, "Thierry");
    let home = told["paragraph"].as_str().unwrap().to_string();
    let cap = play(&mut d, json!({"op": "insert_caption", "paragraph": home, "label": "Figure", "text": "La glace."}), false, "Thierry");
    let all = lines(&mut d);
    assert_eq!(all[..3], ["Figure 1. Le glacier.|1", "Figure 2\u{a0}: La glace.|1", "Figure 3. La neige.|1"], "{all:?}");
    let at: usize = cap["paragraph"].as_str().unwrap()[1..].parse().unwrap();
    assert_eq!(texts(&mut d)[at], "Figure 2\u{a0}: La glace.", "le résultat vise la légende, la liste grandie comprise : {cap}");
    sound(&d);
}

#[test]
fn des_legendes_tapees_entrent_dans_la_liste() {
    let body = [text("Début."), figure(), typed("Figure 1. Le glacier."), figure(), typed("Figure 2. La neige.")];
    let mut d = with_body(&body);
    play(&mut d, json!({"op": "insert_toc", "paragraph": "p0", "at": 0, "of": "figure"}), true, "Thierry");
    assert_eq!(lines(&mut d), ["Figure 1. Le glacier.|1", "Figure 2. La neige.|1"]);
    sound(&d);
}

#[test]
fn l_italique_et_l_indice_d_un_titre_restent() {
    let runs = format!("{}<w:r><w:rPr><w:vertAlign w:val=\"subscript\"/></w:rPr><w:t>2</w:t></w:r>{}<w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>in situ</w:t></w:r>", run("Le CO"), run(" mesuré "));
    let mut d = with_body(&[format!(r#"<w:p><w:pPr><w:pStyle w:val="Titre1"/></w:pPr>{runs}</w:p>"#)]);
    insert(&mut d, "p0", 0);
    let m = d.model().unwrap();
    let seg = |t: &str| m.paragraphs[1].segments.iter().find(|s| s.text == t).unwrap_or_else(|| panic!("{t} : {:?}", m.paragraphs[1].segments));
    assert_eq!(m.paragraphs[1].text, "Le CO2 mesuré in situ\t1");
    assert!(serde_json::to_string(seg("2")).unwrap().contains("sub"));
    let slanted = serde_json::to_value(seg("in situ")).unwrap();
    assert!(slanted.to_string().contains("\"i\":true") && !slanted.to_string().contains("\"b\":true"), "{slanted}");
    sound(&d);
}

#[test]
fn les_pages_se_posent_sans_rien_refaire_d_autre() {
    let mut d = paper();
    insert(&mut d, "p0", 0);
    let m = d.model().unwrap();
    let mark = |k: usize| goal(&m.paragraphs[k]);
    let pages = json!({mark(1): "1", mark(2): "4", mark(3): "iv", mark(4): "12", "_Toc0": "9"});
    let told = play(&mut d, json!({"op": "toc_pages", "pages": pages}), true, "Thierry");
    assert_eq!(told["changed"], 3);
    assert_eq!(lines(&mut d), ["Introduction|1", "Méthode|4", "Le terrain|iv", "Résultats|12"]);
    // Un titre récrit garde sa page, un titre neuf prend celle du titre d'avant.
    play(&mut d, json!({"op": "insert", "paragraph": "p10", "at": 9, "with": " chiffrés"}), false, "Thierry");
    play(&mut d, json!({"op": "split", "paragraph": "p7", "at": 2}), false, "Thierry");
    assert_eq!(lines(&mut d), ["Introduction|1", "Mé|4", "thode|4", "Le terrain|iv", "Résultats chiffrés|12"]);
    sound(&d);
}

/// Une table comme Word l'écrit : le champ s'ouvre dans la première ligne et se ferme
/// dans un paragraphe à part, chaque ligne a ses taquets.
fn received(code: &str) -> Docx {
    let mark = |kind: &str| format!(r#"<w:r><w:fldChar w:fldCharType="{kind}"/></w:r>"#);
    let row = |lead: &str, m: u32, number: &str, t: &str, page: &str| format!(
        r#"<w:p><w:pPr><w:pStyle w:val="TM1"/><w:tabs><w:tab w:val="left" w:pos="440"/><w:tab w:val="right" w:leader="dot" w:pos="9350"/></w:tabs><w:rPr><w:noProof/></w:rPr></w:pPr>{lead}<w:hyperlink w:anchor="_Toc{m}" w:history="1"><w:r><w:rPr><w:rStyle w:val="Lienhypertexte"/><w:noProof/></w:rPr><w:t>{number}</w:t></w:r><w:r><w:rPr><w:noProof/></w:rPr><w:tab/></w:r><w:r><w:rPr><w:rStyle w:val="Lienhypertexte"/><w:noProof/></w:rPr><w:t>{t}</w:t></w:r><w:r><w:rPr><w:noProof/><w:webHidden/></w:rPr><w:tab/></w:r>{}</w:hyperlink></w:p>"#,
        field(&format!(r"PAGEREF _Toc{m} \h"), page).replace("<w:r>", "<w:r><w:rPr><w:noProof/><w:webHidden/></w:rPr>")
    );
    let start = format!(r#"{}<w:r><w:instrText xml:space="preserve"> {code} </w:instrText></w:r>{}"#, mark("begin"), mark("separate"));
    let head = |m: u32, t: &str| chapter(t, 0).replacen("</w:pPr>", &format!(r#"</w:pPr><w:bookmarkStart w:id="{m}" w:name="_Toc{m}"/>"#), 1).replacen("</w:p>", &format!(r#"<w:bookmarkEnd w:id="{m}"/></w:p>"#), 1);
    let body = [
        row(&start, 901, "1.", "Introduction", "3"),
        row("", 902, "2.", "Méthode", "7"),
        para(&mark("end")),
        head(901, "Introduction"),
        text("Du texte."),
        head(902, "Méthodes"),
        chapter("Résultats", 0),
    ];
    let (_, styles) = entries(&build("christophe")).into_iter().find(|(n, _)| n == "word/styles.xml").unwrap();
    let styles = String::from_utf8(styles).unwrap().replace("</w:styles>", r#"<w:style w:type="paragraph" w:styleId="TM1"><w:name w:val="toc 1"/><w:basedOn w:val="Normal"/></w:style></w:styles>"#);
    with_body_and(&body, &[("word/numbering.xml", &outline()), ("word/styles.xml", &styles)])
}

#[test]
fn une_table_recue_de_word_ne_change_que_si_on_le_demande() {
    let mut d = received(r#"TOC \o "1-3" \h \z \u"#);
    let m = d.model().unwrap();
    assert_eq!((m.tocs.len(), m.tocs[0].ours, m.tocs[0].levels), (1, false, Some(3)));
    assert_eq!(m.paragraphs.iter().filter(|p| p.toc.is_some()).count(), 3, "la fin du champ en est");
    let before = texts(&mut d);
    play(&mut d, json!({"op": "insert", "paragraph": "p3", "at": 0, "with": "Une "}), false, "Thierry");
    assert_eq!(texts(&mut d)[..3], before[..3], "elle attend");
    play(&mut d, json!({"op": "update_toc", "paragraph": "p1"}), false, "Thierry");
    assert_eq!(texts(&mut d)[..4], ["1.\tUne Introduction\t3", "2.\tMéthodes\t7", "3.\tRésultats\t7", ""]);
    // L'allure de ses lignes reste celle de Word.
    let xml = d.document_xml().to_string();
    assert_eq!(xml.matches(r#"<w:tab w:val="left" w:pos="440"/>"#).count(), 3);
    assert_eq!(xml.matches("<w:webHidden/>").count(), 3 * 6, "{xml}");
    sound(&d);
}

#[test]
fn des_reglages_que_seul_word_suit() {
    let mut d = received(r#"TOC \o "1-3" \h \z \b Annexe"#);
    assert!(d.model().unwrap().tocs[0].word);
    assert!(refused(&d, json!({"op": "update_toc", "paragraph": "p1"}), false, "Thierry").contains("seul Word"));
}

#[test]
fn un_commentaire_dans_la_table_et_un_signet_survivent() {
    let mut d = paper();
    insert(&mut d, "p0", 0);
    play(&mut d, json!({"op": "comment_range", "paragraph": "p3", "start": 0, "end": 5, "text": "À revoir."}), false, "Thierry");
    let n = d.model().unwrap().comments.len();
    play(&mut d, json!({"op": "delete_range", "paragraph": "p8", "start": 0, "to": "p9", "end": 0}), false, "Thierry");
    assert_eq!(d.model().unwrap().comments.len(), n);
    sound(&d);
}

#[test]
fn ailleurs_elle_se_refuse() {
    let d = with_body(&[common::pose::table(&["a", "b"], 2000), text("Fin.")]);
    assert!(refused(&d, json!({"op": "insert_toc", "paragraph": "p0", "at": 0}), false, "Thierry").contains("cellule"));
    let d = open("christophe");
    assert!(refused(&d, json!({"op": "insert_toc", "paragraph": "n1.0", "at": 0}), false, "Thierry").contains("note"));
}

#[test]
fn sans_titre_elle_le_dit() {
    let mut d = with_body(&[text("Rien.")]);
    insert(&mut d, "p0", 0);
    assert_eq!(texts(&mut d), ["Table des matières", "Aucune entrée de table des matières n'a été trouvée.", "Rien."]);
    play(&mut d, json!({"op": "format_paragraph", "paragraph": "p2", "props": {"style": "Titre1"}}), false, "Thierry");
    assert_eq!(texts(&mut d)[..2], ["Table des matières", "Rien.\t1"]);
    sound(&d);
}

#[test]
fn une_page_en_deux_colonnes_ou_etroite_regle_la_page_au_bord() {
    let mut d = paper();
    insert(&mut d, "p0", 0);
    let right = |d: &mut Docx| {
        let look = d.model().unwrap().paragraphs[1].look.clone();
        look.tabs.iter().find(|t| t.align == Some("right")).map(|t| (t.pos, t.leader))
    };
    let (at, leader) = right(&mut d).unwrap();
    assert_eq!(leader, Some("dot"));
    let page = d.model().unwrap().page.unwrap();
    assert!((at - (page.width - page.left - page.right)).abs() < 0.1, "{at} : {page:?}");
}

// ---------------------------------------------------------------------------
// En séance
// ---------------------------------------------------------------------------

fn seance(d: &Docx) -> (tempfile::TempDir, PathBuf, Session) {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| history::set_root(std::env::temp_dir().join(format!("atelier-docx-toc-tests-{}", std::process::id()))));
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("article.docx");
    std::fs::write(&path, d.to_bytes().unwrap()).unwrap();
    let path = path.canonicalize().unwrap();
    let s = Session::open(&path).unwrap();
    (dir, path, s)
}

fn full(s: &Session) -> Value {
    let mut v = serde_json::to_value(s.model()).unwrap();
    v["styles"] = s.styles().clone();
    v
}

#[test]
fn un_seul_annuler_rend_le_titre_la_table_et_ses_pages() {
    let mut d = paper();
    insert(&mut d, "p0", 0);
    let (_dir, path, mut s) = seance(&d);
    let start = full(&s);
    let mut seen = start.clone();
    let mark = goal(&s.model().paragraphs[2]);
    // Des pages sans geste avant elles : trop tard, rien n'est écrit.
    let rev = s.revision().to_string();
    let late = s.apply(Some(&rev), &json!({"op": "toc_pages", "pages": {mark.clone(): "5"}}), false, &sig("Thierry")).unwrap();
    assert_eq!((late.result["late"].as_bool(), late.revision.as_str(), s.pending()), (Some(true), rev.as_str(), 0));

    let a = s.apply(Some(&rev), &json!({"op": "insert", "paragraph": "p7", "at": 0, "with": "La "}), true, &sig("Thierry")).unwrap();
    seen = apply_delta(&seen, &a.delta).unwrap();
    assert_eq!(seen, full(&s), "le delta dit la ligne et le titre");
    let b = s.apply(Some(&a.revision), &json!({"op": "toc_pages", "pages": {mark: "5"}}), false, &sig("Thierry")).unwrap();
    seen = apply_delta(&seen, &b.delta).unwrap();
    assert_eq!(seen, full(&s));
    assert_eq!(s.model().paragraphs[2].text, "La Méthode\t5");
    assert_eq!(s.pending(), 1, "les pages ne sont pas un geste de plus");
    s.flush().unwrap();
    assert_eq!(history::load(&path).undo.len(), 1);
    assert_eq!(s.steps().0.as_deref(), Some("retouche"), "sous le nom du geste");
    let rev = s.revision().to_string();
    let (_, back) = s.undo(&rev, false).unwrap();
    seen = apply_delta(&seen, &back).unwrap();
    assert_eq!(seen["paragraphs"], start["paragraphs"]);
    assert_eq!(revision_of(&std::fs::read(&path).unwrap()), s.revision());
}

/// Sur un long document, la page finit de se couper après l'écriture du fichier.
#[test]
fn les_pages_d_une_table_demandee_s_ecrivent_meme_tard() {
    let (_dir, path, mut s) = seance(&paper());
    let rev = s.revision().to_string();
    let a = s.apply(Some(&rev), &json!({"op": "insert_toc", "paragraph": "p0", "at": 0}), true, &sig("Thierry")).unwrap();
    s.flush().unwrap();
    let mark = goal(&s.model().paragraphs[2]);
    let b = s.apply(Some(&s.revision().to_string()), &json!({"op": "toc_pages", "paragraph": "p1", "pages": {mark: "5"}}), true, &sig("Thierry")).unwrap();
    assert_eq!((b.result["changed"].as_u64(), s.pending()), (Some(1), 1), "{:?}", a.result);
    assert_eq!(s.model().paragraphs[2].text, "Méthode\t5");
    s.flush().unwrap();
    assert_eq!(history::load(&path).undo.len(), 2);
}

#[test]
fn les_deltas_disent_chaque_geste_de_table() {
    let (_dir, _path, mut s) = seance(&paper());
    let mut seen = full(&s);
    let ops = [
        json!({"op": "insert_toc", "paragraph": "p1", "at": 9}),
        json!({"op": "split", "paragraph": "p0", "at": 5}),
        json!({"op": "insert_toc", "paragraph": "p0", "at": 0, "of": "figure"}),
        json!({"op": "update_toc", "paragraph": "p6", "levels": 1}),
        json!({"op": "delete_toc", "paragraph": "p0"}),
    ];
    for op in ops {
        let rev = s.revision().to_string();
        let a = s.apply(Some(&rev), &op, true, &sig("Thierry")).unwrap();
        seen = apply_delta(&seen, &a.delta).unwrap_or_else(|| panic!("{op}"));
        assert_eq!(seen, full(&s), "{op}");
    }
    s.flush().unwrap();
    assert!(s.take_error().is_none());
}

#[test]
fn le_champ_seq_de_la_liste_reste_celui_du_document() {
    // Une étiquette étrangère : la liste suit la suite du document, pas la nôtre.
    let body = [text("Début."), format!(r#"<w:p><w:pPr><w:pStyle w:val="Lgende"/></w:pPr>{}{}{}</w:p>"#, run("Figure "), field(r"SEQ figure \* ARABIC", "1"), run(". Une."))];
    let mut d = with_body(&body);
    play(&mut d, json!({"op": "insert_toc", "paragraph": "p0", "at": 0, "of": "figure"}), true, "Thierry");
    assert_eq!(lines(&mut d), ["Figure 1. Une.|1"]);
    let fields = shown(&mut d).1;
    assert!(fields.iter().any(|(c, _)| c.starts_with("TOC")), "{fields:?} {NS}");
}
