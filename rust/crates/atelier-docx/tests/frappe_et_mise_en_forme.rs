mod common;

use atelier_docx::format::{ParaProps, RunProps, format_paragraph, format_range, format_text, styles};
use atelier_docx::review::{Decision, decide, decide_all};
use atelier_docx::model::Segment;
use atelier_docx::paste::{RunIn, insert_runs};
use atelier_docx::{Docx, edit, structure};
use common::*;

#[test]
fn la_frappe_prolonge_son_propre_ajout_sans_nouveau_suivi() {
    let mut d = open("christophe");
    let me = sig("Thierry");
    edit::insert(&mut d, "p4", 0, "E", true, &me).unwrap();
    edit::insert(&mut d, "p4", 1, "n", true, &me).unwrap();
    edit::insert(&mut d, "p4", 2, "fin, ", true, &me).unwrap();
    // Corriger une faute dans son propre ajout : pas de suppression en suivi.
    edit::replace(&mut d, "p4", "Enfin", None, "Enfiin", true, &me).unwrap();
    edit::replace(&mut d, "p4", "fiin", None, "fin", true, &me).unwrap();
    let m = d.model().unwrap();
    assert_eq!(m.paragraphs[4].text, "Enfin, l'écart atteignant 0,04 en fin d'été.");
    let mine: Vec<_> = m.changes.iter().filter(|c| c.author == "Thierry").collect();
    assert_eq!(mine.len(), 1, "un seul ajout : {mine:?}");
    assert_eq!((mine[0].kind.as_str(), mine[0].text.as_str()), ("ins", "Enfin, "));
    // Dans l'ajout de Christophe, Thierry retouche en suivi signé de son nom,
    // comme Word : effacement imbriqué dans l'ajout, puis son propre ajout.
    edit::replace(&mut d, "p1", "On", None, "Puis on", true, &me).unwrap();
    let m = d.model().unwrap();
    assert!(m.paragraphs[1].text.contains("Puis on ne conserve"), "{}", m.paragraphs[1].text);
    assert!(m.changes.iter().any(|c| c.author == "Thierry" && c.kind == "del" && c.text == "On"));
    assert!(m.changes.iter().any(|c| c.author == "Christophe" && c.kind == "ins" && c.id == 102), "l'ajout de Christophe reste à lui");
}

#[test]
fn entree_puis_retour_arriere_en_suivi_et_sans_suivi() {
    let me = sig("Thierry");
    let mut d = open("christophe");
    let n = d.model().unwrap().paragraphs.len();
    structure::split(&mut d, "p2", 26, true, &me).unwrap();
    let m = d.model().unwrap();
    assert_eq!(m.paragraphs.len(), n + 1);
    assert_eq!(m.paragraphs[2].text, "Le seuil de 0,6 retenu ici");
    assert_eq!(m.paragraphs[3].text, " offre un compromis entre le nombre de pixels retenus et la pureté du signal glaciaire.");
    assert_eq!(m.changes.iter().find(|c| c.author == "Thierry").unwrap().kind, "paragraph-ins");
    assert_eq!(m.paragraphs[3].para_id.as_deref(), Some("1A2B3C03"), "la seconde moitié garde l'identité");
    assert_ne!(m.paragraphs[2].para_id.as_deref(), Some("1A2B3C03"));
    assert_eq!(m.comments[0].quote, "Le seuil de 0,6 retenu ici", "le commentaire suit son passage");
    // Retour arrière sur sa propre Entrée : défait, sans suivi.
    structure::join(&mut d, "p3", true, &me).unwrap();
    let m = d.model().unwrap();
    assert_eq!(m.paragraphs.len(), n);
    assert!(m.changes.iter().all(|c| c.author != "Thierry"));
    assert_eq!(m.paragraphs[2].text, "Le seuil de 0,6 retenu ici offre un compromis entre le nombre de pixels retenus et la pureté du signal glaciaire.");

    // Joindre en suivi deux paragraphes d'origine : marque supprimée, puis acceptée.
    structure::join(&mut d, "p5", true, &me).unwrap();
    let m = d.model().unwrap();
    let del = m.changes.iter().find(|c| c.author == "Thierry").unwrap();
    assert_eq!(del.kind, "paragraph-del");
    let id = del.id;
    decide(&mut d, id, Decision::Accept).unwrap();
    assert!(d.model().unwrap().paragraphs[4].text.ends_with("en fin d'été.L'albédo large bande suit α=0,356ρ1 (Liang, 2001) ; détails sur le site du NSIDC."));
    if let Some(txt) = libreoffice_text(&d.to_bytes().unwrap()) {
        assert!(txt.contains("Le seuil de 0,6 retenu ici offre"));
    }
}

