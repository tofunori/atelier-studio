//! Réutiliser le modèle après une frappe isolée. Le fichier est TOUJOURS
//! restauré par l'historique et contrôlé par son empreinte, même ici.
//! Deux modèles qui diffèrent d'un seul paragraphe permettent de retrouver
//! l'un à partir de l'autre sans analyser à nouveau toutes les pages.
use super::{DocModel, Para, splice};
use serde_json::{Value, json};
use std::collections::VecDeque;

const MAX_STEPS: usize = 8;
const MAX_JSON: usize = 16 * 1024;

struct Exchange {
    from: String,
    to: String,
    at: usize,
    other: Box<Para>,
}

#[derive(Default)]
pub(super) struct ModelHistory {
    pending: Option<Exchange>,
    recent: VecDeque<Exchange>,
}

fn small(p: &Para) -> bool {
    // Écarter les paragraphes composites et borner la taille des données
    // variables sans construire une grande chaîne temporaire.
    p.segments.len() <= 16
        && p.shapes.is_empty()
        && p.figure.is_none()
        && serde_json::to_writer(&mut [0; MAX_JSON][..], p).is_ok()
}

impl Exchange {
    fn between(mut before: DocModel, after: &DocModel, delta: &Value) -> Option<Self> {
        let edit = delta.get("paragraphs")?;
        if delta.as_object()?.len() != 3
            || edit["remove"] != 1
            || edit["insert"].as_array()?.len() != 1
        {
            return None;
        }
        let at = usize::try_from(edit["start"].as_u64()?).ok()?;
        let old = before.paragraphs.get_mut(at)?;
        let new = after.paragraphs.get(at)?;
        if !small(old) || !small(new) {
            return None;
        }
        // Le delta du panneau est un indice. Vérifier aussi tous les champs
        // typés, y compris les champs internes absents de la sérialisation.
        let other = Box::new(std::mem::replace(old, new.clone()));
        before.revision.clone_from(&after.revision);
        (&before == after).then(|| Self {
            from: String::new(),
            to: String::new(),
            at,
            other,
        })
    }
}

impl ModelHistory {
    pub fn consider(&mut self, before: DocModel, after: &DocModel, delta: &Value, single: bool) {
        self.pending = if single {
            Exchange::between(before, after, delta)
        } else {
            None
        };
    }

    pub fn forget_pending(&mut self) {
        self.pending = None;
    }

    /// Un seul geste et son modèle identique à celui relu dans le paquet
    /// contrôlé. Le moindre écart ramène au chemin de lecture complet.
    pub fn confirm(&mut self, disk: &str, shown: &DocModel, mut proof: DocModel) {
        let Some(mut exchange) = self.pending.take() else {
            return;
        };
        let revision = std::mem::replace(&mut proof.revision, shown.revision.clone());
        if &proof != shown || revision == disk {
            return;
        }
        exchange.from = revision;
        exchange.to = disk.to_owned();
        if self.recent.len() >= MAX_STEPS {
            self.recent.pop_front();
        }
        self.recent.push_back(exchange);
    }

    pub fn bytes(&self) -> usize {
        self.recent.len() * (std::mem::size_of::<Para>() + MAX_JSON * 2)
    }

    /// Le même échange permet ensuite de rétablir la frappe.
    pub fn swap(&mut self, from: &str, to: &str, shown: &mut DocModel) -> Option<Value> {
        let step = self
            .recent
            .iter_mut()
            .rev()
            .find(|e| e.from == from && e.to == to)?;
        let row = shown.paragraphs.get_mut(step.at)?;
        std::mem::swap(row, &mut *step.other);
        std::mem::swap(&mut step.from, &mut step.to);
        let base = std::mem::replace(&mut shown.revision, to.to_owned());
        Some(
            json!({"base":base, "revision":to, "paragraphs":splice(&shown.paragraphs, [step.at, 1, 1])}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Docx;
    use crate::new::{Template, create};

    #[test]
    fn seul_un_geste_borne_et_verifie_peut_courtcircuiter_la_relecture() {
        let before = Docx::from_bytes(create(Template::Article).unwrap())
            .unwrap()
            .model()
            .unwrap();
        let mut after = before.clone();
        after.paragraphs[0].text.push('!');
        after.revision = "vue".into();
        let delta =
            json!({"base":"a","revision":"vue","paragraphs":splice(&after.paragraphs,[0,1,1])});
        let mut history = ModelHistory::default();
        let mut proof = after.clone();
        proof.revision = "b".into();

        // Une chaîne de gestes, un changement masqué par le delta ou un
        // contrôle ayant relu autre chose ne peuvent alimenter le raccourci.
        history.consider(before.clone(), &after, &delta, false);
        assert!(history.pending.is_none());
        let mut incomplete = before.clone();
        incomplete.paragraphs.push(before.paragraphs[0].clone());
        history.consider(incomplete, &after, &delta, true);
        assert!(history.pending.is_none());
        let mut huge = before.clone();
        huge.paragraphs[0].text = "a".repeat(MAX_JSON + 1);
        history.consider(huge, &after, &delta, true);
        assert!(history.pending.is_none());

        history.consider(before.clone(), &after, &delta, true);
        history.confirm("a", &after, before.clone());
        assert!(history.recent.is_empty());
        for i in 0..=MAX_STEPS {
            history.consider(before.clone(), &after, &delta, true);
            history.confirm(&i.to_string(), &after, proof.clone());
        }
        assert_eq!(history.recent.len(), MAX_STEPS);
        let mut view = after.clone();
        assert!(history.swap("b", "0", &mut view).is_none());
        assert!(history.swap("x", "1", &mut view).is_none());
        assert_eq!(view, after);
        let d = history.swap("b", "1", &mut view).unwrap();
        assert_eq!(d["base"], "vue");
        assert_eq!(view.paragraphs, before.paragraphs);
        assert_eq!(view.revision, "1");
        history.swap("1", "b", &mut view).unwrap();
        assert_eq!(view, proof);
    }
}
