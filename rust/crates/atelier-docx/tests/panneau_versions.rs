//! Le panneau Versions : ce qui s'y lit (reçues, travail, retours, noms), la
//! version que l'on nomme, celle que l'on remet et que l'on peut encore
//! annuler, celle que l'on ouvre à côté. Et rien ne s'y perd : un historique
//! d'avant le panneau y est versé, un état abîmé se refuse, un arrêt brutal
//! ne coûte qu'une ligne.

mod common;

use atelier_docx::history::{self, Origin};
use atelier_docx::ops::{Op, apply};
use atelier_docx::session::{Session, apply_delta};
use atelier_docx::trail::{self, Row};
use atelier_docx::{Docx, revision_of, versions};
use common::*;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, Once};
use std::sync::atomic::{AtomicUsize, Ordering};

fn history_root() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        history::set_root(std::env::temp_dir().join(format!("atelier-docx-panneau-tests-{}", std::process::id())));
    });
}

/// Un document à lui seul : l'historique d'un fichier disparu suit la copie
/// identique qu'il retrouve, donc celle d'un autre essai.
fn temp_doc() -> (tempfile::TempDir, PathBuf) {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    history_root();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Chap_revCK.docx");
    let own = format!("<essai n=\"{}\"/>", NEXT.fetch_add(1, Ordering::Relaxed));
    std::fs::write(&path, package_with("christophe", &[("customXml/essai.xml", &own)])).unwrap();
    (dir, path.canonicalize().unwrap())
}

fn on_disk(path: &Path) -> String {
    revision_of(&std::fs::read(path).unwrap())
}

/// Une retouche écrite tout de suite ; rend la révision du fichier.
fn edit(path: &Path, source: &str, author: &str, v: Value) -> String {
    let op: Op = serde_json::from_value(v).unwrap();
    let origin = Origin { source, author, label: op.label() };
    atelier_docx::edit_file_as(path, Some(&on_disk(path)), &origin, |d| apply(d, &op, true, &sig("Thierry"))).unwrap().1
}

fn mine(path: &Path, v: Value) -> String {
    edit(path, "panneau", "Thierry", v)
}

/// Le même document, réenregistré par un autre programme avec ce titre.
fn from_word(path: &Path, title: &str) -> String {
    let bytes = entries(&std::fs::read(path).unwrap()).into_iter().find(|(n, _)| n == "word/document.xml").unwrap().1;
    let xml = String::from_utf8(bytes).unwrap().replacen("2.2 Fraction de glace", title, 1);
    std::fs::write(path, package_with("christophe", &[("word/document.xml", &xml)])).unwrap();
    on_disk(path)
}

fn rows(path: &Path) -> Vec<Row> {
    trail::list(path, &on_disk(path), 100).rows
}

fn kinds(rows: &[Row]) -> Vec<&str> {
    rows.iter().map(|r| r.kind).collect()
}

fn insert(text: &str) -> Value {
    json!({"op": "insert", "paragraph": "p2", "at": 0, "with": text})
}

// ------------------------------------------------------------------ la liste

#[test]
fn un_document_jamais_retouche_n_a_pas_d_historique() {
    let (_d, path) = temp_doc();
    assert!(rows(&path).is_empty());
    Session::open(&path).unwrap();
    assert!(rows(&path).is_empty(), "l'ouvrir ne garde rien");
}