#[test]
fn entree_en_fin_de_titre_donne_un_paragraphe_normal() {
    let me = sig("Thierry");
    let mut d = open("christophe");
    let len = para_text(&mut d, "p0").chars().count();
    structure::split(&mut d, "p0", len, false, &me).unwrap();
    let m = d.model().unwrap();
    assert_eq!((m.paragraphs[0].heading, m.paragraphs[1].heading), (Some(1), None));
    assert_eq!(m.paragraphs[1].text, "");
    edit::insert(&mut d, "p1", 0, "Nouveau texte.", false, &me).unwrap();
    assert_eq!(para_text(&mut d, "p1"), "Nouveau texte.");
    // Défaire l'Entrée rend le titre intact.
    let mut d = open("christophe");
    structure::split(&mut d, "p0", len, true, &me).unwrap();
    structure::join(&mut d, "p1", true, &me).unwrap();
    let m = d.model().unwrap();
    assert_eq!((m.paragraphs[0].heading, m.paragraphs[0].text.as_str()), (Some(1), "2.2 Fraction de glace et filtrage des pixels"));
}

#[test]
fn mise_en_forme_des_caracteres_en_suivi() {
    let me = sig("Thierry");
    let mut d = open("christophe");
    format_text(&mut d, "p2", "compromis", None, &RunProps { b: Some(true), i: Some(true), ..Default::default() }, true, &me).unwrap();
    let m = d.model().unwrap();
    let seg = m.paragraphs[2].segments.iter().find(|s| s.text == "compromis").unwrap();
    assert_eq!((seg.b, seg.i), (Some(true), Some(true)));
    assert!(m.changes.iter().any(|c| c.author == "Thierry" && c.kind == "format"));
    // Refuser rend le texte d'origine.
    let id = m.changes.iter().find(|c| c.author == "Thierry").unwrap().id;
    decide(&mut d, id, Decision::Reject).unwrap();
    let m = d.model().unwrap();
    assert!(m.paragraphs[2].segments.iter().all(|s| s.b.is_none() && s.i.is_none()));

    // Police, taille, exposant, sans suivi ; ordre du schéma respecté.
    let n = para_text(&mut d, "p4").chars().count();
    format_range(&mut d, "p4", 0, n, &RunProps { font: Some("Arial".into()), size: Some(11.0), sup: Some(true), u: Some(true), ..Default::default() }, false, &me).unwrap();
    assert!(
        d.document_xml().contains(r#"<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:b/><w:sz w:val="22"/><w:szCs w:val="22"/><w:u w:val="single"/><w:vertAlign w:val="superscript"/><w:rPrChange w:id="104""#),
        "ordre du schéma CT_RPr, ancienne mise en forme de Christophe gardée"
    );
    let m = d.model().unwrap();
    assert!(m.paragraphs[4].segments.iter().filter(|s| s.kind == "text").all(|s| s.sup && s.font.as_deref() == Some("Arial") && s.size == Some(11.0)));
    // La mise en forme de Christophe (rPrChange) est conservée sur « 0,04 ».
    assert!(d.document_xml().contains("w:id=\"104\""));
    // Une citation Zotero n'est pas reformatée : elle est comptée à part.
    let r = format_range(&mut d, "p1", 0, 100, &RunProps { b: Some(true), ..Default::default() }, false, &me).unwrap();
    assert_eq!(r.skipped, 1);
    // Surligner en suivi (barre de sélection), puis retirer le surlignage.
    format_text(&mut d, "p2", "compromis", None, &RunProps { highlight: Some("yellow".into()), ..Default::default() }, true, &me).unwrap();
    assert!(d.document_xml().contains(r#"<w:highlight w:val="yellow"/>"#));
    let m = d.model().unwrap();
    assert_eq!(m.paragraphs[2].segments.iter().find(|s| s.text == "compromis").unwrap().highlight.as_deref(), Some("yellow"));
    assert!(m.changes.iter().any(|c| c.author == "Thierry" && c.kind == "format"));
    format_text(&mut d, "p2", "compromis", None, &RunProps { highlight: Some("none".into()), ..Default::default() }, false, &me).unwrap();
    assert!(d.model().unwrap().paragraphs[2].segments.iter().all(|s| s.highlight.is_none()));
}

#[test]
fn style_et_alignement_de_paragraphe() {
    let me = sig("Thierry");
    let mut d = open("christophe");
    let names: Vec<String> = styles(&mut d).unwrap().into_iter().map(|s| s.id).collect();
    assert!(names.contains(&"Titre2".to_string()) && names.contains(&"Normal".to_string()));
    format_paragraph(&mut d, "p2", &ParaProps { style: Some("Titre2".into()), align: Some("center".into()), ..Default::default() }, true, &me).unwrap();
    let m = d.model().unwrap();
    assert_eq!((m.paragraphs[2].heading, m.paragraphs[2].align.as_deref()), (Some(2), Some("center")));
    assert!(d.document_xml().contains("<w:pPr><w:pStyle w:val=\"Titre2\"/><w:jc w:val=\"center\"/><w:pPrChange"));
    format_paragraph(&mut d, "p1", &ParaProps { align: Some("right".into()), ..Default::default() }, false, &me).unwrap();
    assert_eq!(d.model().unwrap().paragraphs[1].align.as_deref(), Some("right"));
    assert!(format_paragraph(&mut d, "p1", &ParaProps { style: Some("Inexistant".into()), ..Default::default() }, false, &me).is_err());
    let batch = decide_all(&mut d, Decision::Reject, Some("Thierry")).unwrap();
    assert_eq!(batch.done, 1);
    assert_eq!(d.model().unwrap().paragraphs[2].heading, None);
    if let Some(txt) = libreoffice_text(&d.to_bytes().unwrap()) {
        assert!(txt.contains("compromis"));
    }
}

// --------------------------------- mise en forme choisie avant de taper

const BOLD: RunProps = RunProps { b: Some(true), i: None, u: None, strike: None, sup: None, sub: None, font: None, size: None, highlight: None, color: None, plain: None, linked: None };
const NONE: RunProps = RunProps { b: None, i: None, u: None, strike: None, sup: None, sub: None, font: None, size: None, highlight: None, color: None, plain: None, linked: None };

fn typed(d: &mut Docx, p: &str, at: usize, text: &str, props: Option<&RunProps>, tracked: bool) {
    edit::type_over(d, p, at, at, text, props, tracked, &sig("Thierry")).unwrap();
}

/// Les textes gras d'un paragraphe, suppressions exclues.
fn bolds(d: &mut Docx, i: usize) -> Vec<String> {
    d.model().unwrap().paragraphs[i].segments.iter().filter(|s| s.b == Some(true) && s.rev != Some("del")).map(|s| s.text.clone()).collect()
}

fn mark(d: &mut Docx, i: usize) -> Option<Segment> {
    d.model().unwrap().paragraphs[i].mark.clone()
}

/// ⌘B sans sélection : seul ce qu'on tape ensuite est gras, avec ou sans
/// suivi, en fin de mot, au milieu et à la toute fin.
#[test]
fn la_mise_en_forme_choisie_avant_de_taper_ne_touche_que_l_ajout() {
    for tracked in [false, true] {
        let mut d = with_body(&["<w:p><w:r><w:t xml:space=\"preserve\">La glace fond ici.</w:t></w:r></w:p>".into()]);
        typed(&mut d, "p0", 8, " nue", Some(&BOLD), tracked);
        assert_eq!(para_text(&mut d, "p0"), "La glace nue fond ici.");
        assert_eq!(bolds(&mut d, 0), [" nue"], "suivi : {tracked}");
        // La suite de la frappe, sans rien choisir, prolonge ce gras…
        typed(&mut d, "p0", 12, " grise", None, tracked);
        assert_eq!(bolds(&mut d, 0).concat(), " nue grise");
        // …et ⌘B de nouveau l'arrête.
        typed(&mut d, "p0", 18, ", l'été,", Some(&RunProps { b: Some(false), ..NONE }), tracked);
        assert_eq!(bolds(&mut d, 0).concat(), " nue grise");
        let end = para_text(&mut d, "p0").chars().count();
        typed(&mut d, "p0", end, " Fin.", Some(&RunProps { i: Some(true), size: Some(14.0), ..NONE }), tracked);
        let m = reopen(&d).model().unwrap();
        assert_eq!(m.paragraphs[0].text, "La glace nue grise, l'été, fond ici. Fin.");
        let last = m.paragraphs[0].segments.last().unwrap();
        assert_eq!((last.text.as_str(), last.i, last.b, last.size), (" Fin.", Some(true), None, Some(14.0)));
        // Du texte neuf : aucune mise en forme suivie à décider en plus.
        let mine: Vec<_> = m.changes.iter().filter(|c| c.author == "Thierry").map(|c| c.kind.as_str()).collect();
        assert!(mine.iter().all(|k| *k == "ins"), "{mine:?}");
        assert_eq!(mine.is_empty(), !tracked);
        assert!(!d.document_xml().contains("w:rPrChange"));
    }
}

/// Une sélection remplacée par du texte gras : l'ancien effacé, le neuf gras.
#[test]
fn la_selection_remplacee_prend_la_mise_en_forme_choisie() {
    let mut d = with_body(&["<w:p><w:r><w:t>La glace fond.</w:t></w:r></w:p>".into()]);
    edit::type_over(&mut d, "p0", 3, 8, "neige", Some(&BOLD), true, &sig("Thierry")).unwrap();
    assert_eq!(para_text(&mut d, "p0"), "La neige fond.");
    assert_eq!(bolds(&mut d, 0), ["neige"]);
}

/// Taper à côté d'un mot mis en gras « en suivi » par un autre ne recopie pas
/// sa mise en forme suivie sur le texte neuf.
#[test]
fn la_frappe_ne_copie_pas_la_mise_en_forme_suivie_du_voisin() {
    let mut d = open("christophe");
    let before = d.document_xml().matches("<w:rPrChange").count();
    // Juste après « 0,04 » (gras suivi de Christophe).
    typed(&mut d, "p4", 23, "5", None, true);
    assert_eq!(para_text(&mut d, "p4"), "l'écart atteignant 0,045 en fin d'été.");
    assert_eq!(bolds(&mut d, 4).concat(), "0,045");
    assert_eq!(d.document_xml().matches("<w:rPrChange").count(), before);
}

/// Un paragraphe vide : la frappe prend la mise en forme de sa marque, et le
/// modèle la dit au panneau.
#[test]
fn un_paragraphe_vide_garde_la_police_de_sa_marque() {
    let empty = "<w:p><w:pPr><w:jc w:val=\"center\"/><w:rPr><w:rFonts w:ascii=\"Arial\" w:hAnsi=\"Arial\"/><w:b/><w:sz w:val=\"28\"/></w:rPr></w:pPr></w:p>";
    let mut d = with_body(&[empty.into(), "<w:p><w:r><w:t>Texte.</w:t></w:r></w:p>".into(), "<w:p/>".into()]);
    let m = mark(&mut d, 0).expect("la marque dit sa mise en forme");
    assert_eq!((m.b, m.size, m.font.as_deref()), (Some(true), Some(14.0), Some("Arial")));
    assert!(mark(&mut d, 1).is_none() && mark(&mut d, 2).is_none(), "rien à dire quand tout est ordinaire");
    typed(&mut d, "p0", 0, "Résumé", None, false);
    let m = d.model().unwrap();
    let s = &m.paragraphs[0].segments[0];
    assert_eq!((s.text.as_str(), s.b, s.size, s.font.as_deref()), ("Résumé", Some(true), Some(14.0), Some("Arial")));
    assert!(m.paragraphs[0].mark.is_none(), "la marque suit la fin du texte");
    // En suivi, la marque ajoutée d'un autre ne passe pas dans le texte.
    let inserted = "<w:p><w:pPr><w:rPr><w:ins w:id=\"900\" w:author=\"Marie Roy\" w:date=\"2026-10-14T09:05:00Z\"/><w:i/></w:rPr></w:pPr></w:p>";
    let mut d = with_body(&[inserted.into(), "<w:p><w:r><w:t>Texte.</w:t></w:r></w:p>".into()]);
    typed(&mut d, "p0", 0, "Note", None, true);
    let m = reopen(&d).model().unwrap();
    assert_eq!(m.paragraphs[0].segments[0].i, Some(true));
    assert_eq!(d.document_xml().matches("w:id=\"900\"").count(), 1);
}

/// Entrée à la fin d'un titre grossi à la main : la suite est un paragraphe
/// ordinaire, sans la taille ni le gras du titre.
#[test]
fn entree_apres_un_titre_ne_garde_pas_sa_mise_en_forme() {
    let title = "<w:p><w:pPr><w:pStyle w:val=\"Titre1\"/><w:rPr><w:sz w:val=\"40\"/></w:rPr></w:pPr><w:r><w:rPr><w:sz w:val=\"40\"/></w:rPr><w:t>Résultats</w:t></w:r></w:p>";
    for tracked in [false, true] {
        let mut d = with_body(&[title.into(), "<w:p><w:r><w:t>Texte.</w:t></w:r></w:p>".into()]);
        structure::split(&mut d, "p0", 9, tracked, &sig("Thierry")).unwrap();
        assert!(mark(&mut d, 1).is_none(), "suivi : {tracked}");
        typed(&mut d, "p1", 0, "Suite", None, tracked);
        let m = d.model().unwrap();
        assert_eq!((m.paragraphs[0].heading, m.paragraphs[1].heading), (Some(1), None));
        assert_eq!((m.paragraphs[1].segments[0].size, m.paragraphs[1].segments[0].b), (None, None));
    }
    // Dans un paragraphe ordinaire, la suite garde la mise en forme : on
    // continue d'écrire en gras.
    let bold = "<w:p><w:pPr><w:rPr><w:b/></w:rPr></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Gras</w:t></w:r></w:p>";
    let mut d = with_body(&[bold.into()]);
    structure::split(&mut d, "p0", 4, true, &sig("Thierry")).unwrap();
    typed(&mut d, "p1", 0, "suite", None, true);
    assert_eq!(bolds(&mut d, 1), ["suite"]);
}

// ------------------------------------------------- couleur, styles, bascule

/// Des styles comme ceux de Word : un titre gras et bleu, un sous-titre en
/// italique qui reprend l'encre ordinaire, « Élevé », « Accentuation » et le lien.
const STYLES_XML: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Titre1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:rPr><w:b/><w:color w:val="2F5496" w:themeColor="accent1"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Titre2"><w:name w:val="heading 2"/><w:basedOn w:val="Titre1"/><w:next w:val="Normal"/><w:rPr><w:b w:val="0"/><w:i/><w:u w:val="single"/><w:color w:val="auto"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="lev"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Accentuation"><w:name w:val="Emphasis"/><w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Lienhypertexte"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1" w:themeColor="hyperlink"/><w:u w:val="single"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Appelnotedebasdep"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>
</w:styles>"#;

fn styled(body: &[&str]) -> Docx {
    with_body_and(&body.iter().map(|p| p.to_string()).collect::<Vec<_>>(), &[("word/styles.xml", STYLES_XML)])
}

fn segs(d: &mut Docx, i: usize) -> Vec<Segment> {
    d.model().unwrap().paragraphs[i].segments.clone()
}

/// La couleur du texte : posée, changée (la couleur du thème s'en va avec
/// l'ancienne), remise à l'encre ordinaire, même dans un titre en couleur.
#[test]
fn la_couleur_du_texte_se_pose_et_se_retire() {
    let me = sig("Thierry");
    let red = |c: &str| RunProps { color: Some(c.into()), ..NONE };
    let theme = "<w:p><w:r><w:rPr><w:i/><w:color w:val=\"4472C4\" w:themeColor=\"accent1\" w:themeShade=\"BF\"/><w:sz w:val=\"24\"/></w:rPr><w:t>Neige</w:t></w:r></w:p>";
    let title = "<w:p><w:pPr><w:pStyle w:val=\"Titre1\"/></w:pPr><w:r><w:t>Glace nue</w:t></w:r></w:p>";
    let mut d = styled(&["<w:p><w:r><w:t>La glace fond.</w:t></w:r></w:p>", theme, title]);
    assert_eq!(segs(&mut d, 1)[0].color.as_deref(), Some("4472C4"));

    format_range(&mut d, "p0", 3, 8, &red("b3261e"), true, &me).unwrap();
    assert!(d.document_xml().contains(r#"<w:rPr><w:color w:val="B3261E"/><w:rPrChange"#));
    let s = segs(&mut d, 0);
    assert_eq!(s.iter().map(|s| (s.text.as_str(), s.color.as_deref())).collect::<Vec<_>>(), [("La ", None), ("glace", Some("B3261E")), (" fond.", None)]);
    decide_all(&mut d, Decision::Reject, None).unwrap();
    assert!(segs(&mut d, 0).iter().all(|s| s.color.is_none()), "refuser rend l'encre ordinaire");

    format_range(&mut d, "p1", 0, 5, &red("2F62A8"), false, &me).unwrap();
    assert!(d.document_xml().contains(r#"<w:i/><w:color w:val="2F62A8"/><w:sz w:val="24"/>"#), "ordre du schéma, thème oublié");
    format_range(&mut d, "p1", 0, 5, &red("auto"), false, &me).unwrap();
    assert!(segs(&mut d, 1)[0].color.is_none() && d.document_xml().contains(r#"<w:rPr><w:i/><w:sz w:val="24"/></w:rPr>"#));

    // Dans le titre bleu : l'encre ordinaire s'écrit, le bleu du style non.
    format_range(&mut d, "p2", 0, 5, &red(""), false, &me).unwrap();
    assert_eq!(segs(&mut d, 2)[0].color.as_deref(), Some("auto"));
    assert!(d.document_xml().contains(r#"<w:color w:val="auto"/>"#));
    format_range(&mut d, "p2", 0, 5, &red("2f5496"), false, &me).unwrap();
    assert!(segs(&mut d, 2)[0].color.is_none() && !d.document_xml().contains("<w:color"), "la couleur du style ne s'écrit pas en double");

    // Choisie avant de taper, elle ne va qu'au texte ajouté.
    typed(&mut d, "p0", 14, " Vite.", Some(&red("3F7D4F")), false);
    assert_eq!(segs(&mut d, 0).last().map(|s| (s.text.clone(), s.color.clone())), Some((" Vite.".into(), Some("3F7D4F".into()))));

    for bad in ["rouge", "#B3261E", "12345G"] {
        assert!(format_range(&mut d, "p0", 0, 2, &red(bad), false, &me).is_err(), "{bad}");
    }
    if let Some(txt) = libreoffice_text(&d.to_bytes().unwrap()) {
        assert!(txt.contains("La glace fond. Vite."));
    }
}

/// ⌘B dans un titre gras retire le gras ; de nouveau, il rend celui du style
/// sans rien écrire. Un style de caractère bascule, comme chez Word.
#[test]
fn le_gras_d_un_style_se_retire_et_revient() {
    let me = sig("Thierry");
    let title = "<w:p><w:pPr><w:pStyle w:val=\"Titre1\"/></w:pPr><w:r><w:t xml:space=\"preserve\">Glace </w:t></w:r><w:r><w:rPr><w:rStyle w:val=\"lev\"/></w:rPr><w:t>nue</w:t></w:r></w:p>";
    let text = "<w:p><w:r><w:rPr><w:rStyle w:val=\"lev\"/></w:rPr><w:t>Gras</w:t></w:r><w:r><w:rPr><w:b w:val=\"0\"/></w:rPr><w:t xml:space=\"preserve\"> et maigre</w:t></w:r></w:p>";
    let sub = "<w:p><w:pPr><w:pStyle w:val=\"Titre2\"/></w:pPr><w:r><w:t xml:space=\"preserve\">Sites </w:t></w:r><w:r><w:rPr><w:rStyle w:val=\"Accentuation\"/><w:u w:val=\"none\"/></w:rPr><w:t>nivaux</w:t></w:r></w:p>";
    let link = "<w:p><w:r><w:rPr><w:rStyle w:val=\"Lienhypertexte\"/></w:rPr><w:t>NSIDC</w:t></w:r></w:p>";
    let mut d = styled(&[title, text, sub, link]);
    let m = d.model().unwrap();
    let of = |i: usize| m.paragraphs[i].segments.iter().map(|s| (s.b, s.i, s.u)).collect::<Vec<_>>();
    assert_eq!(m.paragraphs[0].look.b, Some(true));
    assert_eq!(of(0), [(None, None, false), (Some(false), None, false)], "« Élevé » dans un titre gras se lit maigre");
    assert_eq!(of(1), [(Some(true), None, false), (None, None, false)]);
    // Le sous-titre : italique et souligné par son style, encre ordinaire.
    assert_eq!((m.paragraphs[2].look.b, m.paragraphs[2].look.i, m.paragraphs[2].look.color.as_deref()), (Some(false), Some(true), None));
    assert_eq!(of(2), [(None, None, true), (None, Some(false), false)]);
    assert_eq!((m.paragraphs[3].segments[0].u, m.paragraphs[3].segments[0].color.as_deref()), (true, Some("0563C1")), "un lien se voit");

    let bold = |on: bool| RunProps { b: Some(on), ..NONE };
    format_range(&mut d, "p0", 0, 5, &bold(false), true, &me).unwrap();
    assert!(d.document_xml().contains(r#"<w:rPr><w:b w:val="0"/><w:rPrChange"#));
    assert_eq!(segs(&mut d, 0)[0].b, Some(false));
    format_range(&mut d, "p0", 0, 5, &bold(true), false, &me).unwrap();
    assert_eq!(segs(&mut d, 0)[0].b, None);
    // Tout le titre en gras, puis plus rien en gras.
    format_range(&mut d, "p0", 0, 9, &bold(true), false, &me).unwrap();
    assert!(segs(&mut d, 0).iter().all(|s| s.b != Some(false)));
    assert!(d.document_xml().contains(r#"<w:rStyle w:val="lev"/><w:b/>"#));
    format_range(&mut d, "p0", 0, 9, &bold(false), false, &me).unwrap();
    assert!(segs(&mut d, 0).iter().all(|s| s.b == Some(false)));
    assert!(d.document_xml().contains(r#"<w:rPr><w:rStyle w:val="lev"/></w:rPr><w:t xml:space="preserve">nue</w:t>"#), "rien à écrire, le style bascule déjà");

    // Le trait d'un style s'enlève de même.
    let line = |on: bool| RunProps { u: Some(on), ..NONE };
    format_range(&mut d, "p2", 0, 12, &line(false), false, &me).unwrap();
    assert!(segs(&mut d, 2).iter().all(|s| !s.u));
    format_range(&mut d, "p2", 0, 12, &line(true), false, &me).unwrap();
    assert!(segs(&mut d, 2).iter().all(|s| s.u) && !d.document_xml().contains("<w:u "), "le trait du style suffit");
    // Taper en maigre à la fin du titre.
    typed(&mut d, "p0", 9, " (2024)", Some(&bold(false)), false);
    assert_eq!(segs(&mut d, 0).last().unwrap().b, Some(false));
}

/// « Effacer la mise en forme » rend au texte celle de son paragraphe, sans
/// toucher à ce qu'il est (un lien, un appel de note, sa langue).
#[test]
fn effacer_la_mise_en_forme_rend_celle_du_paragraphe() {
    let me = sig("Thierry");
    let title = "<w:p><w:pPr><w:pStyle w:val=\"Titre1\"/></w:pPr><w:r><w:rPr><w:rStyle w:val=\"Accentuation\"/><w:rFonts w:ascii=\"Arial\" w:hAnsi=\"Arial\"/><w:b w:val=\"0\"/><w:color w:val=\"FF0000\"/><w:sz w:val=\"40\"/><w:highlight w:val=\"yellow\"/><w:lang w:val=\"fr-CA\"/></w:rPr><w:t xml:space=\"preserve\">Glace </w:t></w:r><w:r><w:rPr><w:rStyle w:val=\"Lienhypertexte\"/><w:b w:val=\"0\"/></w:rPr><w:t>NSIDC</w:t></w:r></w:p>";
    let mut d = styled(&[title]);
    format_range(&mut d, "p0", 0, 11, &RunProps { plain: Some(true), ..NONE }, true, &me).unwrap();
    let s = segs(&mut d, 0);
    assert_eq!((s[0].b, s[0].i, s[0].color.as_deref(), s[0].font.as_deref(), s[0].size, s[0].highlight.as_deref()), (None, None, None, None, None, None));
    assert_eq!((s[1].b, s[1].u, s[1].color.as_deref()), (None, true, Some("0563C1")));
    assert!(d.document_xml().contains(r#"<w:rPr><w:lang w:val="fr-CA"/><w:rPrChange"#) && d.document_xml().contains(r#"<w:rPr><w:rStyle w:val="Lienhypertexte"/><w:rPrChange"#));
    decide_all(&mut d, Decision::Reject, None).unwrap();
    assert_eq!(segs(&mut d, 0)[0].color.as_deref(), Some("FF0000"), "refuser rend tout");
}

/// Coller trois lignes dans un paragraphe vide : toutes prennent sa police.
#[test]
fn coller_dans_un_paragraphe_vide_prend_la_police_de_sa_marque() {
    let empty = "<w:p><w:pPr><w:rPr><w:rFonts w:ascii=\"Arial\" w:hAnsi=\"Arial\"/></w:rPr></w:pPr></w:p>";
    let mut d = with_body(&[empty.into()]);
    let line = |t: &str| vec![RunIn { text: t.into(), ..RunIn::default() }];
    insert_runs(&mut d, "p0", 0, &[line("Un"), line("Deux"), line("Trois")], false, &sig("Thierry")).unwrap();
    let m = d.model().unwrap();
    for (i, t) in ["Un", "Deux", "Trois"].iter().enumerate() {
        let s = &m.paragraphs[i].segments[0];
        assert_eq!((s.text.as_str(), s.font.as_deref()), (*t, Some("Arial")));
    }
}
