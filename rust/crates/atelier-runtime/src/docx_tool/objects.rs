//! Ce que l'agent pose dans le texte : une note, une figure, un tableau, et leur
//! légende. Elle porte le numéro que le document tient, jamais des chiffres tapés.

use super::refs::{self, Written};
use super::{author_for, figure_bytes, figure_index, str_arg, usize_arg};
use atelier_docx::caption_edit::{Ask, Side};
use atelier_docx::history::Origin;
use atelier_docx::ops::{self, Op};
use atelier_docx::picture::Picture;
use atelier_docx::place::Place;
use atelier_docx::{Docx, DocxError, Signature};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Arc;

/// Les actions qui passent par ici.
pub(super) const ACTIONS: [&str; 4] = ["insert_note", "insert_figure", "insert_table", "caption"];

/// Cellules d'un tableau posé en un appel.
const MOST_CELLS: usize = 600;

type Job<'a> = Box<dyn FnOnce(&mut Docx) -> atelier_docx::Result<Value> + 'a>;

/// Pose l'objet en suivi. Rend ce qui est posé, et la révision du fichier.
pub(super) fn put(project_root: &str, path: &Path, provider: &str, action: &str, req: &Value, sig: &Signature) -> Result<(Value, String), String> {
    let text = |k: &str| str_arg(req, k).map(str::to_string);
    let (label, job): (&'static str, Job) = match action {
        "insert_note" => {
            let (spot, text) = (Spot::in_text(req, "l'appel de note")?, text("text").unwrap_or_default());
            ("note", Box::new(move |d| {
                let (paragraph, at) = spot.of(d)?;
                let mut new = refs::play(d, Op::InsertNote { paragraph: paragraph.clone(), at, text, endnote: false }, sig)?;
                new["paragraph"] = json!(paragraph);
                Ok(new)
            }))
        }
        "insert_figure" => {
            let file = str_arg(req, "figure").ok_or("figure manquant : chemin de l'image dans le projet")?;
            let spot = Spot::read(req, "la figure")?;
            let bytes = Arc::new(figure_bytes(project_root, file, atelier_pdf::tool::locate_tool().as_deref())?);
            let picture = Picture { path: file.to_string(), alt: text("text").unwrap_or_default(), bytes: Some(bytes), ..Picture::default() };
            let caption = text("caption");
            ("image", Box::new(move |d| {
                let caption = caption.map(|text| Written::fresh(d, &text, true)).transpose()?;
                let (paragraph, at) = spot.of(d)?;
                let place = if at == END { Place::Own } else { Place::Line };
                let new = ops::apply(d, &Op::InsertImage { paragraph, at, place, picture }, true, sig)?;
                let index = new["index"].as_u64().map(|k| k as usize);
                captioned(d, new, index, caption, sig)
            }))
        }
        "insert_table" => {
            let after = text("after").ok_or("after manquant : le paragraphe après lequel poser le tableau (p12)")?;
            let (rows, caption) = (rows(req)?, text("caption"));
            ("tableau", Box::new(move |d| {
                let caption = caption.map(|text| Written::fresh(d, &text, true)).transpose()?;
                let new = table(d, after, &rows, sig)?;
                let mut new = captioned(d, new, None, caption, sig)?;
                new["last"] = json!(format!("p{}", rank(&new)? + rows.len() * rows[0].len() - 1));
                Ok(new)
            }))
        }
        "caption" => {
            let paragraph = text("paragraph").ok_or("paragraph manquant : celui de la figure, ou d'une cellule du tableau (p14)")?;
            let index = req.get("image").map(|_| figure_index(req)).transpose()?;
            let side = req.get("above").and_then(Value::as_bool).map(|above| if above { Side::Above } else { Side::Below });
            let ask = Ask { index, label: text("label"), side, text: text("text").unwrap_or_default() };
            ("légende", Box::new(move |d| match is_caption(d, &paragraph)? {
                true => settle(d, paragraph, ask, sig),
                false => refs::play(d, Op::InsertCaption { paragraph, ask }, sig),
            }))
        }
        _ => return Err(format!("action inconnue : {action}")),
    };
    let origin = Origin { source: "agent", author: author_for(provider), label };
    atelier_docx::edit_file_as(path, str_arg(req, "revision"), &origin, job).map_err(|e| e.0)
}

/// Où poser : juste après un passage, ou à la suite d'un paragraphe.
enum Spot {
    Text { paragraph: Option<String>, find: String, occurrence: Option<usize> },
    After(String),
}

/// La fin d'un paragraphe.
const END: usize = usize::MAX;