#[test]
fn la_version_recue_puis_le_travail_se_lisent_du_plus_recent_au_plus_ancien() {
    let (_d, path) = temp_doc();
    let received = on_disk(&path);
    let one = mine(&path, insert("Note : "));
    let two = mine(&path, json!({"op": "accept", "id": 101}));
    let r = rows(&path);
    assert_eq!(kinds(&r), ["travail", "dehors"]);
    let (work, word) = (&r[0], &r[1]);
    assert_eq!((word.rev.as_str(), word.from.as_str(), word.current), (received.as_str(), "", false));
    assert_eq!(word.hands[0].author, "Christophe", "de qui il vient : l'auteur de ses suivis");
    assert!(word.changes > 0 && word.comments > 0);
    assert_eq!((work.rev.as_str(), work.from.as_str(), work.current, work.steps), (two.as_str(), received.as_str(), true, 2));
    assert_eq!(work.counts, [("accepter".to_string(), 1), ("retouche".to_string(), 1)].into());
    // Le détail d'une version, retouche par retouche.
    let steps = trail::steps(&path, &work.rev, &work.at);
    assert_eq!(steps.iter().map(|m| (m.rev.as_str(), m.text.as_str())).collect::<Vec<_>>()[1], (one.as_str(), "Note :"));
    assert_eq!(steps[0].from, one);
    // L'aperçu d'une seule retouche part de celle d'avant ; celui de la
    // version, de l'état reçu.
    let from = |rev: &str, at: &str, step| trail::lead(&path, rev, at, step).unwrap().from;
    assert_eq!((from(&two, &steps[0].at, true), from(&two, &work.at, false)), (one, received.clone()));
    assert_eq!(from(&received, &word.at, false), "", "rien avant elle");
}

#[test]
fn chaque_main_a_sa_version_et_word_la_sienne() {
    let (_d, path) = temp_doc();
    mine(&path, insert("Un. "));
    let agent = edit(&path, "agent", "Claude", insert("Deux. "));
    let word = from_word(&path, "2.2 Glace");
    // Word a enregistré : le panneau le voit en relisant le fichier.
    let mut s = Session::open(&path).unwrap();
    s.sync().unwrap();
    let r = rows(&path);
    assert_eq!(kinds(&r), ["dehors", "travail", "travail", "dehors"]);
    assert_eq!((r[0].rev.as_str(), r[0].from.as_str(), r[0].current), (word.as_str(), agent.as_str(), true));
    assert_eq!(r[1].hands, [trail::Hand { source: "agent".into(), author: "Claude".into() }]);
    assert_eq!(r[2].hands[0].source, "panneau");
    for x in &r {
        assert_eq!(trail::lead(&path, &x.rev, &x.at, false).unwrap(), trail::Lead { from: x.from.clone(), hands: x.hands.clone() });
    }
    let since = |x: &Row| trail::since(&path, &x.rev, &x.at).into_iter().map(|h| h.source).collect::<Vec<_>>();
    assert_eq!((since(&r[2]), since(&r[1]), since(&r[0])), (vec!["agent".into(), "dehors".into()], vec!["dehors".into()], vec![]));
    assert!(trail::lead(&path, &"0".repeat(24), "", false).is_none());
    // Le même fichier relu ne compte pas deux fois.
    s.sync().unwrap();
    assert_eq!(rows(&path).len(), 4);
}

#[test]
fn ce_que_word_a_enregistre_panneau_ferme_compte_aussi() {
    let (_d, path) = temp_doc();
    history::look(&path).unwrap();
    assert!(rows(&path).is_empty(), "regarder un document ne commence pas son historique");
    mine(&path, insert("Un. "));
    let word = from_word(&path, "2.2 Glace");
    assert!(!rows(&path)[0].current);
    assert_eq!(history::look(&path).unwrap(), word);
    let r = rows(&path);
    assert_eq!((r[0].rev.as_str(), r[0].kind, r[0].current, r.len()), (word.as_str(), "dehors", true, 3));
    history::look(&path).unwrap();
    assert_eq!(rows(&path).len(), 3);
}

#[test]
fn les_plus_anciennes_attendent_qu_on_les_demande() {
    let (_d, path) = temp_doc();
    mine(&path, insert("Un. "));
    edit(&path, "agent", "Claude", insert("Deux. "));
    let t = trail::list(&path, &on_disk(&path), 2);
    assert_eq!((t.rows.len(), t.more), (2, 1));
    assert!(t.rows[0].current);
    assert_eq!(t.rows[0].from, t.rows[1].rev);
}

// ----------------------------------------------------------------- les noms

