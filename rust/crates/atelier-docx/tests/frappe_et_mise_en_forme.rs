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
    assert!(seg.b && seg.i);
    assert!(m.changes.iter().any(|c| c.author == "Thierry" && c.kind == "format"));
    // Refuser rend le texte d'origine.
    let id = m.changes.iter().find(|c| c.author == "Thierry").unwrap().id;
    decide(&mut d, id, Decision::Reject).unwrap();
    let m = d.model().unwrap();
    assert!(m.paragraphs[2].segments.iter().all(|s| !s.b && !s.i));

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
    format_paragraph(&mut d, "p2", &ParaProps { style: Some("Titre2".into()), align: Some("center".into()) }, true, &me).unwrap();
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

const BOLD: RunProps = RunProps { b: Some(true), ..NONE };
const NONE: RunProps = RunProps { b: None, i: None, u: None, strike: None, sup: None, sub: None, font: None, size: None, highlight: None };

fn typed(d: &mut Docx, p: &str, at: usize, text: &str, props: Option<&RunProps>, tracked: bool) {
    edit::type_over(d, p, at, at, text, props, tracked, &sig("Thierry")).unwrap();
}

/// Les textes gras d'un paragraphe, suppressions exclues.
fn bolds(d: &mut Docx, i: usize) -> Vec<String> {
    d.model().unwrap().paragraphs[i].segments.iter().filter(|s| s.b && s.rev != Some("del")).map(|s| s.text.clone()).collect()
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
        assert_eq!((last.text.as_str(), last.i, last.b, last.size), (" Fin.", true, false, Some(14.0)));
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
    assert_eq!((m.b, m.size, m.font.as_deref()), (true, Some(14.0), Some("Arial")));
    assert!(mark(&mut d, 1).is_none() && mark(&mut d, 2).is_none(), "rien à dire quand tout est ordinaire");
    typed(&mut d, "p0", 0, "Résumé", None, false);
    let m = d.model().unwrap();
    let s = &m.paragraphs[0].segments[0];
    assert_eq!((s.text.as_str(), s.b, s.size, s.font.as_deref()), ("Résumé", true, Some(14.0), Some("Arial")));
    assert!(m.paragraphs[0].mark.is_none(), "la marque suit la fin du texte");
    // En suivi, la marque ajoutée d'un autre ne passe pas dans le texte.
    let inserted = "<w:p><w:pPr><w:rPr><w:ins w:id=\"900\" w:author=\"Marie Roy\" w:date=\"2026-10-14T09:05:00Z\"/><w:i/></w:rPr></w:pPr></w:p>";
    let mut d = with_body(&[inserted.into(), "<w:p><w:r><w:t>Texte.</w:t></w:r></w:p>".into()]);
    typed(&mut d, "p0", 0, "Note", None, true);
    let m = reopen(&d).model().unwrap();
    assert!(m.paragraphs[0].segments[0].i);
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
        assert_eq!((m.paragraphs[1].segments[0].size, m.paragraphs[1].segments[0].b), (None, false));
    }
    // Dans un paragraphe ordinaire, la suite garde la mise en forme : on
    // continue d'écrire en gras.
    let bold = "<w:p><w:pPr><w:rPr><w:b/></w:rPr></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Gras</w:t></w:r></w:p>";
    let mut d = with_body(&[bold.into()]);
    structure::split(&mut d, "p0", 4, true, &sig("Thierry")).unwrap();
    typed(&mut d, "p1", 0, "suite", None, true);
    assert_eq!(bolds(&mut d, 1), ["suite"]);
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
