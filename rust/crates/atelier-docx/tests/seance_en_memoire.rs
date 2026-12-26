//! Séance du panneau en mémoire : retouches confirmées sans écrire le
//! fichier, journal rejoué après un arrêt brutal, écriture coalescée,
//! conflit avec un autre écrivain, et réponses en delta identiques au
//! modèle complet une fois appliquées.

mod common;

use atelier_docx::history::{self, Origin};
use atelier_docx::ops::{Op, apply};
use atelier_docx::session::{Session, apply_delta};
use atelier_docx::{Docx, revision_of};
use common::*;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Once;

fn history_root() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        history::set_root(std::env::temp_dir().join(format!("atelier-docx-seance-tests-{}", std::process::id())));
    });
}

fn temp_doc(bytes: &[u8]) -> (tempfile::TempDir, PathBuf) {
    history_root();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("article.docx");
    std::fs::write(&path, bytes).unwrap();
    (dir, path.canonicalize().unwrap())
}

/// Le modèle complet tel que le panneau le reçoit (sans date ni Word).
fn full(s: &Session) -> Value {
    let mut v = serde_json::to_value(s.model()).unwrap();
    v["styles"] = s.styles().clone();
    v
}

fn disk_text(path: &Path) -> Vec<String> {
    Docx::open(path).unwrap().model().unwrap().paragraphs.iter().map(|p| p.text.clone()).collect()
}

fn mem_text(s: &Session) -> Vec<String> {
    s.model().paragraphs.iter().map(|p| p.text.clone()).collect()
}

#[test]
fn les_retouches_se_confirment_sans_ecrire_puis_s_ecrivent_d_un_coup() {
    let (_d, path) = temp_doc(&build("christophe"));
    let rev0 = revision_of(&std::fs::read(&path).unwrap());
    let mut s = Session::open(&path).unwrap();
    assert_eq!(s.revision(), rev0, "au départ, la révision du fichier");
    let a = s.apply(Some(&rev0), &json!({"op": "insert", "paragraph": "p1", "at": 0, "with": "Glace : "}), true, &sig("Thierry")).unwrap();
    let b = s.apply(Some(&a.revision), &json!({"op": "accept", "id": 101}), true, &sig("Thierry")).unwrap();
    assert_ne!(a.revision, rev0);
    assert_ne!(b.revision, a.revision);
    assert_eq!(revision_of(&std::fs::read(&path).unwrap()), rev0, "rien n'est encore écrit");
    assert_eq!(s.pending(), 2);
    // Une révision périmée est refusée.
    let e = s.apply(Some(&a.revision), &json!({"op": "insert", "paragraph": "p1", "at": 0, "with": "x"}), true, &sig("Thierry")).unwrap_err();
    assert!(e.is_conflict());

    s.flush().unwrap();
    assert_eq!(s.pending(), 0);
    assert_eq!(s.revision(), b.revision, "la révision montrée ne bouge pas à l'écriture");
    assert_eq!(disk_text(&path), mem_text(&s));
    assert!(disk_text(&path)[1].starts_with("Glace : "));
    // Un pas d'annulation par retouche.
    let j = history::load(&path);
    assert_eq!(j.undo.len(), 2);
    let disk_rev = revision_of(&std::fs::read(&path).unwrap());
    let undone = history::undo(&path, &disk_rev, false).unwrap();
    assert_eq!(undone.label, "accepter");
    // La séance voit l'annulation et relit le fichier.
    let d = s.sync().unwrap().expect("fichier changé");
    assert_eq!(d["base"], json!(b.revision));
    assert_eq!(s.revision(), undone.revision);
    assert!(mem_text(&s)[1].starts_with("Glace : "));
    assert!(s.model().changes.iter().any(|c| c.id == 101), "le suivi accepté revient");
}