#[test]
fn nommer_une_version_la_ferme_et_un_nom_se_change_ou_se_retire() {
    let (_d, path) = temp_doc();
    mine(&path, insert("Un. "));
    let r = rows(&path);
    let (rev, at) = (r[0].rev.clone(), r[0].at.clone());
    assert_eq!(trail::name(&path, &rev, &at, "  Envoyée à\nChristophe ").unwrap(), at);
    mine(&path, insert("Deux. "));
    let names = |path: &Path| rows(path).iter().map(|r| r.name.clone()).collect::<Vec<_>>();
    assert_eq!(names(&path), ["", "Envoyée à Christophe", ""], "la suite commence une autre version");
    trail::name(&path, &rev, &at, "Première ronde").unwrap();
    assert_eq!(names(&path), ["", "Première ronde", ""]);
    trail::name(&path, &rev, &at, "").unwrap();
    assert_eq!(names(&path), ["", ""], "sans nom, les deux n'en font plus qu'une");
    assert!(trail::name(&path, &"0".repeat(24), "", "Rien").is_err());
}

#[test]
fn nommer_le_document_tel_qu_il_est_suffit_a_commencer_son_historique() {
    let (_d, path) = temp_doc();
    let rev = on_disk(&path);
    trail::name(&path, &rev, "", "Point de départ").unwrap();
    let r = rows(&path);
    assert_eq!((r.len(), r[0].name.as_str(), r[0].current), (1, "Point de départ", true));
    // Le panneau avait une révision périmée : rien n'est nommé à sa place.
    std::fs::write(&path, build("retouches")).unwrap();
    let (_d2, other) = temp_doc();
    assert!(trail::name(&other, &on_disk(&path), "", "Faux").is_err());
}

// ---------------------------------------------------------------- revenir

#[test]
fn revenir_est_un_pas_de_plus_que_l_on_annule() {
    let (_d, path) = temp_doc();
    let received = std::fs::read(&path).unwrap();
    let mut s = Session::open(&path).unwrap();
    let mut shown = json!(s.model());
    shown["styles"] = s.styles().clone();
    let full = |s: &Session| {
        let mut v = json!(s.model());
        v["styles"] = s.styles().clone();
        v
    };
    let rev = s.revision().to_string();
    let a = s.apply(Some(&rev), &insert("Une idée. "), true, &sig("Thierry")).unwrap();
    shown = apply_delta(&shown, &a.delta).unwrap();
    s.flush().unwrap();
    let worked = std::fs::read(&path).unwrap();
    let r = rows(&path);
    let start = r.last().unwrap();

    // Une révision que le panneau n'affiche plus : rien ne bouge.
    assert!(s.restore(&rev, (&start.rev, &start.at), "Thierry").unwrap_err().is_conflict());
    assert_eq!(std::fs::read(&path).unwrap(), worked);

    let shown_rev = s.revision().to_string();
    let (label, d) = s.restore(&shown_rev, (&start.rev, &start.at), "Thierry").unwrap();
    assert!(label.starts_with("retour à la version du "), "{label}");
    assert_eq!(std::fs::read(&path).unwrap(), received, "à l'octet près");
    shown = apply_delta(&shown, &d).unwrap();
    assert_eq!(shown, full(&s));

    let r = rows(&path);
    assert_eq!(kinds(&r), ["retour", "travail", "dehors"], "ce qui est venu après reste là");
    assert_eq!((r[0].to.as_str(), r[0].current), (start.at.as_str(), true));
    assert_eq!(history::state_bytes(&path, &r[1].rev).unwrap(), worked);

    // ⌘Z défait le retour, ⇧⌘Z le refait.
    let rev = s.revision().to_string();
    let (undone, d) = s.undo(&rev, false).unwrap();
    assert_eq!(undone, label);
    assert_eq!(std::fs::read(&path).unwrap(), worked);
    shown = apply_delta(&shown, &d).unwrap();
    assert_eq!(shown, full(&s));
    let rev = s.revision().to_string();
    s.undo(&rev, true).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), received);
}

