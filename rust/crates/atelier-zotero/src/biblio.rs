//! La bibliothèque tenue en mémoire par un processus : une génération à la
//! fois, relue seulement quand la base de Zotero a bougé.

use crate::annots::{self, Dessin};
use crate::catalogue::{Catalogue, LecturePdf, Piece};
use crate::copie::{hacher, Copies, Erreur, Signature};
use crate::marques::{self, Marques, Position};
use rusqlite::Connection;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant};

/// Une base qui vient de résister ne se relit pas à chaque question.
const REPIT: Duration = Duration::from_millis(1500);

#[derive(Default)]
struct Tenue {
    /// Pris pendant la relecture : les autres attendent la même.
    relecture: Mutex<()>,
    courant: Mutex<Option<Arc<Catalogue>>>,
    echec: Mutex<Option<(String, Instant, Erreur)>>,
    marques: Mutex<Option<Arc<Marques>>>,
}

fn tenir<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

const RECENTES: usize = 3;

#[derive(Default)]
struct Tenues {
    actives: HashMap<(PathBuf, PathBuf), Weak<Tenue>>,
    recentes: VecDeque<Arc<Tenue>>,
}
static TENUES: LazyLock<Mutex<Tenues>> = LazyLock::new(Default::default);

// Les lecteurs partagent toujours la même tenue. Hors des trois derniers
// accès, le dernier lecteur libère le catalogue dès qu'il le ferme, même
// si personne n'ouvre ensuite une autre bibliothèque.
fn bibliotheque(tenues: &mut Tenues, cle: (PathBuf, PathBuf)) -> Arc<Tenue> {
    let tenue = match tenues.actives.get(&cle).and_then(Weak::upgrade) {
        Some(tenue) => tenue,
        None => {
            tenues.actives.retain(|_, t| t.strong_count() > 0);
            let tenue = Arc::new(Tenue::default());
            tenues.actives.insert(cle, Arc::downgrade(&tenue));
            tenue
        }
    };
    tenues.recentes.retain(|t| !Arc::ptr_eq(t, &tenue));
    tenues.recentes.push_front(tenue.clone());
    tenues.recentes.truncate(RECENTES);
    tenue
}

#[test]
fn limite_les_catalogues_sans_doubler_les_lectures_actives() {
    let mut cache = Tenues::default();
    let cle = |i: usize| (PathBuf::from(i.to_string()), PathBuf::new());
    let actif = bibliotheque(&mut cache, cle(0));
    for i in 1..100 {
        bibliotheque(&mut cache, cle(i));
    }
    assert!(Arc::ptr_eq(&actif, &bibliotheque(&mut cache, cle(0))));
    assert!(cache.recentes.len() <= RECENTES);
    let ouverts: Vec<_> = (1..=8).map(|i| bibliotheque(&mut cache, cle(i))).collect();
    let faibles: Vec<_> = ouverts.iter().map(Arc::downgrade).collect();
    assert!(Arc::ptr_eq(&ouverts[0], &bibliotheque(&mut cache, cle(1))));
    drop(ouverts);
    let gardes: Vec<_> = faibles.iter().enumerate()
        .filter_map(|(i, t)| t.upgrade().map(|_| i + 1)).collect();
    assert_eq!(gardes, [1, 7, 8]);
    assert!(Arc::ptr_eq(&actif, &bibliotheque(&mut cache, cle(0))));
}

/// Une bibliothèque Zotero vue depuis un dossier d'Atelier.
#[derive(Clone)]
pub struct Biblio {
    zotero: PathBuf,
    app: PathBuf,
    copies: Copies,
    tenue: Arc<Tenue>,
}

/// Ce qu'on sait de la bibliothèque maintenant. `erreur` avec un catalogue :
/// la dernière lecture a raté, voici la précédente.
#[derive(Clone)]
pub struct Etat {
    pub catalogue: Option<Arc<Catalogue>>,
    pub erreur: Option<Erreur>,
}

impl Biblio {
    pub fn new(zotero: &Path, app: &Path) -> Self {
        let cle = (zotero.to_path_buf(), app.to_path_buf());
        let tenue = bibliotheque(&mut tenir(&TENUES), cle);
        Self { zotero: zotero.to_path_buf(), app: app.to_path_buf(), copies: Copies::new(zotero, app), tenue }
    }

    /// Celle que désignent les réglages de ce dossier d'Atelier.
    pub fn reglee(app: &Path) -> Self {
        Self::new(&atelier_integrations::Integrations::load_from(app).zotero_dir(), app)
    }

    pub fn zotero(&self) -> &Path {
        &self.zotero
    }

    pub fn app(&self) -> &Path {
        &self.app
    }

    pub fn etat(&self) -> Etat {
        let signature = match Signature::lire(self.copies.source()) {
            Ok(s) => s.marque(),
            Err(e) => return self.repli(e),
        };
        let frais = || tenir(&self.tenue.courant).clone().filter(|c| c.marque == signature);
        if let Some(c) = frais() {
            return Etat { catalogue: Some(c), erreur: None };
        }
        let _relecture = tenir(&self.tenue.relecture);
        if let Some(c) = frais() {
            return Etat { catalogue: Some(c), erreur: None };
        }
        if let Some((marque, quand, erreur)) = tenir(&self.tenue.echec).clone() {
            if marque == signature && quand.elapsed() < REPIT {
                return self.repli(erreur);
            }
        }
        match self.copies.a_jour(Catalogue::lire) {
            Ok((marque, mut catalogue)) => {
                catalogue.marque = marque;
                let catalogue = Arc::new(catalogue);
                *tenir(&self.tenue.courant) = Some(catalogue.clone());
                *tenir(&self.tenue.echec) = None;
                Etat { catalogue: Some(catalogue), erreur: None }
            }
            Err(e) => {
                *tenir(&self.tenue.echec) = Some((signature, Instant::now(), e.clone()));
                self.repli(e)
            }
        }
    }

