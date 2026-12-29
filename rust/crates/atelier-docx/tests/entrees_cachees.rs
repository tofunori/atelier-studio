//! Les listes des figures faites d'entrées cachées, un champ `TC` au bout de
//! chaque légende : c'est ainsi que les gabarits de thèse donnent un titre court
//! à une figure. Une légende neuve doit y entrer, et leurs numéros rester justes.

mod common;
use atelier_docx::Docx;
use atelier_docx::check::problems;
use common::legende::*;
use common::pose::*;
use common::*;
use serde_json::{Value, json};

fn code(t: &str) -> String {
    format!(r#"<w:r><w:instrText xml:space="preserve">{t}</w:instrText></w:r>"#)
}

fn mark(kind: &str) -> String {
    format!(r#"<w:r><w:fldChar w:fldCharType="{kind}"/></w:r>"#)
}

/// L'entrée cachée d'une figure telle que Word l'écrit : tout y est du code,
/// même le numéro que montre le champ qu'elle contient (`told`).
fn hidden(n: u32, told: &str, title: &str) -> String {
    let number = [mark("begin"), code(r" SEQ Figure \c "), mark("separate"), told.to_string(), mark("end")].concat();
    let toc = |t: &str| format!(r#"<w:bookmarkStart w:id="{0}" w:name="_Toc10000{n}"/>{t}<w:bookmarkEnd w:id="{0}"/>"#, 700 + n);
    [mark("begin"), code(r#" TC ""#), toc(&[code("Figure 2."), number, r#"<w:r><w:tab/></w:r>"#.into(), code(title)].concat()), code(r#"" \f F \l 5 "#), mark("end")].concat()
}

/// « Figure 2.`n` », une tabulation, `said`, puis son entrée cachée.
fn listed(n: u32, said: &str, title: &str) -> String {
    let head = marked(n, &(run("Figure 2.") + &field(r"SEQ Figure \* ARABIC", &n.to_string())));
    format!(r#"<w:p><w:pPr><w:pStyle w:val="Lgende"/></w:pPr>{head}<w:r><w:tab/></w:r>{}{}</w:p>"#, run(said), hidden(n, &code(&n.to_string()), title))
}

/// Le code de chaque entrée cachée du corps, celui des champs qu'elle contient et
/// ce qu'ils montrent compris, comme Word les lit.
fn entries_of(d: &Docx) -> Vec<String> {
    let xml = d.document_xml().to_string();
    let doc = roxmltree::Document::parse(&xml).unwrap();
    let (mut out, mut depth, mut own): (Vec<String>, i32, String) = Default::default();
    for n in doc.descendants().filter(|n| n.is_element()) {
        match n.tag_name().name() {
            "fldChar" => match n.attributes().find(|a| a.name() == "fldCharType").unwrap().value() {
                "begin" => (depth += 1, own.push('{')).0,
                "separate" => own.push('|'),
                _ => {
                    depth -= 1;
                    own.push('}');
                    if depth == 0 {
                        out.push(std::mem::take(&mut own));
                    }
                }
            },
            "instrText" | "t" if depth > 0 => own.push_str(n.text().unwrap_or_default()),
            "tab" if depth > 0 => own.push('\t'),
            _ => {}
        }
    }
    out.retain(|e| e.starts_with("{ TC "));
    out
}

fn entry(n: u32, title: &str) -> String {
    format!("{{ TC \"Figure 2.{{ SEQ Figure \\c |{n}}}\t{title}\" \\f F \\l 5 }}")
}

fn two() -> Vec<String> {
    vec![figure(), listed(1, "Un glacier, vu du nord.", "Un glacier"), figure(), listed(2, "Deux glaciers, vus du sud.", "Deux glaciers"), text("Fin.")]
}

/// Une image sans légende devant les deux autres.
fn new_first() -> Docx {
    let mut body = vec![text("Avant."), figure()];
    body.extend(two());
    with_body(&body)
}

fn caption_it(d: &mut Docx, p: &str, tracked: bool) -> Value {
    play(d, json!({"op": "insert_caption", "paragraph": p}), tracked, "Thierry")
}

#[test]
fn le_numero_d_une_entree_cachee_suit_sans_se_doubler() {
    let mut d = new_first();
    caption_it(&mut d, "p1", false);
    assert_eq!(said(&mut d)[1..5], ["Figure 2.1\u{a0}: ", "Figure 2.2\tUn glacier, vu du nord.", "Figure 2.3\tDeux glaciers, vus du sud.", "Fin."]);
    assert_eq!(entries_of(&d), [entry(1, ""), entry(2, "Un glacier"), entry(3, "Deux glaciers")]);
}

/// Écrit `t` à la fin du paragraphe `p`, comme on tape.
fn write(d: &mut Docx, p: &str, t: &str, tracked: bool) {
    let at = d.model().unwrap().paragraphs.iter().find(|x| x.id == p).unwrap().text.chars().count();
    play(d, json!({"op": "insert", "paragraph": p, "at": at, "with": t}), tracked, "Thierry");
}

#[test]
fn une_legende_neuve_entre_dans_la_liste_et_son_titre_suit() {
    for tracked in [false, true] {
        let mut d = new_first();
        caption_it(&mut d, "p1", tracked);
        for (typed, title) in [("La zone", "La zone"), (" d'étude.", "La zone d'étude"), (" Vue en juin.", "La zone d'étude")] {
            write(&mut d, "p2", typed, tracked);
            assert_eq!(entries_of(&d), [entry(1, title), entry(2, "Un glacier"), entry(3, "Deux glaciers")], "{typed}, suivi : {tracked}");
        }
        assert_eq!(said(&mut d)[1], "Figure 2.1\u{a0}: La zone d'étude. Vue en juin.");
        assert_eq!(problems(&mut d).unwrap(), problems(&mut new_first()).unwrap());
        if tracked {
            let mut no = d.clone();
            play(&mut no, json!({"op": "reject_all"}), true, "Marie Roy");
            assert_eq!(entries_of(&no), [entry(1, "Un glacier"), entry(2, "Deux glaciers")]);
        }
        play(&mut d, json!({"op": "accept_all"}), true, "Marie Roy");
        assert_eq!(entries_of(&d)[0], entry(1, "La zone d'étude"));
    }
    // Dite d'un trait.
    for (mut d, _) in both_ways(&with_body(&[vec![text("Avant."), para(&image()).replacen("<w:p>", "<w:p><w:pPr><w:keepNext/></w:pPr>", 1)], two()].concat()), &json!({"op": "insert_caption", "paragraph": "p1", "text": "Albédo du Fig. 2 : juin. Suite."})) {
        assert_eq!(entries_of(&d)[0], entry(1, "Albédo du Fig. 2 : juin"));
        assert!(d.model().is_ok());
    }
}

#[test]
fn entree_au_bout_d_une_legende_laisse_l_entree_chez_elle() {
    for tracked in [false, true] {
        let mut d = with_body(&two());
        let at = d.model().unwrap().paragraphs[1].text.chars().count();
        play(&mut d, json!({"op": "split", "paragraph": "p1", "at": at}), tracked, "Thierry");
        write(&mut d, "p2", "Un paragraphe.", tracked);
        let xml = d.document_xml();
        assert!(xml.find("TC \"").unwrap() < xml.find("Un paragraphe.").unwrap(), "{xml}");
        let first = xml[..xml.find("TC \"").unwrap()].matches("<w:p>").count() + xml[..xml.find("TC \"").unwrap()].matches("<w:p ").count();
        assert_eq!(first, 2, "elle reste au bout de sa légende, suivi : {tracked}");
        // Devant la légende, elle la suit ; au milieu, elle reste avec le numéro.
        let mut d = with_body(&[figure(), listed(1, "Un glacier. Vu du nord.", "Un glacier"), text("Fin.")]);
        play(&mut d, json!({"op": "split", "paragraph": "p1", "at": 0}), tracked, "Thierry");
        play(&mut d, json!({"op": "split", "paragraph": "p2", "at": 13}), tracked, "Thierry");
        assert_eq!(texts(&mut d), ["▣", "", "Figure 2.1\tUn", " glacier. Vu du nord.", "Fin."]);
        let xml = d.document_xml();
        let at = |t: &str| xml.find(t).unwrap();
        assert!(at("TC \"") > at("SEQ Figure") && at("TC \"") < at(" glacier. Vu"), "suivi : {tracked} : {xml}");
        assert_eq!(entries_of(&d), [entry(1, "Un")]);
    }
}

#[test]
fn le_titre_que_l_auteur_a_ecrit_reste_le_sien() {
    // « Un glacier » n'est pas le début que dirait la légende : il est à l'auteur.
    let mut d = with_body(&two());
    write(&mut d, "p1", " Et plus.", false);
    assert_eq!(entries_of(&d)[0], entry(1, "Un glacier"));
    // Tiré de sa première phrase, ou de ce qui précède ses deux-points, il suit.
    for (said, title, find, with, now) in [
        ("Un glacier vu du nord. En juin.", "Un glacier vu du nord", "nord", "sud", "Un glacier vu du sud"),
        ("Un glacier : vu du nord.", "Un glacier", "glacier", "névé", "Un névé"),
        ("Un glacier vu du nord.", "Un glacier vu du nord.", "nord", "sud", "Un glacier vu du sud."),
        ("Un glacier vu du nord.", "Mon titre", "nord", "sud", "Mon titre"),
    ] {
        let mut d = with_body(&[figure(), listed(1, said, title), text("Fin.")]);
        play(&mut d, json!({"op": "replace", "find": find, "with": with, "occurrence": 1}), false, "Thierry");
        assert_eq!(entries_of(&d), [entry(1, now)], "{said}");
    }
}

#[test]
fn elle_change_de_liste_avec_son_mot() {
    let plate = listed(1, "Des aires.", "Des aires").replace("Figure", "Tableau").replace(r"\f F", r"\f T").replace("_Ref1", "_Ref9").replace("_Toc100001", "_Toc100009").replace("501", "509").replace("701", "709");
    let mut d = with_body(&[vec![plate, table(&["a"], 2000)], two()].concat());
    play(&mut d, json!({"op": "caption_label", "paragraph": "p3", "label": "Tableau"}), false, "Thierry");
    let of = |label: &str, n: u32, title: &str, list: &str| entry(n, title).replace("Figure", label).replace(r"\f F", &format!(r"\f {list}"));
    assert_eq!(entries_of(&d), [of("Tableau", 1, "Des aires", "T"), of("Tableau", 2, "Un glacier", "T"), entry(1, "Deux glaciers")]);
}

#[test]
fn sans_liste_d_entrees_cachees_rien_ne_s_ajoute() {
    let mut d = three();
    play(&mut d, json!({"op": "delete_range", "paragraph": "p0", "start": 0, "to": "p0", "end": 1}), false, "Thierry");
    assert!(entries_of(&d).is_empty());
}