#[test]
fn revenir_ecrit_d_abord_ce_qui_attendait() {
    let (_d, path) = temp_doc();
    let mut s = Session::open(&path).unwrap();
    let rev = s.revision().to_string();
    s.apply(Some(&rev), &insert("Un. "), true, &sig("Thierry")).unwrap();
    s.flush().unwrap();
    let start = rows(&path).pop().unwrap();
    let rev = s.revision().to_string();
    // Frappe pas encore écrite, puis retour : elle reste dans l'historique.
    let last = s.apply(Some(&rev), &insert("À ne pas perdre. "), true, &sig("Thierry")).unwrap();
    assert_eq!(s.pending(), 1);
    s.restore(&last.revision, (&start.rev, &start.at), "Thierry").unwrap();
    let before = rows(&path).into_iter().nth(1).unwrap();
    let mut kept = Docx::from_bytes(history::state_bytes(&path, &before.rev).unwrap()).unwrap();
    assert!(kept.model().unwrap().paragraphs[2].text.starts_with("À ne pas perdre. Un. "));
}

#[test]
fn revenir_a_une_version_nommee_ou_a_un_etat_deja_vu_dit_lequel() {
    let (_d, path) = temp_doc();
    let mut s = Session::open(&path).unwrap();
    let act = |s: &mut Session, v: Value| {
        let rev = s.revision().to_string();
        s.apply(Some(&rev), &v, true, &sig("Thierry")).unwrap();
        s.flush().unwrap();
    };
    act(&mut s, insert("Un. "));
    let r = rows(&path);
    trail::name(&path, &r[0].rev, &r[0].at, "Avant la réunion").unwrap();
    act(&mut s, insert("Deux. "));
    let rev = s.revision().to_string();
    let (label, _) = s.restore(&rev, (&r[0].rev, &r[0].at), "Thierry").unwrap();
    assert_eq!(label, "retour à « Avant la réunion »");
    assert_eq!(rows(&path)[0].label, "Avant la réunion");
    let rev = s.revision().to_string();
    let same = s.restore(&rev, (&r[0].rev, &r[0].at), "Thierry").unwrap_err();
    assert!(same.0.contains("déjà"), "{same}");
}

#[test]
fn un_etat_abime_ne_remplace_rien() {
    let (_d, path) = temp_doc();
    mine(&path, insert("Un. "));
    let start = rows(&path).pop().unwrap();
    // Une partie de l'état reçu s'abîme sur le disque.
    let recipe: Value = serde_json::from_slice(&std::fs::read(history::dir_for(&path).join("etats").join(format!("{}.json", start.rev))).unwrap()).unwrap();
    let text = recipe.to_string();
    let part = std::fs::read_dir(history::dir_for(&path).join("parties")).unwrap().flatten().map(|e| e.path()).find(|p| text.contains(p.file_stem().unwrap().to_str().unwrap())).unwrap();
    std::fs::write(&part, b"abime").unwrap();
    let before = std::fs::read(&path).unwrap();
    let mut s = Session::open(&path).unwrap();
    let rev = s.revision().to_string();
    let e = s.restore(&rev, (&start.rev, &start.at), "Thierry").unwrap_err();
    assert!(e.0.contains("rien n'a été changé"), "{e}");
    assert_eq!(std::fs::read(&path).unwrap(), before);
    assert!(versions::copy_of(&path, &start.rev, &start.at).is_err());
}

/// Une coupure de courant emporte ce que le disque n'avait pas encore écrit.
#[test]
fn nommer_relit_la_version_et_refait_celle_du_document() {
    let (_d, path) = temp_doc();
    let first = mine(&path, insert("Un. "));
    let last = mine(&path, insert("Deux. "));
    let r = &rows(&path)[0];
    let steps = trail::steps(&path, &r.rev, &r.at);
    let recipe = |rev: &str| history::dir_for(&path).join("etats").join(format!("{rev}.json"));
    for rev in [&first, &last] {
        std::fs::write(recipe(rev), b"{\"v\":1,").unwrap();
    }
    assert!(trail::name(&path, &first, &steps[1].at, "Avant").unwrap_err().0.contains("abîmée"), "perdue : on ne la promet pas");
    trail::name(&path, &last, &steps[0].at, "Après la panne").unwrap();
    assert_eq!(history::state_bytes(&path, &last).unwrap(), std::fs::read(&path).unwrap());
    assert_eq!(rows(&path)[0].name, "Après la panne");
}