impl Spot {
    fn in_text(req: &Value, what: &str) -> Result<Spot, String> {
        let find = str_arg(req, "find").ok_or_else(|| format!("find manquant : le texte juste avant {what}"))?.to_string();
        Ok(Spot::Text { paragraph: str_arg(req, "paragraph").map(str::to_string), find, occurrence: usize_arg(req, "occurrence") })
    }

    fn read(req: &Value, what: &str) -> Result<Spot, String> {
        match str_arg(req, "after") {
            Some(p) => Ok(Spot::After(p.to_string())),
            None => Spot::in_text(req, what).map_err(|e| format!("{e}, ou after : le paragraphe après lequel la mettre, seule sur sa ligne (p12)")),
        }
    }

    fn of(self, d: &mut Docx) -> atelier_docx::Result<(String, usize)> {
        match self {
            Spot::Text { paragraph, find, occurrence } => ops::place_after(d, paragraph.as_deref(), &find, occurrence),
            Spot::After(p) => Ok((p, END)),
        }
    }
}

fn is_caption(d: &mut Docx, paragraph: &str) -> atelier_docx::Result<bool> {
    let model = d.model()?;
    let p = refs::rank(paragraph).and_then(|k| model.paragraphs.get(k));
    Ok(p.and_then(|p| p.legend.as_ref()).is_some_and(|l| !l.label.is_empty()))
}

/// Règle la légende qu'est déjà `paragraph` : son mot, et de quel côté elle est.
fn settle(d: &mut Docx, paragraph: String, ask: Ask, sig: &Signature) -> atelier_docx::Result<Value> {
    if !ask.text.is_empty() || ask.label.is_none() && ask.side.is_none() {
        return Err(DocxError(format!("{paragraph} est déjà une légende : edit change ce qu'elle dit ; ici, label change son mot, et above la place")));
    }
    let word = ask.label.map(|label| Op::CaptionLabel { paragraph: paragraph.clone(), label });
    let side = ask.side.map(|side| Op::CaptionSide { paragraph: paragraph.clone(), side });
    let mut out = json!({"paragraph": paragraph});
    for op in [word, side].into_iter().flatten() {
        let done = ops::apply(d, &op, true, sig)?;
        out["paragraph"] = done["paragraph"].clone();
        if let Some(told) = done.get("numbered") {
            out["numbered"] = told.clone();
        }
    }
    Ok(out)
}

/// Légende ce qui vient d'être posé (`new`), si l'agent l'a demandé.
fn captioned(d: &mut Docx, mut new: Value, index: Option<usize>, caption: Option<Written>, sig: &Signature) -> atelier_docx::Result<Value> {
    let Some(caption) = caption else { return Ok(new) };
    let paragraph = new["paragraph"].as_str().unwrap_or_default().to_string();
    let own = ops::apply(d, &Op::InsertCaption { paragraph, ask: Ask { index, text: caption.bare(), ..Ask::default() } }, true, sig)?;
    // Au-dessus, elle décale ce qu'elle légende.
    new["paragraph"] = own["of"].clone();
    new["caption"] = own["paragraph"].clone();
    if let Some(told) = own.get("numbered") {
        new["numbered"] = told.clone();
    }
    caption.lay(d, &mut new, own["paragraph"].as_str().unwrap_or_default(), None, sig)?;
    Ok(new)
}

/// Le rang du paragraphe où quelque chose vient d'être posé.
fn rank(new: &Value) -> atelier_docx::Result<usize> {
    new["paragraph"].as_str().and_then(refs::rank).ok_or_else(|| DocxError("un tableau se pose dans le corps du texte".into()))
}

/// Un tableau rempli, après le paragraphe `after` : sa première rangée se répète
/// d'une page à l'autre.
fn table(d: &mut Docx, after: String, rows: &[Vec<String>], sig: &Signature) -> atelier_docx::Result<Value> {
    let cells = rows.iter().flatten().map(|said| Written::fresh(d, said, false)).collect::<atelier_docx::Result<Vec<_>>>()?;
    let mut new = ops::apply(d, &Op::InsertTable { paragraph: after, at: END, rows: rows.len(), cols: rows[0].len() }, true, sig)?;
    let first = rank(&new)?;
    let filled = cells.iter().map(Written::bare).enumerate().filter(|(_, said)| !said.is_empty());
    let ops: Vec<Op> = filled.map(|(k, with)| Op::Insert { paragraph: format!("p{}", first + k), at: 0, with, props: None }).collect();
    if !ops.is_empty() {
        ops::apply(d, &Op::Batch { ops }, true, sig)?;
    }
    for (k, cell) in cells.iter().enumerate() {
        cell.lay(d, &mut new, &format!("p{}", first + k), None, sig)?;
    }
    if rows.len() > 1 {
        ops::apply(d, &Op::TableHeader { paragraph: format!("p{first}"), rows: 1 }, true, sig)?;
    }
    Ok(new)
}