#[test]
fn un_apercu_ne_change_rien_au_document() {
    let (_dir, path) = temp_doc(&build("christophe"));
    let mut s = Session::open(&path).unwrap();
    let (was, rev, bytes) = (full(&s), s.revision().to_string(), std::fs::read(&path).unwrap());
    let op = json!({"op": "style_set", "style": "Normal", "run": {"size": 30}});
    let a = s.preview(Some(&rev), &op, true, &sig("Thierry")).unwrap();
    assert_eq!((a.revision.as_str(), s.revision(), s.pending()), (rev.as_str(), rev.as_str(), 0));
    assert_eq!(full(&s), was);
    // Ce qu'il montre est bien ce que donnerait la retouche.
    let shown = apply_delta(&was, &a.delta).unwrap();
    s.apply(Some(&rev), &op, true, &sig("Thierry")).unwrap();
    let done = full(&s);
    assert_ne!(done["paragraphs"], was["paragraphs"]);
    assert_eq!((&shown["paragraphs"], &shown["styles"]), (&done["paragraphs"], &done["styles"]));
    // Une révision dépassée ne se montre pas.
    assert!(s.preview(Some(&rev), &op, true, &sig("Thierry")).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
}

#[test]
fn annuler_et_retablir_dans_la_seance() {
    let (_d, path) = temp_doc(&build("christophe"));
    let mut s = Session::open(&path).unwrap();
    let start = mem_text(&s);
    let mut shown = full(&s);
    let mut follow = |s: &Session, d: &Value, what: &str| {
        shown = apply_delta(&shown, d).unwrap_or_else(|| panic!("{what} : delta inapplicable"));
        assert_eq!(shown, full(s), "{what} : delta ≠ modèle complet");
    };
    let rev = s.revision().to_string();
    assert_eq!(s.steps(), (None, None), "document jamais retouché");
    let a = s.apply(Some(&rev), &json!({"op": "split", "paragraph": "p1", "at": 3}), true, &sig("Thierry")).unwrap();
    follow(&s, &a.delta, "Entrée");
    assert_eq!(s.steps(), (Some("paragraphe".into()), None));
    // Une note ajoute des styles : ils partent avec elle, et reviennent.
    let b = s.apply(Some(&a.revision), &json!({"op": "insert_note", "paragraph": "p2", "at": 2, "text": "Une note."}), true, &sig("Thierry")).unwrap();
    follow(&s, &b.delta, "note");
    let done = mem_text(&s);

    // Une révision que le panneau n'affiche plus : rien n'est annulé.
    assert!(s.undo(&a.revision, false).unwrap_err().is_conflict());
    let mut rev = s.revision().to_string();
    for (redo, labels, text) in [(false, 2, &start), (true, 2, &done), (false, 2, &start)] {
        for _ in 0..labels {
            let (label, d) = s.undo(&rev, redo).unwrap();
            assert!(!label.is_empty());
            assert_eq!(d["base"], json!(rev));
            follow(&s, &d, &label);
            rev = s.revision().to_string();
            assert_eq!(rev, revision_of(&std::fs::read(&path).unwrap()), "la séance tient ce que le fichier contient");
            assert_eq!(disk_text(&path), mem_text(&s));
        }
        assert_eq!(&mem_text(&s), text);
        let mut read = Docx::open(&path).unwrap();
        assert_eq!(*s.styles(), json!(atelier_docx::format::styles(&mut read).unwrap()), "les styles du fichier");
        assert!(s.undo(&rev, redo).is_err(), "plus rien dans ce sens");
        let (undo, again) = s.steps();
        assert_eq!((undo.is_some(), again.is_some()), (redo, !redo), "les boutons le savent");
    }

    // Une retouche de l'agent que le panneau n'a pas encore vue : ⌘Z ne
    // l'annule pas, le panneau relit d'abord.
    atelier_docx::edit_file_as(&path, Some(&rev), &Origin { source: "agent", author: "Claude", label: "retouche" }, |d| {
        apply(d, &Op::Insert { paragraph: "p1".into(), at: 0, with: "Agent. ".into(), props: None }, true, &sig("Claude"))
    }).unwrap();
    assert!(s.undo(&rev, false).unwrap_err().is_conflict());
    let (_, _) = s.undo(&s.revision().to_string(), false).unwrap();
    assert_eq!(mem_text(&s), start);
}

#[test]
fn le_journal_est_rejoue_apres_un_arret_brutal() {
    let (_d, path) = temp_doc(&build("christophe"));
    let rev0 = revision_of(&std::fs::read(&path).unwrap());
    let expected = {
        let mut s = Session::open(&path).unwrap();
        let a = s.apply(Some(&rev0), &json!({"op": "insert", "paragraph": "p1", "at": 0, "with": "Névé "}), true, &sig("Thierry")).unwrap();
        s.apply(Some(&a.revision), &json!({"op": "split", "paragraph": "p1", "at": 3}), true, &sig("Thierry")).unwrap();
        mem_text(&s)
        // La séance disparaît sans écrire : arrêt brutal.
    };
    assert_eq!(revision_of(&std::fs::read(&path).unwrap()), rev0);
    assert!(history::dir_for(&path).join("seance.jsonl").is_file(), "le journal tient les retouches");
    // À la réouverture, le journal est rejoué et écrit.
    let s = Session::open(&path).unwrap();
    assert_eq!(mem_text(&s), expected);
    assert_eq!(disk_text(&path), expected);
    assert!(!history::dir_for(&path).join("seance.jsonl").is_file());
    assert_eq!(history::load(&path).undo.len(), 2);
}

#[test]
fn une_ligne_coupee_en_fin_de_journal_est_ignoree() {
    let (_d, path) = temp_doc(&build("christophe"));
    let rev0 = revision_of(&std::fs::read(&path).unwrap());
    let expected = {
        let mut s = Session::open(&path).unwrap();
        s.apply(Some(&rev0), &json!({"op": "insert", "paragraph": "p1", "at": 0, "with": "Firn "}), true, &sig("Thierry")).unwrap();
        mem_text(&s)
    };
    let j = history::dir_for(&path).join("seance.jsonl");
    let mut text = std::fs::read_to_string(&j).unwrap();
    text.push_str("{\"t\":\"op\",\"op\":{\"op\":\"ins");
    std::fs::write(&j, text).unwrap();
    // L'agent écrit : la séance interrompue passe d'abord.
    let origin = Origin { source: "agent", author: "Claude", label: "retouche" };
    atelier_docx::edit_file_as(&path, None, &origin, |d| apply(d, &serde_json::from_value::<Op>(json!({"op": "accept", "id": 102})).unwrap(), true, &sig("Claude"))).unwrap();
    assert_eq!(disk_text(&path)[1], expected[1]);
}

#[test]
fn l_agent_ecrit_pendant_la_seance_sans_rien_perdre() {
    let (_d, path) = temp_doc(&build("christophe"));
    let rev0 = revision_of(&std::fs::read(&path).unwrap());
    let mut s = Session::open(&path).unwrap();
    let a = s.apply(Some(&rev0), &json!({"op": "insert", "paragraph": "p1", "at": 0, "with": "Sérac "}), true, &sig("Thierry")).unwrap();
    // L'agent (autre processus) : la frappe en attente est écrite avant sa retouche.
    let origin = Origin { source: "agent", author: "Claude", label: "retouche" };
    let op: Op = serde_json::from_value(json!({"op": "accept", "id": 102})).unwrap();
    atelier_docx::edit_file_as(&path, None, &origin, |d| apply(d, &op, true, &sig("Claude"))).unwrap();
    // La retouche suivante du panneau, calculée sur l'ancienne révision : conflit.
    let e = s.apply(Some(&a.revision), &json!({"op": "insert", "paragraph": "p1", "at": 0, "with": "x"}), true, &sig("Thierry")).unwrap_err();
    assert!(e.is_conflict(), "{e}");
    assert!(mem_text(&s)[1].starts_with("Sérac "), "la frappe confirmée est dans le fichier");
    assert!(!s.model().changes.iter().any(|c| c.id == 102), "et la retouche de l'agent aussi");
    // Le panneau relit, puis reprend.
    let r = s.revision().to_string();
    s.apply(Some(&r), &json!({"op": "insert", "paragraph": "p1", "at": 0, "with": "x"}), true, &sig("Thierry")).unwrap();
    s.flush().unwrap();
    assert!(disk_text(&path)[1].starts_with("xSérac "));
}

#[test]
fn un_autre_programme_qui_remplace_le_fichier_ne_fait_rien_perdre_en_silence() {
    let (_d, path) = temp_doc(&build("christophe"));
    let rev0 = revision_of(&std::fs::read(&path).unwrap());
    let mut s = Session::open(&path).unwrap();
    let a = s.apply(Some(&rev0), &json!({"op": "insert", "paragraph": "p1", "at": 0, "with": "Moraine "}), true, &sig("Thierry")).unwrap();
    // Word enregistre par-dessus, sans connaître le journal.
    std::fs::write(&path, build("retouches")).unwrap();
    let e = s.apply(Some(&a.revision), &json!({"op": "insert", "paragraph": "p1", "at": 0, "with": "x"}), true, &sig("Thierry")).unwrap_err();
    assert!(e.is_reset(), "{e}");
    assert!(e.0.contains("gardées à part"));
    let aside = std::fs::read_dir(history::dir_for(&path)).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("seance-mise-de-cote-"));
    assert!(aside, "le journal est mis de côté, pas effacé");
    assert_eq!(std::fs::read(&path).unwrap(), build("retouches"), "le fichier de Word n'est pas touché");
}