#[test]
fn ce_que_word_enregistre_pendant_une_retouche_de_l_agent_reste() {
    let (d, path) = temp_doc();
    let agent = |during: &dyn Fn()| {
        let origin = Origin { source: "agent", author: "Claude", label: "retouche" };
        atelier_docx::edit_file_as(&path, None, &origin, |docx| {
            during();
            apply(docx, &serde_json::from_value::<Op>(insert("Un. ")).unwrap(), true, &sig("Claude"))
        })
    };
    let e = agent(&|| drop(from_word(&path, "2.2 Glace"))).unwrap_err();
    assert!(e.is_conflict(), "{e}");
    let docx = Docx::open(&path).unwrap();
    assert!(docx.document_xml().contains("2.2 Glace") && !docx.document_xml().contains("Un. "));
    assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 1, "pas de fichier temporaire oublié");
    // Réécrit à l'identique (une synchronisation) : la retouche passe.
    let same = || {
        let copy = path.with_extension("copie");
        std::fs::copy(&path, &copy).unwrap();
        std::fs::rename(copy, &path).unwrap();
    };
    agent(&same).unwrap();
    assert!(Docx::open(&path).unwrap().document_xml().contains("Un. "));
}

#[test]
fn un_document_pris_au_milieu_d_un_enregistrement_n_est_pas_une_version() {
    let (_d, path) = temp_doc();
    mine(&path, insert("Un. "));
    let before = rows(&path).len();
    let kept = || std::fs::read_dir(history::dir_for(&path).join("etats")).unwrap().count();
    let states = kept();
    let word = from_word(&path, "2.2 Glace");
    let whole = std::fs::read(&path).unwrap();
    std::fs::write(&path, &whole[..whole.len() / 2]).unwrap();
    history::look(&path).unwrap();
    assert_eq!((rows(&path).len(), kept()), (before, states));
    std::fs::write(&path, &whole).unwrap();
    history::look(&path).unwrap();
    assert_eq!((rows(&path)[0].rev.as_str(), rows(&path).len()), (word.as_str(), before + 1));
}

// --------------------------------------------------------------- la copie

#[test]
fn une_version_s_ouvre_a_cote_sans_rien_ecraser() {
    let (_d, path) = temp_doc();
    let received = std::fs::read(&path).unwrap();
    mine(&path, insert("Un. "));
    let worked = std::fs::read(&path).unwrap();
    let start = rows(&path).pop().unwrap();
    let copy = versions::copy_of(&path, &start.rev, &start.at).unwrap();
    let name = copy.file_name().unwrap().to_str().unwrap().to_string();
    assert!(name.starts_with("Chap_revCK_20") && name.ends_with(".docx") && name.contains('h'), "{name}");
    assert_eq!(std::fs::read(&copy).unwrap(), received);
    assert_eq!(std::fs::read(&path).unwrap(), worked, "le document n'est pas touché");
    assert_eq!(versions::copy_of(&path, &start.rev, &start.at).unwrap(), copy, "la même, reprise");
    // La copie retouchée depuis : une autre, à côté.
    std::fs::write(&copy, &worked).unwrap();
    let other = versions::copy_of(&path, &start.rev, &start.at).unwrap();
    assert_ne!(other, copy);
    assert_eq!(std::fs::read(&other).unwrap(), received);
    assert_eq!(versions::next_version_name(&copy).as_deref(), Some("Chap_revCK_v2.docx"));
}

// ------------------------------------------------- d'où l'on vient, et le ménage

