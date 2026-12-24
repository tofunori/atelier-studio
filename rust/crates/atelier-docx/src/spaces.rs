//! Espace entre deux paragraphes, tel que Word le montre.
//!
//! Le document donne à chacun un espace avant et un espace après. Entre deux
//! voisins, Word n'en montre que le plus grand, et rien s'ils sont du même
//! style et le demandent. [`Look`] garde ce qui est écrit, que règle la fenêtre
//! « Paragraphe… » ; ce module dit ce qui se voit. La page du panneau fait le
//! même compte (`docx_spacing.ts`), car ses voisins changent avec la vue : les
//! cas de `tests/fixtures/espaces.json` tiennent les deux ensemble.

use crate::float::Float;
use crate::layout::Look;
use crate::model::Para;
use std::collections::HashMap;

/// Un paragraphe, vu de ses voisins.
pub(crate) struct Spaced<'a> {
    pub look: &'a Look,
    pub style: Option<&'a str>,
    /// Il montre un numéro ou une puce.
    pub listed: bool,
    /// Sa cellule de tableau.
    pub cell: Option<[u32; 3]>,
    /// Le cadre qui le tient à côté du texte.
    pub frame: Option<&'a Float>,
}

impl<'a> From<&'a Para> for Spaced<'a> {
    fn from(p: &'a Para) -> Self {
        let listed = p.num.as_ref().is_some_and(|n| !n.label.is_empty());
        Spaced { look: &p.look, style: p.style.as_deref(), listed, cell: p.cell, frame: p.frame.as_ref() }
    }
}

impl Spaced<'_> {
    fn style(&self) -> &str {
        self.style.unwrap_or("Normal")
    }
}

/// Espaces avant et après que montrent, en points, les paragraphes d'un même
/// texte : le corps, une note, un en-tête, une zone de texte. `sums` est
/// celui de [`crate::layout::Compat`].
pub(crate) fn settle(list: &[Spaced], sums: bool) -> Vec<[f32; 2]> {
    let mut out: Vec<[f32; 2]> = list.iter().map(|p| [p.look.before, p.look.after].map(|v| v.unwrap_or(0.0).max(0.0))).collect();
    // Le dernier paragraphe de chaque cellule : un tableau imbriqué la coupe en deux.
    let mut cells: HashMap<[u32; 3], usize> = HashMap::new();
    // Le dernier du fil du texte, et celui du cadre en cours : un cadre se pose
    // à côté du texte, qui continue sans lui.
    let (mut flow, mut framed) = (None, None);
    for (i, p) in list.iter().enumerate() {
        let first = p.cell.map_or(i == 0, |c| cells.insert(c, i).is_none());
        if first && p.look.before_auto {
            out[i][0] = 0.0;
        }
        let last: &mut Option<usize> = if p.frame.is_some() {
            &mut framed
        } else {
            framed = None;
            &mut flow
        };
        let Some(k) = last.replace(i).filter(|k| list[*k].cell == p.cell && list[*k].frame == p.frame) else { continue };
        let (above, mut after, mut before) = (&list[k], out[k][1], out[i][0]);
        if above.style() == p.style() {
            // Chacun retire sa part de l'espace, et rien de celle de l'autre.
            if above.look.contextual {
                before = (before - after).max(0.0);
                after = 0.0;
            }
            if p.look.contextual {
                before = 0.0;
            }
        }
        if above.listed && p.listed {
            // Entre deux points d'une liste, une page Web ne laisse rien.
            if above.look.after_auto {
                after = 0.0;
            }
            if p.look.before_auto {
                before = 0.0;
            }
        }
        if !sums {
            before = (before - after).max(0.0);
        }
        (out[k][1], out[i][0]) = (after, before);
    }
    for k in cells.into_values() {
        // La fin d'une cellule compte comme un paragraphe « Normal ».
        if list[k].look.after_auto || (list[k].look.contextual && list[k].style() == "Normal") {
            out[k][1] = 0.0;
        }
    }
    out
}

/// Comme [`settle`], pour des paragraphes du modèle tels que la Lecture les
/// montre : ceux qui n'y sont plus ne séparent personne.
pub fn shown(paragraphs: &[Para], sums: bool) -> Vec<[f32; 2]> {
    let seen: Vec<usize> = (0..paragraphs.len()).filter(|k| !paragraphs[*k].no_read).collect();
    let list: Vec<Spaced> = seen.iter().map(|k| Spaced::from(&paragraphs[*k])).collect();
    let mut out = vec![[0.0; 2]; paragraphs.len()];
    for (k, v) in seen.into_iter().zip(settle(&list, sums)) {
        out[k] = v;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lists::Num;
    use serde_json::Value;

    /// Le paragraphe que décrit un cas ; `frame` n'est qu'un numéro.
    fn para(v: &Value) -> Para {
        let (on, pt) = (|key: &str| v[key] == true, |key: &str| v[key].as_f64().map(|n| n as f32));
        Para {
            id: String::new(),
            para_id: None,
            style: v["style"].as_str().map(str::to_string),
            heading: None,
            num: on("num").then(|| Num { label: "1.".into(), ..Num::default() }),
            align: None,
            cell: v["cell"].as_array().map(|c| [0, 1, 2].map(|k| c[k].as_u64().unwrap() as u32)),
            no_read: on("hidden"),
            no_original: false,
            mark_change: None,
            text: String::new(),
            segments: Vec::new(),
            mark: None,
            look: Look {
                before: pt("before"),
                after: pt("after"),
                before_auto: on("before_auto"),
                after_auto: on("after_auto"),
                contextual: on("contextual"),
                ..Look::default()
            },
            shapes: Vec::new(),
            figure: None,
            legend: None,
            anchors: Vec::new(),
            toc: None,
            frame: pt("frame").map(|x| Float { x, ..Float::default() }),
        }
    }

    #[test]
    fn les_cas_que_la_page_du_panneau_rejoue() {
        let shared: Value = serde_json::from_str(include_str!("../tests/fixtures/espaces.json")).unwrap();
        let cases = shared["cases"].as_array().unwrap();
        assert!(cases.len() > 10);
        for case in cases {
            let list: Vec<Para> = case["paragraphs"].as_array().unwrap().iter().map(para).collect();
            let got: Vec<Value> = shown(&list, case["sums"] == true).iter().map(|v| serde_json::json!(v)).collect();
            let want: Vec<Value> = case["shown"].as_array().unwrap().iter().map(|v| serde_json::json!([0, 1].map(|k| v[k].as_f64().unwrap() as f32))).collect();
            assert_eq!(got, want, "{}", case["name"]);
        }
    }
}