#[test]
fn word_ouvert_refuse_la_retouche() {
    let (d, path) = temp_doc(&build("christophe"));
    let mut s = Session::open(&path).unwrap();
    std::fs::write(d.path().join("~$article.docx"), b"x").unwrap();
    let r = s.revision().to_string();
    let e = s.apply(Some(&r), &json!({"op": "accept", "id": 101}), true, &sig("Thierry")).unwrap_err();
    assert!(e.is_open_in_word());
}

/// Gestes variés : chaque delta, appliqué au modèle précédent, redonne le
/// modèle complet ; et le fichier écrit se relit comme la mémoire.
#[test]
fn le_delta_redonne_le_modele_complet() {
    let (_d, path) = temp_doc(&build("christophe"));
    let mut s = Session::open(&path).unwrap();
    let mut shown = full(&s);
    let gestures = [
        json!({"op": "insert", "paragraph": "p1", "at": 2, "with": "abc"}),
        json!({"op": "replace_range", "paragraph": "p1", "start": 0, "end": 4, "with": ""}),
        json!({"op": "split", "paragraph": "p2", "at": 5}),
        json!({"op": "join", "paragraph": "p3"}),
        json!({"op": "accept", "id": 101}),
        json!({"op": "comment_range", "paragraph": "p1", "start": 0, "end": 3, "text": "Pourquoi ?"}),
        json!({"op": "format_range", "paragraph": "p1", "start": 0, "end": 3, "props": {"b": true}}),
        json!({"op": "insert_paragraph", "after": "p0", "text": "Nouveau paragraphe."}),
        json!({"op": "reject_all", "author": null}),
        json!({"op": "accept_all", "author": null}),
    ];
    let mut ok = 0;
    for g in gestures {
        let rev = s.revision().to_string();
        let tracked = g["op"] != "format_range";
        let Ok(a) = s.apply(Some(&rev), &g, tracked, &sig("Thierry")) else { continue };
        let next = apply_delta(&shown, &a.delta).unwrap_or_else(|| panic!("{g} : delta inapplicable"));
        assert_eq!(next, full(&s), "{g} : delta ≠ modèle complet");
        assert!(serde_json::to_vec(&a.delta).unwrap().len() < serde_json::to_vec(&next).unwrap().len());
        shown = next;
        ok += 1;
    }
    assert!(ok >= 8, "trop peu de gestes passés ({ok})");
    // Un delta qui ne part pas de la révision affichée est refusé.
    assert!(apply_delta(&json!({"revision": "autre"}), &json!({"base": "x", "revision": "y"})).is_none());
    s.flush().unwrap();
    assert_eq!(disk_text(&path), mem_text(&s));
}

/// La cible d'une retouche désignée par identifiant, telle que le panneau la voit.
fn expect_of(s: &Session, id: u32) -> Value {
    let c = s.model().comments.iter().find(|c| c.id == id).unwrap();
    json!({"author": c.author, "text": c.text, "date": c.date})
}