#[test]
fn un_fil_coupe_ou_illisible_ne_perd_que_sa_ligne() {
    let (_d, path) = temp_doc();
    mine(&path, insert("Un. "));
    let log = history::dir_for(&path).join("fil.jsonl");
    let mut text = std::fs::read_to_string(&log).unwrap();
    text.push_str("{\"at\":\"2026-12-23T0");
    std::fs::write(&log, text).unwrap();
    let last = mine(&path, insert("Deux. "));
    let r = rows(&path);
    assert_eq!((r.len(), r[0].rev.as_str(), r[0].steps), (2, last.as_str(), 2));
}

/// L'historique tel que l'écrivait l'Atelier d'avant le panneau : un
/// `<révision>.docx` par état, et tout dans `journal.json`.
#[test]
fn un_historique_d_avant_le_panneau_y_est_verse() {
    let (_d, path) = temp_doc();
    let received = std::fs::read(&path).unwrap();
    let rev0 = on_disk(&path);
    mine(&path, insert("Un. "));
    let one = std::fs::read(&path).unwrap();
    let rev1 = mine(&path, json!({"op": "accept", "id": 101}));
    let dir = history::dir_for(&path);
    // Remonter le temps : rien que le journal et des copies entières.
    std::fs::remove_file(dir.join("fil.jsonl")).unwrap();
    for sub in ["etats", "parties"] {
        std::fs::remove_dir_all(dir.join(sub)).unwrap();
    }
    std::fs::write(dir.join(format!("{rev0}.docx")), &received).unwrap();
    std::fs::write(dir.join(format!("{}.docx", revision_of(&one))), &one).unwrap();
    let mut j: Value = serde_json::from_slice(&std::fs::read(dir.join("journal.json")).unwrap()).unwrap();
    for s in j["undo"].as_array_mut().unwrap() {
        s.as_object_mut().unwrap().remove("logged");
    }
    std::fs::write(dir.join("journal.json"), j.to_string()).unwrap();

    let r = rows(&path);
    assert_eq!(kinds(&r), ["travail", "dehors"], "{r:?}");
    assert_eq!((r[1].rev.as_str(), r[1].hands[0].author.as_str()), (rev0.as_str(), "Christophe"));
    assert_eq!(history::state_bytes(&path, &rev0).unwrap(), received);
    assert_eq!(history::base_bytes(&path, &rev0).unwrap(), received);
    // La suite s'enregistre comme si de rien n'était, et ⌘Z marche encore.
    let mut s = Session::open(&path).unwrap();
    let rev = s.revision().to_string();
    assert_eq!(rev, rev1);
    s.undo(&rev, false).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), one);
    assert_eq!(rows(&path)[1].rev, rev0);
}

/// Le ménage passe sur tous les historiques : ses essais attendent leur tour.
fn tidying() -> MutexGuard<'static, ()> {
    static TURN: Mutex<()> = Mutex::new(());
    TURN.lock().unwrap_or_else(|e| e.into_inner())
}

/// Tout l'historique recule de trente et un jours, et il n'y a plus rien à annuler.
fn a_month_later(path: &Path) {
    let dir = history::dir_for(path);
    let log = std::fs::read_to_string(dir.join("fil.jsonl")).unwrap();
    let old: String = log.lines().map(|l| {
        let mut m: Value = serde_json::from_str(l).unwrap();
        let at = chrono::DateTime::parse_from_rfc3339(m["at"].as_str().unwrap()).unwrap() - chrono::Duration::days(31);
        m["at"] = json!(at.format("%Y-%m-%dT%H:%M:%SZ").to_string());
        format!("{m}\n")
    }).collect();
    std::fs::write(dir.join("fil.jsonl"), old).unwrap();
    let mut j: Value = serde_json::from_slice(&std::fs::read(dir.join("journal.json")).unwrap()).unwrap();
    j["undo"] = json!([]);
    std::fs::write(dir.join("journal.json"), j.to_string()).unwrap();
}