    /// La dernière lecture bonne : en mémoire, sinon la copie du disque.
    fn repli(&self, erreur: Erreur) -> Etat {
        let mut courant = tenir(&self.tenue.courant);
        if courant.is_none() {
            *courant = self.copies.derniere().and_then(|marque| {
                let mut catalogue = self.copies.ouvrir(&marque).and_then(|db| Catalogue::lire(&db)).ok()?;
                catalogue.marque = marque;
                Some(Arc::new(catalogue))
            });
        }
        Etat { catalogue: courant.clone(), erreur: Some(erreur) }
    }

    /// Le catalogue, au besoin le dernier bon.
    pub fn catalogue(&self) -> Result<Arc<Catalogue>, Erreur> {
        let etat = self.etat();
        etat.catalogue.ok_or(etat.erreur.unwrap_or(Erreur::Introuvable))
    }

    /// Une connexion à la copie, pour ce que le catalogue ne garde pas.
    pub fn connexion(&self) -> Result<Connection, Erreur> {
        let ouvrir = || self.copies.ouvrir(&self.catalogue()?.marque);
        // Un autre processus peut avoir remplacé la copie entre-temps.
        ouvrir().or_else(|_| {
            *tenir(&self.tenue.courant) = None;
            ouvrir()
        })
    }

    pub fn marques(&self) -> Arc<Marques> {
        let mut tenues = tenir(&self.tenue.marques);
        let precedentes = tenues.clone().unwrap_or_default();
        if tenues.is_some() && precedentes.empreintes == marques::empreintes(&self.app) {
            return precedentes;
        }
        let neuves = Arc::new(precedentes.relire(&self.app));
        *tenues = Some(neuves.clone());
        neuves
    }

    /// Change dès que la base ou une marque d'Atelier change, ou que la
    /// dernière lecture rate ou réussit de nouveau.
    pub fn revision(&self) -> String {
        revision(&self.etat(), &self.marques())
    }

    /// Les serveurs de projet peuvent lire une pièce dans la copie déjà
    /// validée par l'app sans garder chacun toute la bibliothèque en mémoire.
    /// Un catalogue déjà chargé conserve son chemin normal de mise à jour.
    fn lire_fichier<T>(&self, cle: &str, besoin: LecturePdf, lire: impl Fn(Option<&Piece>) -> T) -> Result<T, Erreur> {
        if tenir(&self.tenue.courant).is_none() {
            let ciblee = Signature::lire(self.copies.source())
                .and_then(|s| self.copies.ouvrir(&s.marque()))
                .and_then(|db| Catalogue::lire_fichier(&db, cle, besoin, &lire));
            if let Ok(valeur) = ciblee {
                return Ok(valeur);
            }
        }
        // Copie absente, remplacée ou illisible : seule une lecture complète
        // peut valider sa remplaçante. Même repli vers la dernière bonne copie.
        Ok(lire(self.catalogue()?.fichier(cle)))
    }

    /// Annotations à dessiner sur la pièce, avec ou sans notice.
    pub fn dessins(&self, cle: &str) -> Result<Vec<Dessin>, Erreur> {
        self.lire_fichier(cle, LecturePdf::Annotations, |p| p.map(annots::dessins).unwrap_or_default())
    }

    /// Où rouvrir un PDF : la page d'Atelier, ou celle de Zotero si l'on y a
    /// lu depuis. C'est la page que montre la bibliothèque.
    pub fn position(&self, rel: &str) -> Result<Option<Position>, String> {
        let ici = marques::lire_position(&self.app, rel)?;
        let zotero = marques::rel_valide(rel).and_then(|(cle, _)| {
            self.lire_fichier(cle, LecturePdf::Position, |piece| {
                let p = piece?;
                Some(Position { page: p.page?, pages: p.pages, y: 0.0, when: p.lu_le })
            }).ok()?
        });
        Ok(match (ici, zotero) {
            (Some(a), Some(z)) if z.when > a.when => Some(z),
            (Some(a), _) => Some(a),
            (None, z) => z,
        })
    }

    /// Chemin d'une pièce jointe rangée par Zotero.
    pub fn chemin(&self, cle: &str, fichier: &str) -> PathBuf {
        self.zotero.join("storage").join(cle).join(fichier)
    }

    /// Rangé par Zotero et présent sur le disque.
    pub fn ouvrable(&self, p: &Piece) -> bool {
        !p.liee() && !p.fichier.is_empty() && self.chemin(&p.cle, &p.fichier).is_file()
    }
}

pub fn revision(etat: &Etat, marques: &Marques) -> String {
    let marque = etat.catalogue.as_ref().map(|c| c.marque.as_str());
    let erreur = etat.erreur.as_ref().map(Erreur::code);
    format!("{:016x}", hacher(&(marque, erreur, marques.marque())))
}

#[cfg(test)]
mod lecture_pdf;