/// Thierry, 2026-11-14 : il résolvait et répondait dans le panneau pendant
/// que l'agent posait d'autres bulles dans le même TP ; chaque geste calculé
/// sur la révision d'avant l'écriture de l'agent partait en conflit et se
/// perdait (un toast de 4 s). Résoudre, répondre, accepter visent une cible
/// par son identifiant : ils passent tant que cette cible n'a pas changé,
/// et se retrouvent à la réouverture.
#[test]
fn resoudre_et_repondre_pendant_que_l_agent_ecrit_se_retrouvent_a_la_reouverture() {
    let (_d, path) = temp_doc(&build("christophe"));
    let rev0 = revision_of(&std::fs::read(&path).unwrap());
    let mut s = Session::open(&path).unwrap();
    let seen = expect_of(&s, 1);
    // L'agent pose une bulle (autre processus) : la révision du panneau est dépassée.
    let origin = Origin { source: "agent", author: "Thierry Laurent", label: "commentaire" };
    let op: Op = serde_json::from_value(json!({"op": "comment", "paragraph": "p4", "find": "fin d'été", "text": "Date ?"})).unwrap();
    atelier_docx::edit_file_as(&path, None, &origin, |d| apply(d, &op, true, &sig("Thierry Laurent"))).unwrap();

    // Sans cible attendue, le geste reste un conflit (rien n'est écrit à l'aveugle).
    let e = s.apply(Some(&rev0), &json!({"op": "resolve", "id": 1, "done": true}), true, &sig("Thierry")).unwrap_err();
    assert!(e.is_conflict(), "{e}");
    // Avec la cible vue par le panneau : réponse, résolution et acceptation passent.
    let a = s.apply(Some(&rev0), &json!({"op": "reply", "parent": 1, "text": "Corrigé, merci.", "expect": seen}), true, &sig("Thierry")).unwrap();
    let b = s.apply(Some(&rev0), &json!({"op": "resolve", "id": 1, "done": true, "expect": seen}), true, &sig("Thierry")).unwrap();
    assert_ne!(a.revision, b.revision);
    let ch = s.model().changes.iter().find(|c| c.id == 102).unwrap().clone();
    s.apply(Some(&rev0), &json!({"op": "accept", "id": 102, "expect": {"author": ch.author, "text": ch.text, "kind": ch.kind}}), true, &sig("Thierry")).unwrap();
    // Une cible qui a changé (texte réécrit) : conflit, comme avant.
    let stale = json!({"author": "Christophe", "text": "un autre texte"});
    let e = s.apply(Some(&rev0), &json!({"op": "resolve", "id": 1, "done": false, "expect": stale}), true, &sig("Thierry")).unwrap_err();
    assert!(e.is_conflict(), "{e}");
    s.flush().unwrap();
    drop(s);

    // Réouverture : tout est dans le fichier, la bulle de l'agent comprise.
    let m = Docx::open(&path).unwrap().model().unwrap();
    assert!(m.comments.iter().find(|c| c.id == 1).unwrap().done, "le fil reste résolu");
    assert!(m.comments.iter().any(|c| c.parent == Some(1) && c.text == "Corrigé, merci." && c.author == "Thierry"), "la réponse est là");
    assert!(m.comments.iter().any(|c| c.text == "Date ?"), "la bulle de l'agent est là");
    assert!(!m.changes.iter().any(|c| c.id == 102), "le suivi accepté reste accepté");
    let s = Session::open(&path).unwrap();
    assert!(s.model().comments.iter().find(|c| c.id == 1).unwrap().done);
}

/// La séance se referme après 30 min sans appel ; la révision virtuelle du
/// panneau (`s…-n`) n'existe plus dans la nouvelle. Le premier geste après
/// une longue lecture ne doit pas se perdre.
#[test]
fn une_resolution_apres_une_longue_lecture_n_est_pas_perdue() {
    let (_d, path) = temp_doc(&build("christophe"));
    let rev0 = revision_of(&std::fs::read(&path).unwrap());
    let mut s = Session::open(&path).unwrap();
    let a = s.apply(Some(&rev0), &json!({"op": "insert", "paragraph": "p1", "at": 0, "with": "Névé "}), true, &sig("Thierry")).unwrap();
    let seen = expect_of(&s, 1);
    s.flush().unwrap();
    drop(s); // séance refermée par le fil de fond
    let mut s = Session::open(&path).unwrap();
    assert_ne!(s.revision(), a.revision);
    s.apply(Some(&a.revision), &json!({"op": "resolve", "id": 1, "done": true, "expect": seen}), true, &sig("Thierry")).unwrap();
    s.flush().unwrap();
    let m = Docx::open(&path).unwrap().model().unwrap();
    assert!(m.comments.iter().find(|c| c.id == 1).unwrap().done);
    assert!(m.paragraphs[1].text.starts_with("Névé "));
}