#[test]
fn le_menage_replie_le_detail_et_garde_chaque_version() {
    let _turn = tidying();
    let (_d, path) = temp_doc();
    let received = on_disk(&path);
    mine(&path, insert("Un. "));
    let middle = mine(&path, insert("Deux. "));
    let last = mine(&path, insert("Trois. "));
    let word = from_word(&path, "2.2 Glace");
    Session::open(&path).unwrap().sync().unwrap();
    a_month_later(&path);
    trail::tidy_all();
    let r = rows(&path);
    assert_eq!(kinds(&r), ["dehors", "travail", "dehors"]);
    assert_eq!((r[1].rev.as_str(), r[1].steps, r[1].counts["retouche"]), (last.as_str(), 0, 3), "le compte reste, le détail non");
    for rev in [&received, &last, &word] {
        assert!(history::keeps(&path, rev), "{rev}");
    }
    assert!(!history::keeps(&path, &middle));
    // Revenir à une version repliée marche comme avant.
    let mut s = Session::open(&path).unwrap();
    let rev = s.revision().to_string();
    s.restore(&rev, (&r[1].rev, &r[1].at), "Thierry").unwrap();
    assert_eq!(on_disk(&path), last);
}

#[test]
fn une_version_dont_le_dernier_etat_manque_garde_ceux_qui_restent() {
    let _turn = tidying();
    let (_d, path) = temp_doc();
    mine(&path, insert("Un. "));
    let middle = mine(&path, insert("Deux. "));
    let last = mine(&path, insert("Trois. "));
    std::fs::remove_file(history::dir_for(&path).join("etats").join(format!("{last}.json"))).unwrap();
    from_word(&path, "2.2 Glace");
    Session::open(&path).unwrap().sync().unwrap();
    a_month_later(&path);
    trail::tidy_all();
    let r = rows(&path);
    assert_eq!((r.len(), r[1].rev.as_str(), r[1].steps), (3, middle.as_str(), 2), "{r:?}");
    assert!(history::state_bytes(&path, &middle).is_ok());
}

#[test]
fn des_enregistrements_de_word_a_la_suite_font_une_version() {
    let _turn = tidying();
    let (_d, path) = temp_doc();
    let mut s = Session::open(&path).unwrap();
    let mine = mine(&path, insert("Un. "));
    let mut saved = Vec::new();
    for _ in 0..3 {
        saved.push(from_word(&path, "2.2 Fraction de glace bis"));
        s.sync().unwrap();
    }
    let r = rows(&path);
    assert_eq!(kinds(&r), ["dehors", "travail", "dehors"], "{r:?}");
    assert_eq!((r[0].rev.as_str(), r[0].from.as_str(), r[0].steps), (saved[2].as_str(), mine.as_str(), 3));
    assert_eq!((r[0].changes, r[0].comments), (r[2].changes, r[2].comments), "ce que porte le dernier");
    let each: Vec<String> = trail::steps(&path, &r[0].rev, &r[0].at).into_iter().map(|m| m.rev).collect();
    assert_eq!(each, [saved[2].as_str(), &saved[1], &saved[0]]);
    // Nommer l'un d'eux le détache des suivants.
    trail::name(&path, &saved[0], "", "Avant la relecture").unwrap();
    let r = rows(&path);
    assert_eq!(r.iter().map(|r| (r.rev.as_str(), r.name.as_str())).take(2).collect::<Vec<_>>(), [(saved[2].as_str(), ""), (saved[0].as_str(), "Avant la relecture")]);

    a_month_later(&path);
    trail::name(&path, &saved[0], "", "").unwrap();
    trail::tidy_all();
    let folded = &rows(&path)[0];
    assert_eq!((folded.kind, folded.rev.as_str(), folded.from.as_str(), folded.steps), ("dehors", saved[2].as_str(), mine.as_str(), 0));
    assert_eq!((folded.label.as_str(), folded.changes, folded.comments), (r[0].label.as_str(), r[0].changes, r[0].comments));
    assert!(!history::keeps(&path, &saved[1]) && history::keeps(&path, &saved[2]));
}