/// Les rangées du tableau à poser, toutes aussi longues que la plus longue.
fn rows(req: &Value) -> Result<Vec<Vec<String>>, String> {
    let shape = || r#"rows : les rangées du tableau, l'en-tête d'abord, chacune la liste de ses cellules ([["Glacier", "Aire"], ["Peyto", "11,8"]])"#.to_string();
    let said = |cell: &Value| match cell {
        Value::String(s) => Some(s.split_whitespace().collect::<Vec<_>>().join(" ")),
        Value::Null => Some(String::new()),
        Value::Number(_) | Value::Bool(_) => Some(cell.to_string()),
        _ => None,
    };
    let given = req.get("rows").and_then(Value::as_array).ok_or_else(shape)?;
    let read = |row: &Value| row.as_array()?.iter().map(said).collect::<Option<Vec<_>>>();
    let mut out = given.iter().map(read).collect::<Option<Vec<_>>>().ok_or_else(shape)?;
    let wide = out.iter().map(Vec::len).max().filter(|n| *n > 0).ok_or_else(shape)?;
    if out.len() * wide > MOST_CELLS {
        return Err(format!("tableau trop grand : {} cellules, {MOST_CELLS} au plus", out.len() * wide));
    }
    out.iter_mut().for_each(|row| row.resize(wide, String::new()));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::super::run;
    use super::super::refs;
    use super::super::tests::{invented, line};
    use atelier_docx::Docx;
    use atelier_docx::model::DocModel;
    use serde_json::{Value, json};
    use std::path::Path;

    fn small(root: &Path) -> impl Fn(&str, Value) -> Result<Value, String> {
        invented(root, &[line("Titre1", "Introduction"), line("", "Le bilan de masse est négatif."), line("", "L’albédo baisse en été."), line("", "Fin.")].concat());
        let root = root.to_str().unwrap().to_string();
        move |action, mut req| {
            req["path"] = json!("article.docx");
            run(&root, "claude", action, &req)
        }
    }

    fn model(root: &Path) -> DocModel {
        Docx::open(&root.join("article.docx")).unwrap().model().unwrap()
    }

    #[test]
    fn l_agent_pose_une_figure_avec_sa_legende_et_la_cite() {
        let dir = tempfile::tempdir().unwrap();
        let act = small(dir.path());
        // Le numéro tapé par l'agent s'efface devant celui du document.
        let r = act("insert_figure", json!({"after": "p1", "figure": "fig.png", "text": "Carte", "caption": "Figure 7. Albédo de juin"})).unwrap();
        assert_eq!((&r["result"]["paragraph"], &r["result"]["caption"]), (&json!("p2"), &json!("p3")), "{r}");
        let now = r["now"].as_array().unwrap();
        assert!(now[0].as_str().unwrap().contains("{image 1 : Carte}"), "{r}");
        assert!(now[1].as_str().unwrap().contains("Figure ") && now[1].as_str().unwrap().contains("{numéro 1}") && now[1].as_str().unwrap().contains("Albédo de juin"), "{r}");
        assert!(r["note"].as_str().unwrap().contains("{renvoi p14 : Figure 2}"), "{r}");
        let m = model(dir.path());
        assert_eq!(m.paragraphs[3].text, "Figure 1\u{a0}: Albédo de juin");
        assert_eq!(m.paragraphs[2].figure.as_ref().unwrap().caption.as_deref(), Some("p3"));

        // Citée dans une phrase, le renvoi suit la légende ; la figure la nomme aussi.
        let r = act("edit", json!({"find": "en été", "with": "en été ({renvoi p2 : Figure 1})"})).unwrap();
        assert!(r["now"].as_str().unwrap().contains("{renvoi p3 : Figure 1}"), "{r}");
        assert_eq!(model(dir.path()).paragraphs[4].text, "L’albédo baisse en été (Figure 1).");
        let r = act("insert_figure", json!({"after": "p0", "figure": "fig.png", "caption": "Vue d’ensemble, avant la {renvoi p3 : Figure 1}"})).unwrap();
        assert_eq!(r["result"]["caption"], "p2", "{r}");
        let texts: Vec<String> = model(dir.path()).paragraphs.iter().map(|p| p.text.clone()).collect();
        assert_eq!(texts[2], "Figure 1\u{a0}: Vue d’ensemble, avant la Figure 2");
        assert_eq!((texts[5].as_str(), texts[6].as_str()), ("Figure 2\u{a0}: Albédo de juin", "L’albédo baisse en été (Figure 2)."));
    }

    #[test]
    fn l_agent_ajoute_un_tableau_rempli_et_legende() {
        let dir = tempfile::tempdir().unwrap();
        let act = small(dir.path());
        let r = act("insert_table", json!({"after": "p2", "rows": [["Glacier", "Aire (km²)"], ["Peyto", 11.8], ["Haig"]], "caption": "Aires en 2014"})).unwrap();
        let at = |k: &str| r["result"][k].as_str().unwrap().to_string();
        assert_eq!([at("caption"), at("paragraph"), at("last")], ["p3", "p4", "p9"], "{r}");
        let m = model(dir.path());
        let texts: Vec<&str> = m.paragraphs[2..11].iter().map(|p| p.text.as_str()).collect();
        assert_eq!(texts, ["L’albédo baisse en été.", "Tableau 1\u{a0}: Aires en 2014", "Glacier", "Aire (km²)", "Peyto", "11.8", "Haig", "", "Fin."]);
        assert_eq!(m.tables[0].rows.iter().map(|r| r.header).collect::<Vec<_>>(), [true, false, false]);
        // Le tableau et tout ce qu'il contient se décident d'un seul geste.
        let table: Vec<_> = m.changes.iter().filter(|c| c.paragraph.as_deref().and_then(refs::rank).is_some_and(|k| (4..10).contains(&k))).collect();
        assert!(table.len() > 5 && table.iter().all(|c| c.group.is_some() && c.group == table[0].group), "{table:?}");

        for (rows, said) in [(json!([]), "rows"), (json!([[]]), "rows"), (json!("Glacier"), "rows"), (json!([[["Peyto"]]]), "rows"), (json!(vec![vec!["x"; 40]; 20]), "800 cellules")] {
            let e = act("insert_table", json!({"after": "p2", "rows": rows})).unwrap_err();
            assert!(e.contains(said), "{e}");
        }
        assert!(act("insert_table", json!({"rows": [["a"]]})).unwrap_err().contains("after manquant"));
    }

    #[test]
    fn l_agent_legende_ce_qui_est_deja_la() {
        let dir = tempfile::tempdir().unwrap();
        let act = small(dir.path());
        act("insert_figure", json!({"find": "négatif", "figure": "fig.png"})).unwrap();
        act("insert_table", json!({"after": "p2", "rows": [["a", "b"]]})).unwrap();
        // Dans une ligne de texte, l'image en sort.
        let r = act("caption", json!({"paragraph": "p1", "image": 1, "text": "Bilan"})).unwrap();
        let (own, of) = (r["result"]["paragraph"].as_str().unwrap(), r["result"]["of"].as_str().unwrap());
        let m = model(dir.path());
        let text = |id: &str| m.paragraphs.iter().find(|p| p.id == id).unwrap().text.clone();
        assert_eq!((text(own).as_str(), text(of).as_str()), ("Figure 1\u{a0}: Bilan", "\u{FFFC}"));
        let cell = m.paragraphs.iter().rev().find(|p| p.cell.is_some()).unwrap().id.clone();
        let r = act("caption", json!({"paragraph": cell, "label": "Encadré", "above": false, "text": "Encadré 4 : à retenir"})).unwrap();
        assert!(r["now"].as_str().unwrap().contains("{numéro 1}"), "{r}");
        let m = model(dir.path());
        assert!(m.paragraphs.iter().any(|p| p.text == "Encadré 1\u{a0}: à retenir"), "{:?}", m.paragraphs.iter().map(|p| &p.text).collect::<Vec<_>>());

        // Une légende se règle : son mot, et sa place.
        let r = act("caption", json!({"paragraph": own, "label": "Carte", "above": true})).unwrap();
        assert_eq!(r["result"]["paragraph"], of, "{r}");
        let m = model(dir.path());
        assert_eq!(m.paragraphs.iter().find(|p| p.id == of).unwrap().text, "Carte 1\u{a0}: Bilan");
        assert!(act("caption", json!({"paragraph": of, "text": "Bilan d’été"})).unwrap_err().contains("est déjà une légende : edit"));

        assert!(act("caption", json!({"paragraph": own, "text": "Encore"})).unwrap_err().contains("déjà une légende"));
        assert!(act("caption", json!({"paragraph": "p0"})).unwrap_err().contains("choisis l'image ou le tableau"));
        assert!(act("caption", json!({"text": "Bilan"})).unwrap_err().contains("paragraph manquant"));
    }
}