/// Un manuscrit de plusieurs sections : texte, figure et sa légende, passage
/// suivi, passage commenté, le tout répété `n` fois.
fn long_manuscript(n: usize) -> Vec<u8> {
    let (_, data) = entries(&build("christophe")).into_iter().find(|(n, _)| n == "word/document.xml").unwrap();
    let d = String::from_utf8(data).unwrap();
    let i = d.find("<w:drawing").unwrap();
    let a = d[..i].rfind("<w:r>").unwrap();
    let drawing = &d[a..i + d[i..].find("</w:r>").unwrap() + 6];
    let mut body = Vec::new();
    for k in 0..n {
        let id = 1000 + 2 * k;
        body.push(format!("<w:p><w:r><w:t>Section {k} : la neige ancienne fond avant la neige fraîche.</w:t></w:r></w:p>"));
        body.push(format!("<w:p>{drawing}</w:p>"));
        body.push(format!("<w:p><w:pPr><w:pStyle w:val=\"Lgende\"/></w:pPr><w:r><w:t>Figure {k}. Albédo par zone.</w:t></w:r></w:p>"));
        body.push(format!("<w:p><w:r><w:t xml:space=\"preserve\">Un ajout </w:t></w:r><w:ins w:id=\"{id}\" w:author=\"Marie Roy\" w:date=\"2026-10-19T15:00:00Z\"><w:r><w:t>suivi</w:t></w:r></w:ins><w:r><w:t>.</w:t></w:r></w:p>"));
    }
    with_body(&body).to_bytes().unwrap()
}

/// Thierry, 2026-12-22 : des centaines de pages, et chaque geste reste
/// immédiat. Une Entrée au début décale le rang de tout ce qui suit (légende
/// des figures, suivis, commentaires) : le delta dit le décalage, il ne
/// renvoie pas le document.
#[test]
fn une_entree_au_debut_ne_renvoie_pas_tout_le_document() {
    let (_d, path) = temp_doc(&long_manuscript(200));
    let mut s = Session::open(&path).unwrap();
    let mut shown = full(&s);
    let whole = serde_json::to_vec(&shown).unwrap().len();
    let gestures = [
        json!({"op": "comment_range", "paragraph": "p400", "start": 0, "end": 7, "text": "Laquelle ?"}),
        json!({"op": "comment_range", "paragraph": "p0", "start": 0, "end": 7, "text": "Pourquoi ?"}),
        json!({"op": "split", "paragraph": "p0", "at": 10}),
        json!({"op": "insert_paragraph", "after": "p1", "text": "Une ligne de plus."}),
        // Entre une figure et sa légende : la légende n'est plus sa voisine.
        json!({"op": "split", "paragraph": "p4", "at": 0}),
        json!({"op": "join", "paragraph": "p4"}),
        json!({"op": "join", "paragraph": "p1"}),
        // Un geste sur tout le document peut le renvoyer, pourvu qu'il soit juste.
        json!({"op": "reject_all", "author": "Thierry"}),
    ];
    for g in gestures {
        let rev = s.revision().to_string();
        let a = s.apply(Some(&rev), &g, true, &sig("Thierry")).unwrap_or_else(|e| panic!("{g} : {e}"));
        let next = apply_delta(&shown, &a.delta).unwrap_or_else(|| panic!("{g} : delta inapplicable"));
        assert_eq!(next, full(&s), "{g} : delta ≠ modèle complet");
        let sent = serde_json::to_vec(&a.delta).unwrap().len();
        assert!(sent < 2_000 || g["op"] == "reject_all", "{g} : {sent} octets renvoyés sur {whole}");
        shown = next;
    }
}

/// Un tableau de moins au début change le rang de tous les tableaux suivants,
/// que porte chacune de leurs cellules : seul le décalage voyage.
#[test]
fn un_tableau_de_moins_au_debut_ne_renvoie_pas_les_suivants() {
    let para = |text: String| format!("<w:p><w:r><w:t>{text}</w:t></w:r></w:p>");
    let row = |k: usize| format!("<w:tr><w:tc><w:tcPr/>{}</w:tc><w:tc><w:tcPr/>{}</w:tc></w:tr>", para(format!("Bande {k}")), para("0,42".into()));
    let mut body = Vec::new();
    for k in 0..100 {
        body.push(para(format!("Bassin {k}, albédo moyen de la fin de l'été.")));
        body.push(format!("<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>{}{}</w:tbl>", row(1), row(2)));
    }
    body.push(para("Fin.".into()));
    let (_d, path) = temp_doc(&with_body(&body).to_bytes().unwrap());
    let mut s = Session::open(&path).unwrap();
    let mut shown = full(&s);
    let whole = serde_json::to_vec(&shown).unwrap().len();
    let table = |m: &Value| m["paragraphs"].as_array().unwrap().iter().rev().find_map(|p| p["cell"][0].as_u64());
    assert_eq!(table(&shown), Some(99));
    for (g, tracked, last) in [
        (json!({"op": "delete_table", "paragraph": "p1"}), true, 99),
        (json!({"op": "delete_table", "paragraph": "p6"}), false, 98),
        (json!({"op": "delete_range", "paragraph": "p5", "start": 3, "to": "p11", "end": 0, "with": ""}), false, 97),
        (json!({"op": "accept_all", "author": null}), true, 96),
    ] {
        let rev = s.revision().to_string();
        let a = s.apply(Some(&rev), &g, tracked, &sig("Thierry")).unwrap_or_else(|e| panic!("{g} : {e}"));
        let next = apply_delta(&shown, &a.delta).unwrap_or_else(|| panic!("{g} : delta inapplicable"));
        assert_eq!(next, full(&s), "{g} : delta ≠ modèle complet");
        assert_eq!(table(&next), Some(last), "{g}");
        let sent = serde_json::to_vec(&a.delta).unwrap().len();
        assert!(sent < 5_000, "{g} : {sent} octets renvoyés sur {whole}");
        println!("{g} : {sent} octets sur {whole}");
        shown = next;
    }
}

