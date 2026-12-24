//! Les légendes et leurs numéros (Thierry, 2026-12-23 : « les légendes des
//! images et tableaux cest gérer comme dans wordcraft? »). Un geste qui ajoute,
//! déplace ou retire une légende renumérote les autres, et les renvois qui les
//! citent suivent.

mod common;
use atelier_docx::Docx;
use atelier_docx::check::problems;
use atelier_docx::session::{Session, apply_delta};
use common::pose::{both_ways, changes, play, styled, text, texts};
use common::{build, entries, package_with, sig, with_body_and};
use serde_json::{Value, json};

const NS: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main""#;

fn run(t: &str) -> String {
    format!(r#"<w:r><w:t xml:space="preserve">{t}</w:t></w:r>"#)
}

/// Un champ comme Word l'écrit, qui montre `shown`.
fn field(code: &str, shown: &str) -> String {
    let mark = |kind: &str| format!(r#"<w:r><w:fldChar w:fldCharType="{kind}"/></w:r>"#);
    format!(r#"{}<w:r><w:instrText xml:space="preserve"> {code} </w:instrText></w:r>{}{}{}"#, mark("begin"), mark("separate"), run(shown), mark("end"))
}

/// `inner` tenu par le signet `_Ref{n}`.
fn marked(n: u32, inner: &str) -> String {
    format!(r#"<w:bookmarkStart w:id="{}" w:name="_Ref{n}"/>{inner}<w:bookmarkEnd w:id="{}"/>"#, 500 + n, 500 + n)
}

fn para(inner: &str) -> String {
    format!("<w:p>{inner}</w:p>")
}

/// « Figure `shown`. `said` », le signet `_Ref{n}` autour de « Figure n ».
fn caption(n: u32, shown: &str, said: &str) -> String {
    let head = marked(n, &(run("Figure ") + &field(r"SEQ Figure \* ARABIC", shown)));
    format!(r#"<w:p><w:pPr><w:pStyle w:val="Lgende"/></w:pPr>{head}{}</w:p>"#, run(&format!(". {said}")))
}

/// Un renvoi à `_Ref{n}`, qui montre `shown`.
fn cite(n: u32, shown: &str) -> String {
    field(&format!(r"REF _Ref{n} \h"), shown)
}

/// L'image de la fixture, seule dans son paragraphe.
fn figure() -> String {
    let (_, data) = entries(&build("christophe")).into_iter().find(|(n, _)| n == "word/document.xml").unwrap();
    let d = String::from_utf8(data).unwrap();
    let at = d.find("<w:drawing").unwrap();
    let from = d[..at].rfind("<w:r>").unwrap();
    para(&d[from..at + d[at..].find("</w:r>").unwrap() + 6])
}

/// Trois figures légendées, citées dans le texte et dans une note : p0 le texte,
/// puis chaque figure et sa légende, puis « Fin. » et l'appel de la note.
fn three() -> Docx {
    let note = format!(r#"<w:footnotes {NS}><w:footnote w:id="1"><w:p>{}{}{}</w:p></w:footnote></w:footnotes>"#, run("Comme la "), cite(3, "Figure 3"), run("."));
    let mut body = vec![para(&[run("Voir "), cite(1, "Figure 1"), run(", "), cite(2, "Figure 2"), run(" et "), cite(3, "Figure 3"), run(".")].concat())];
    for (n, said) in [(1, "Un."), (2, "Deux."), (3, "Trois.")] {
        body.extend([figure(), caption(n, &n.to_string(), said)]);
    }
    body.push(para(&(run("Fin.") + r#"<w:r><w:footnoteReference w:id="1"/></w:r>"#)));
    with_body_and(&body, &[("word/footnotes.xml", &note)])
}

/// Les textes du corps sans les images, puis celui de la note.
fn said(d: &mut Docx) -> Vec<String> {
    let note = d.model().unwrap().notes.iter().map(|n| n.paragraphs[0].text.clone()).collect::<Vec<_>>();
    texts(d).into_iter().filter(|t| t != "▣").chain(note).collect()
}

/// Ce que montre chaque paragraphe de `rest` une fois retirée une première
/// « Figure 1 » : tout est recompté.
fn recounted(rest: &[String], parts: &[(&str, &str)]) -> (Docx, Vec<String>) {
    let mut body = vec![caption(1, "1", "Partante.")];
    body.extend_from_slice(rest);
    let mut d = with_body_and(&body, parts);
    let before = problems(&mut d).unwrap();
    play(&mut d, json!({"op": "delete_range", "paragraph": "p0", "start": 0, "to": "p1", "end": 0}), false, "Thierry");
    assert_eq!(problems(&mut d).unwrap(), before);
    let now = texts(&mut d);
    (d, now)
}

/// Un paragraphe qui ne montre qu'un champ.
fn only(code: &str, shown: &str) -> String {
    para(&field(code, shown))
}

#[test]
fn une_figure_deplacee_renumerote_les_legendes_et_les_renvois() {
    let [(mut plain, _), (mut tracked, _)] = both_ways(&three(), &json!({"op": "move_figure", "paragraph": "p5", "to": "p1"}));
    assert_eq!(said(&mut plain), ["Voir Figure 2, Figure 3 et Figure 1.", "Figure 1. Trois.", "Figure 2. Un.", "Figure 3. Deux.", "Fin.1", "Comme la Figure 1."]);
    // En suivi, l'ancienne place garde son numéro, barré, et ne compte plus ; les
    // numéros qui suivent ne sont le suivi de personne.
    assert_eq!(said(&mut tracked), ["Voir Figure 2, Figure 3 et Figure 1.", "Figure 1. Trois.", "Figure 2. Un.", "Figure 3. Deux.", "", "", "Fin.1", "Comme la Figure 1."]);
    assert_eq!(changes(&mut tracked).len(), 4);
}

#[test]
fn une_legende_retiree_laisse_sa_place_aux_suivantes() {
    // p1 et p2 : la première figure et sa légende.
    let erase = json!({"op": "delete_range", "paragraph": "p1", "start": 0, "to": "p3", "end": 0});
    let [(mut plain, _), (mut tracked, _)] = both_ways(&three(), &erase);
    // Le renvoi à la figure partie garde ce qu'il disait.
    let now = ["Voir Figure 1, Figure 1 et Figure 2.", "Figure 1. Deux.", "Figure 2. Trois.", "Fin.1", "Comme la Figure 2."];
    assert_eq!(said(&mut plain), now);
    assert_eq!(said(&mut tracked).into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>(), now);
}

/// Les règles que wordcraft a mesurées dans Word.
#[test]
fn chaque_champ_compte_comme_dans_word() {
    let plain = || only(r"SEQ Figure \* ARABIC", "9");
    let (_, now) = recounted(
        &[
            plain(),
            only(r"SEQ Tableau \* ARABIC", "9"),
            only(r"SEQ figure \* roman", "9"),
            only(r"SEQ Figure \* ROMAN \* MERGEFORMAT", "9"),
            only(r"SEQ Figure \* alphabetic", "9"),
            only(r"SEQ Figure \c", "9"),
            only(r"SEQ Figure \r 10", "9"),
            plain(),
            // Un second mot vise un signet : le numéro d'un autre, on n'y touche pas.
            only("SEQ Figure _Ref7", "9"),
            only("SEQ Tableau", "9"),
            only("SEQ Figure", "9"),
        ],
        &[],
    );
    assert_eq!(now, ["1", "1", "ii", "III", "d", "4", "10", "11", "9", "2", "12"]);
}

#[test]
fn un_numero_cache_barre_ou_verrouille_garde_ses_regles() {
    let locked = only("SEQ Figure", "9").replacen(r#"w:fldCharType="begin""#, r#"w:fldCharType="begin" w:fldLock="1""#, 1);
    let struck = r#"<w:p><w:del w:id="900" w:author="Marie Roy" w:date="2026-10-01T10:00:00Z"><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:delInstrText> SEQ Figure </w:delInstrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:delText>7</w:delText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:del></w:p>"#.to_string();
    let simple = r#"<w:p><w:fldSimple w:instr=" SEQ Figure "><w:r><w:rPr><w:b/></w:rPr><w:t>9</w:t></w:r></w:fldSimple></w:p>"#.to_string();
    let (mut d, now) = recounted(&[only("SEQ Figure", "9"), locked, only(r"SEQ Figure \h", "9"), struck, simple, only("SEQ Figure", "9")], &[]);
    // Verrouillé : il garde 9 et compte pour 2 ; caché : il compte pour 3.
    assert_eq!(now, ["1", "9", "", "", "4", "5"]);
    let src = d.document_xml();
    assert!(src.contains("<w:delText>7</w:delText>"), "un numéro barré reste ce qu'il était");
    assert!(src.contains(r#"<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">4</w:t>"#), "le numéro garde son allure");
    assert_eq!(changes(&mut d).len(), 1);
}

#[test]
fn les_numeros_par_chapitre_repartent_a_chaque_titre() {
    let list = format!(r#"<w:numbering {NS}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>"#);
    let title = |t: &str, level: u8| styled(t, &format!(r#"<w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="1"/></w:numPr><w:outlineLvl w:val="{level}"/>"#));
    let by_chapter = |level: u8| para(&(field(&format!(r"STYLEREF {level} \s"), "0") + &run("-") + &field(&format!(r"SEQ Figure \* ARABIC \s {level}"), "0")));
    let body = [title("Un", 0), by_chapter(1), by_chapter(1), title("Un un", 1), by_chapter(1), title("Deux", 0), by_chapter(1), title("Deux un", 1), by_chapter(1), by_chapter(2)];
    let (d, now) = recounted(&body, &[("word/numbering.xml", &list)]);
    assert_eq!(now, ["Un", "1-1", "1-2", "Un un", "1-3", "Deux", "2-1", "Deux un", "2-2", "2.1-1"]);

    // Un titre qui part renumérote aussi, sans qu'aucune légende ne bouge.
    let mut d = d;
    play(&mut d, json!({"op": "delete_range", "paragraph": "p5", "start": 0, "to": "p6", "end": 0}), false, "Thierry");
    assert_eq!(texts(&mut d), ["Un", "1-1", "1-2", "Un un", "1-3", "1-4", "Deux un", "1-5", "1.2-1"]);
}

#[test]
fn un_numero_perime_attend_qu_un_geste_le_concerne() {
    let mut d = with_body_and(&[text("Du texte."), caption(1, "7", "Un."), caption(2, "9", "Deux."), para(&cite(2, "Figure 3")), text("Fin.")], &[]);
    let stale = ["Figure 7. Un.", "Figure 9. Deux.", "Figure 3"];
    play(&mut d, json!({"op": "insert", "paragraph": "p0", "at": 9, "with": " Encore."}), true, "Thierry");
    play(&mut d, json!({"op": "delete_range", "paragraph": "p1", "start": 12, "to": "p1", "end": 13}), false, "Thierry");
    assert_eq!(texts(&mut d)[2..4], stale[1..]);
    // Une légende de moins : la suite entière se recompte.
    play(&mut d, json!({"op": "delete_range", "paragraph": "p1", "start": 0, "to": "p2", "end": 0}), false, "Thierry");
    assert_eq!(texts(&mut d), ["Du texte. Encore.", "Figure 1. Deux.", "Figure 1", "Fin."]);
}

#[test]
fn une_zone_de_texte_compte_la_ou_elle_est_ancree() {
    let inside = only("SEQ Figure", "9");
    let zone = format!(
        r#"<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wp:extent cx="900000" cy="300000"/><wp:docPr id="7" name="Zone"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:txbx><w:txbxContent>{inside}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:rect><v:textbox><w:txbxContent>{inside}</w:txbxContent></v:textbox></v:rect></w:pict></mc:Fallback></mc:AlternateContent></w:r>{}</w:p>"#,
        field("SEQ Figure", "9"),
    );
    let (mut d, now) = recounted(&[only("SEQ Figure", "9"), zone, only("SEQ Figure", "9")], &[]);
    assert_eq!((now[0].as_str(), now[1].trim_start_matches('▣'), now[2].as_str()), ("1", "3", "4"));
    // La copie de secours ne compte pas une seconde fois, et dit la même chose.
    assert_eq!(d.document_xml().matches(r#"<w:t xml:space="preserve">2</w:t>"#).count(), 2);
}

/// Dans un lot, chaque étape vise le texte d'avant lui : les numéros ne bougent
/// qu'à la fin, même quand « 10 » perd un chiffre en route.
#[test]
fn en_lot_les_numeros_suivent_a_la_fin() {
    let mut body: Vec<String> = (1..=11).map(|n| caption(n, &n.to_string(), "Vue.")).collect();
    body.push(para(&(run("Voir ") + &cite(10, "Figure 10") + &run(" ici."))));
    let start = with_body_and(&body, &[]);
    let add = |k: usize, at: usize, with: &str| json!({"op": "insert", "paragraph": format!("id:0000A0{k:02X}"), "at": at, "with": with});
    let few = vec![json!({"op": "delete_range", "paragraph": "p0", "start": 0, "to": "p1", "end": 0}), add(11, 19, " Puis.")];
    // Quatre retouches ou plus : le lot les joue sur des extraits du document.
    let many = [few.clone(), vec![add(11, 14, " a"), add(9, 14, " du nord"), add(10, 14, " du sud"), add(11, 0, "Et ")]].concat();
    for (ops, ends) in [(few, ["Figure 9. Vue.", "Figure 10. Vue.", "Voir Figure 9 ici. Puis."]), (many, ["Figure 9. Vue du nord.", "Figure 10. Vue du sud.", "Et Voir Figure 9 a ici. Puis."])] {
        for tracked in [false, true] {
            let mut d = start.clone();
            play(&mut d, json!({"op": "batch", "ops": ops}), tracked, "Thierry");
            let now = texts(&mut d);
            assert_eq!(now[now.len() - 3..], ends, "suivi : {tracked}");
        }
    }
}

/// Ce que le panneau sait d'un paragraphe : sa légende, ce que ses renvois
/// visent, et les signets que d'autres citent.
fn known(p: &Value) -> Value {
    let refers: Vec<&Value> = p["segments"].as_array().unwrap().iter().filter_map(|s| s.get("refers")).collect();
    json!([p["legend"], refers, p.get("anchors").cloned().unwrap_or(json!([]))])
}

#[test]
fn le_modele_dit_les_legendes_et_ce_qui_les_cite() {
    let legend = |kind: &str, label: &str, number: &str, at: usize, text: usize| json!({"kind": kind, "label": label, "number": number, "at": at, "text": text});
    let auto = |mut l: Value| {
        l["auto"] = json!(true);
        l
    };
    let m = serde_json::to_value(three().model().unwrap()).unwrap();
    assert_eq!(known(&m["paragraphs"][0]), json!([null, ["_Ref1", "_Ref2", "_Ref3"], []]));
    assert_eq!(known(&m["paragraphs"][1]), json!([null, [], []]));
    assert_eq!(known(&m["paragraphs"][4]), json!([auto(legend("figure", "Figure", "2", 7, 10)), [], ["_Ref2"]]));
    assert_eq!(known(&m["notes"][0]["paragraphs"][0]), json!([null, ["_Ref3"], []]));

    // Un signet posé devant le paragraphe est à lui ; ceux que rien ne cite ne
    // disent rien.
    let equation = r#"<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r></m:oMath>"#;
    let body = [
        text("Figure 1. Tapée à la main"),
        marked(7, ""),
        styled("Carte 3. Le bassin", r#"<w:pStyle w:val="Lgende"/>"#),
        para(&marked(8, &run("Figure 4 montre que tout fond."))),
        para(&(equation.to_string() + &run("\u{a0}(3)"))),
        para(&(run("Voir ") + &cite(7, "Carte 3") + r#"<w:hyperlink w:anchor="_ref9"><w:r><w:t>plus loin</w:t></w:r></w:hyperlink>"#)),
        para(&marked(9, &run("Plus loin."))),
    ];
    let m = serde_json::to_value(with_body_and(&body, &[]).model().unwrap()).unwrap();
    let all: Vec<Value> = m["paragraphs"].as_array().unwrap().iter().map(known).collect();
    assert_eq!(all[0], json!([legend("figure", "Figure", "1", 7, 10), [], []]));
    assert_eq!(all[1], json!([legend("other", "Carte", "3", 6, 9), [], ["_Ref7"]]));
    assert_eq!(all[2], json!([null, [], []]));
    assert_eq!(all[3][0]["kind"], json!("equation"));
    assert_eq!((&all[3][0]["label"], &all[3][0]["number"]), (&json!(""), &json!("3")));
    assert_eq!(all[4], json!([null, ["_Ref7"], []]));
    assert_eq!(all[5], json!([null, [], ["_Ref9"]]));
}

/// Une figure retirée ou déplacée change un chiffre dans cent paragraphes : le
/// panneau reçoit ceux-là, et pas ce qu'il y a entre eux.
#[test]
fn un_geste_ne_renvoie_que_les_numeros_qui_changent() {
    let long = "La neige ancienne fond avant la neige fraîche, et la glace qui paraît dessous fond plus vite encore. ".repeat(8);
    let mut body = Vec::new();
    for n in 1..=60 {
        body.extend([figure(), caption(n, &n.to_string(), "Vue."), text(&long), para(&(run("Voir ") + &cite(n, &format!("Figure {n}")) + &run(".")))]);
    }
    let mut named = with_body_and(&body, &[]);
    // Sans `w14:paraId`, les paragraphes se reconnaissent à leur texte.
    let bare: String = named.document_xml().split(r#" w14:paraId=""#).enumerate().map(|(i, x)| if i == 0 { x } else { x.split_once('"').unwrap().1 }).collect();
    let bare = package_with("christophe", &[("word/document.xml", &bare)]);
    let with_ids = named.to_bytes().unwrap();
    for (bytes, tracked) in [(&with_ids, false), (&with_ids, true), (&bare, false)] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("these.docx");
        std::fs::write(&path, bytes).unwrap();
        let mut s = Session::open(&path).unwrap();
        let mut shown = serde_json::to_value(s.model()).unwrap();
        shown["revision"] = json!(s.revision());
        let whole = serde_json::to_vec(&shown).unwrap().len();
        for g in [
            json!({"op": "delete_range", "paragraph": "p4", "start": 0, "to": "p6", "end": 0}),
            json!({"op": "move_figure", "paragraph": "p0", "to": "p20"}),
            json!({"op": "insert", "paragraph": "p2", "at": 3, "with": "abc"}),
        ] {
            let rev = s.revision().to_string();
            let a = s.apply(Some(&rev), &g, tracked, &sig("Thierry")).unwrap_or_else(|e| panic!("{g} : {e}"));
            shown = apply_delta(&shown, &a.delta).unwrap_or_else(|| panic!("{g} : delta inapplicable"));
            let mut full = serde_json::to_value(s.model()).unwrap();
            full["revision"] = json!(s.revision());
            assert_eq!(shown, full, "{g} : delta ≠ modèle complet");
            let sent = serde_json::to_vec(&a.delta).unwrap().len();
            assert!(sent * 3 < whole, "{g}, suivi {tracked} : {sent} octets renvoyés sur {whole}");
        }
    }
}