/// Titres numérotés : un titre de plus au début change le numéro de tous les
/// suivants, jusqu'au bout du document. Seuls les numéros voyagent.
#[test]
fn un_titre_de_plus_au_debut_ne_renvoie_que_les_numeros() {
    let ns = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main""#;
    let level = |k: usize, text: &str| format!(r#"<w:lvl w:ilvl="{k}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Titre{n}"/><w:lvlText w:val="{text}"/><w:lvlJc w:val="left"/></w:lvl>"#, n = k + 1);
    let numbering = format!(r#"<w:numbering {ns}><w:abstractNum w:abstractNumId="0">{}{}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>"#, level(0, "%1"), level(1, "%1.%2"));
    let style = |k: usize| format!(r#"<w:style w:type="paragraph" w:styleId="Titre{k}"><w:name w:val="heading {k}"/><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:ilvl w:val="{}"/><w:numId w:val="1"/></w:numPr><w:outlineLvl w:val="{}"/></w:pPr></w:style>"#, k - 1, k - 1);
    let styles = format!(r#"<w:styles {ns}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>{}{}</w:styles>"#, style(1), style(2));
    let head = |k: usize, text: String| format!(r#"<w:p><w:pPr><w:pStyle w:val="Titre{k}"/></w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>"#);
    let mut body = Vec::new();
    for k in 0..100 {
        body.push(head(1, format!("Bassin {k}")));
        body.push(head(2, "Relevés".into()));
        body.push("<w:p><w:r><w:t>La neige ancienne fond avant la neige fraîche, et la glace qui paraît dessous fond plus vite encore.</w:t></w:r></w:p>".to_string());
    }
    let doc = with_body_and(&body, &[("word/numbering.xml", &numbering), ("word/styles.xml", &styles)]);
    let (_d, path) = temp_doc(&doc.to_bytes().unwrap());
    let mut s = Session::open(&path).unwrap();
    let mut shown = full(&s);
    let label = |m: &Value, k: usize| m["paragraphs"][k]["num"]["label"].as_str().map(str::to_string);
    assert_eq!(label(&shown, 298).as_deref(), Some("100.1"));
    let whole = serde_json::to_vec(&shown).unwrap().len();
    for (g, last) in [
        (json!({"op": "format_paragraph", "paragraph": "p2", "props": {"style": "Titre1"}}), "101.1"),
        (json!({"op": "split", "paragraph": "p0", "at": 3}), "102.1"),
        (json!({"op": "list", "paragraphs": ["p0"], "set": "off"}), "101.1"),
        (json!({"op": "accept_all", "author": null}), "101.1"),
        (json!({"op": "replace_range", "paragraph": "p5", "start": 0, "end": 3, "with": "Un"}), "101.1"),
    ] {
        let rev = s.revision().to_string();
        let a = s.apply(Some(&rev), &g, true, &sig("Thierry")).unwrap_or_else(|e| panic!("{g} : {e}"));
        let next = apply_delta(&shown, &a.delta).unwrap_or_else(|| panic!("{g} : delta inapplicable"));
        assert_eq!(next, full(&s), "{g} : delta ≠ modèle complet");
        let n = next["paragraphs"].as_array().unwrap().len();
        assert_eq!(label(&next, n - 2).as_deref(), Some(last), "{g}");
        let sent = serde_json::to_vec(&a.delta).unwrap().len();
        assert!(sent < 8_000 && sent * 12 < whole, "{g} : {sent} octets renvoyés sur {whole}");
        shown = next;
    }
}

#[test]
fn reprise_partielle_conserve_le_journal_entier_y_compris_la_suite() {
    for unknown in [false, true] {
        let (_dir, path) = temp_doc(&build("christophe"));
        let mut s = Session::open(&path).unwrap();
        for word in ["Neige ", "Glace ", "Eau "] {
            s.apply(None, &json!({"op":"insert","paragraph":"p1","at":0,"with":word}), true, &sig("Thierry")).unwrap();
        }
        drop(s);
        let dir = history::dir_for(&path);
        let journal = dir.join("seance.jsonl");
        let mut lines: Vec<Vec<u8>> = std::fs::read(&journal).unwrap().split(|&c| c == b'\n').map(Vec::from).collect();
        if unknown {
            let mut entry: Value = serde_json::from_slice(&lines[2]).unwrap();
            entry["op"]["op"] = json!("operation_future");
            lines[2] = serde_json::to_vec(&entry).unwrap();
        } else {
            lines[2] = vec![0xff, b'{'];
        }
        let damaged = lines.join(&b'\n');
        std::fs::write(&journal, &damaged).unwrap();
        let reopened = Session::open(&path).unwrap();
        assert!(mem_text(&reopened)[1].starts_with("Neige "));
        assert!(!journal.exists());
        assert!(std::fs::read_dir(dir).unwrap().flatten().any(|file|
            file.file_name().to_string_lossy().starts_with("seance-mise-de-cote-")
                && std::fs::read(file.path()).unwrap() == damaged));
    }
}

#[test]
fn deux_seances_ouvertes_avant_la_premiere_frappe_respectent_le_journal() {
    let (_dir, path) = temp_doc(&build("christophe"));
    let mut a = Session::open(&path).unwrap();
    let mut b = Session::open(&path).unwrap();
    let rev = a.revision().to_owned();
    let op = |word| json!({"op":"insert","paragraph":"p1","at":0,"with":word});
    a.apply(Some(&rev), &op("Neige "), true, &sig("A")).unwrap();
    assert!(a.evictable_bytes().is_none());
    assert!(b.apply(Some(&rev), &op("Eau "), true, &sig("B")).unwrap_err().is_conflict());
    let new_rev = b.revision().to_owned();
    b.apply(Some(&new_rev), &op("Eau "), true, &sig("B")).unwrap();
    a.flush().unwrap();
    drop(b);
    let reopened = Session::open(&path).unwrap();
    assert!(mem_text(&reopened)[1].starts_with("Eau Neige "));
    assert!(reopened.evictable_bytes().is_some());
}

#[test]
fn un_recu_leger_retablit_la_revision_apres_eviction_sauf_si_le_fichier_a_change() {
    let (_dir, path) = temp_doc(&build("christophe"));
    let mut s = Session::open(&path).unwrap();
    let change = json!({"op":"insert","paragraph":"p1","at":0,"with":"Glace "});
    let rev = s.revision().to_owned();
    let saved = s.apply(Some(&rev), &change, true, &sig("A")).unwrap();
    assert!(s.receipt().is_none());
    s.flush().unwrap();
    let previous = s.receipt().unwrap();
    assert!(s.evictable_bytes().unwrap() > std::fs::metadata(&path).unwrap().len() as usize);
    drop(s);

    let mut awake = Session::open(&path).unwrap();
    assert_ne!(awake.revision(), saved.revision);
    awake.resume(previous);
    assert_eq!(awake.revision(), saved.revision);
    assert_eq!(awake.model().revision, saved.revision);
    let next = awake.apply(Some(&saved.revision), &change, true, &sig("A")).unwrap();
    assert_eq!(next.delta["base"], saved.revision);
    awake.flush().unwrap();
    let previous = awake.receipt().unwrap();
    drop(awake);
    let replacement = build("christophe");
    std::fs::write(&path, &replacement).unwrap();
    let mut reloaded = Session::open(&path).unwrap();
    reloaded.resume(previous);
    assert!(reloaded.apply(Some(&next.revision), &change, true, &sig("A")).unwrap_err().is_conflict());
    assert_eq!(std::fs::read(path).unwrap(), replacement);
}

#[test]
fn apres_conflit_le_recu_conserve_l_alerte_sans_retenir_le_paquet_en_memoire() {
    let (_dir, path) = temp_doc(&build("christophe"));
    let mut s = Session::open(&path).unwrap();
    let change = json!({"op":"insert","paragraph":"p1","at":0,"with":"Glace "});
    let rev = s.revision().to_owned();
    s.apply(Some(&rev), &change, true, &sig("A")).unwrap();
    std::fs::write(&path, atelier_docx::new::create(atelier_docx::new::Template::Article).unwrap()).unwrap();
    s.sync().unwrap();
    let alert = s.pending_error().unwrap().to_owned();
    assert!(s.evictable_bytes().is_some());
    let receipt = s.receipt().unwrap();
    drop(s);
    let mut resumed = Session::open(&path).unwrap();
    resumed.resume(receipt);
    assert_eq!(resumed.pending_error(), Some(alert.as_str()));
    assert_eq!(resumed.take_error(), Some(alert));
    assert!(resumed.pending_error().is_none());
}

#[test]
fn annulations_successives_meme_modele_que_le_paquet_relu_de_zero() {
    let original = long_manuscript(5);
    let (_dir, path) = temp_doc(&original);
    let mut s = Session::open(&path).unwrap();
    // Davantage de gestes que de paragraphes gardés en mémoire. Un même
    // parcours couvre les deux chemins et bascule aussi dans l'autre sens.
    for i in 0..10 {
        let rev = s.revision().to_owned();
        let op = json!({"op":"insert","paragraph":format!("p{}", 4 * (i % 5)),"at":0,"with":format!("Été {i} 🧊 ")});
        s.apply(Some(&rev), &op, false, &sig("Test")).unwrap();
        s.flush().unwrap();
    }
    let changed = std::fs::read(&path).unwrap();
    let mut shown = full(&s);
    for redo in [false, true, false] {
        for _ in 0..10 {
            let rev = s.revision().to_owned();
            let (_, delta) = s.undo(&rev, redo).unwrap();
            shown = apply_delta(&shown, &delta).unwrap();
            assert_eq!(shown, full(&s));
            assert_eq!(*s.model(), Docx::open(&path).unwrap().model().unwrap());
        }
        assert_eq!(&std::fs::read(&path).unwrap(), if redo { &changed } else { &original });
    }
}

#[test]
fn les_appels_de_notes_repetes_gardent_le_rang_de_la_premiere_mention() {
    let paragraph = [7, 9, 7, 3].map(|n| format!(r#"<w:p><w:r><w:footnoteReference w:id="{n}"/></w:r></w:p>"#));
    let parts: String = [2, 3, 7, 9].map(|n| format!(r#"<w:footnote w:id="{n}"><w:p><w:r><w:t>Note {n}</w:t></w:r></w:p></w:footnote>"#)).concat();
    let footnotes = format!(r#"<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">{parts}</w:footnotes>"#);
    let model = with_body_and(&paragraph, &[("word/footnotes.xml", &footnotes)]).model().unwrap();
    let calls: Vec<_> = model.paragraphs.iter().flat_map(|p| p.segments.iter().filter_map(|s| s.number)).collect();
    assert_eq!(calls, [1, 2, 1, 3]);
    let notes: Vec<_> = model.notes.iter().filter(|n| n.kind == "footnote").map(|n| (n.id.as_str(), n.number)).collect();
    assert_eq!(notes, [("n7", Some(1)), ("n9", Some(2)), ("n3", Some(3)), ("n2", None)]);
}

#[test]
fn annuler_depuis_un_autre_panneau_ne_ressuscite_pas_une_frappe_et_preserve_le_nouveau_journal() {
    for with_next in [false, true] {
        let original = build("christophe");
        let (_dir, path) = temp_doc(&original);
        let mut a = Session::open(&path).unwrap();
        let initial = a.revision().to_owned();
        let journal = history::dir_for(&path).join("seance.jsonl");
        let op = |word| json!({"op":"insert","paragraph":"p1","at":0,"with":word});
        a.apply(Some(&initial), &op("Glace "), false, &sig("A")).unwrap();
        let confirmed = std::fs::read(&journal).unwrap();

        // B écrit le journal A, puis revient aux octets initiaux.
        let mut b = Session::open(&path).unwrap();
        let edited = b.revision().to_owned();
        b.undo(&edited, false).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), original);
        if with_next {
            b.apply(Some(&initial), &op("Neige "), false, &sig("B")).unwrap();
        }
        let before = std::fs::read(&journal).ok();
        a.flush().unwrap();
        assert!(a.pending_error().is_some(), "A ne peut pas annoncer l'écriture de sa frappe annulée");
        assert_eq!(a.pending(), 0);
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert_eq!(std::fs::read(&journal).ok(), before, "le journal de B reste intact");
        assert!(std::fs::read_dir(history::dir_for(&path)).unwrap().flatten().any(|f|
            f.file_name().to_string_lossy().starts_with("seance-mise-de-cote-")
                && std::fs::read(f.path()).unwrap() == confirmed));
        b.flush().unwrap();
        if with_next {
            assert!(disk_text(&path)[1].starts_with("Neige "));
        } else {
            assert_eq!(std::fs::read(&path).unwrap(), original);
        }
    }
}

#[test]
fn une_reprise_par_un_autre_panneau_ne_masque_pas_un_remplacement_externe() {
    let (_dir, path) = temp_doc(&build("christophe"));
    let mut a = Session::open(&path).unwrap();
    let op = |word| json!({"op":"insert","paragraph":"p1","at":0,"with":word});
    a.apply(None, &op("Glace "), false, &sig("A")).unwrap();
    let replacement = build("retouches");
    std::fs::write(&path, &replacement).unwrap();
    let mut b = Session::open(&path).unwrap();
    b.apply(None, &op("Neige "), false, &sig("B")).unwrap();
    let journal = history::dir_for(&path).join("seance.jsonl");
    let next = std::fs::read(&journal).unwrap();
    a.flush().unwrap();
    assert!(a.pending_error().is_some());
    assert_eq!(std::fs::read(&path).unwrap(), replacement);
    assert_eq!(std::fs::read(&journal).unwrap(), next);
    b.flush().unwrap();
    assert!(disk_text(&path)[1].starts_with("Neige "));
}

#[test]
fn annuler_sans_seance_ne_passe_pas_devant_une_frappe_confirmee_ailleurs() {
    let (_dir, path) = temp_doc(&build("christophe"));
    let mut a = Session::open(&path).unwrap();
    let op = |word| json!({"op":"insert","paragraph":"p1","at":0,"with":word});
    a.apply(None, &op("Glace "), false, &sig("A")).unwrap();
    a.flush().unwrap();
    let first = a.disk_revision().to_owned();
    a.apply(None, &op("Neige "), false, &sig("A")).unwrap();
    let error = history::undo(&path, &first, false).unwrap_err();
    assert!(error.is_conflict());
    assert!(disk_text(&path)[1].starts_with("Neige Glace "));
    a.flush().unwrap();
    assert_eq!(a.pending_error(), None);
    assert_eq!(a.pending(), 0);
    assert_eq!(mem_text(&a), disk_text(&path));
}

#[test]
fn une_retouche_du_paragraphe_cree_par_une_coupe_reste_rejouable_avec_les_deux_journaux() {
    for legacy in [false, true] {
        let (_d, path) = temp_doc(&build("christophe"));
        let mut session = Session::open(&path).unwrap();
        let rev = session.revision().to_owned();
        let cut = session.apply(Some(&rev), &json!({"op": "split", "paragraph": "p1", "at": 3}), true, &sig("Thierry")).unwrap();
        let new_id = session.model().paragraphs[1].para_id.clone().unwrap();
        let insert = json!({"op": "insert", "paragraph": format!("id:{new_id}"), "at": 0, "with": "Glace. "});
        session.apply(Some(&cut.revision), &insert, true, &sig("Thierry")).unwrap();
        let expected = mem_text(&session);
        drop(session);

        // La même séance produite par le moteur précédent nommait la
        // première moitié 23AD012A, identifiant relevé avant la correction.
        let journal = history::dir_for(&path).join("seance.jsonl");
        if legacy {
            let mut rows: Vec<Value> = std::fs::read_to_string(&journal).unwrap().lines().map(|s| serde_json::from_str(s).unwrap()).collect();
            rows[0].as_object_mut().unwrap().remove("stable_paragraphs");
            rows[2]["op"]["paragraph"] = json!("id:23AD012A");
            std::fs::write(&journal, rows.iter().map(|row| format!("{row}\n")).collect::<String>()).unwrap();
        }
        let reopened = Session::open(&path).unwrap();
        assert_eq!(disk_text(&path), expected);
        let id = if legacy { "23AD012A" } else { &new_id };
        assert_eq!(reopened.model().paragraphs[1].para_id.as_deref(), Some(id));
        assert_eq!(history::load(&path).undo.len(), 2);
        assert!(!journal.exists());
    }
}
