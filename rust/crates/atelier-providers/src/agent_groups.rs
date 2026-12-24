//! Groupes de processus des CLI d'agent (claude, codex, opencode, serveurs
//! ACP de kimi et d'antigravity).
//!
//! Chaque CLI est spawné avec `process_group(0)` : il survit donc à l'arrêt du
//! serveur de chat, même par `kill -9`. `scripts/relance-app.sh` doit les
//! arrêter, mais SEULEMENT eux : le serveur lance aussi en groupe propre des
//! processus qui doivent survivre à une relance (calculs détachés
//! `atelier-run`, noyaux, jobs `nohup` du terminal). Le serveur publie donc
//! ici la liste exacte des groupes d'agent, que `GET /activity` expose sous
//! `agentGroups`.
//!
//! La liste vit aussi sur disque, un fichier par serveur. Après un plantage,
//! personne ne lit plus les agents du mort : ils continuaient pourtant, seuls,
//! à modifier le projet et à dépenser le quota. Le serveur suivant les arrête.

use atelier_store::process;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

/// Un agent prévenu ferme ses commandes et enregistre sa session en une
/// fraction de seconde. Tué d'un coup, il les laisse tourner seules : elles
/// vivent hors de son groupe.
pub(crate) const DELAI: Duration = Duration::from_secs(3);

/// Le numéro d'un processus et son départ : le numéro seul a pu être redonné
/// à un autre programme.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Chef {
    pid: u32,
    start: String,
}

impl Chef {
    fn lire(pid: u32) -> Option<Self> {
        process::read(pid).map(|process| Self { pid, start: process.start })
    }

    fn vit(&self) -> bool {
        Self::lire(self.pid).as_ref() == Some(self)
    }
}

/// Ce qu'un serveur laisse derrière lui s'il meurt.
#[derive(Serialize, Deserialize)]
struct Fiche {
    server: Chef,
    agents: Vec<Chef>,
}

struct Registre {
    /// Chef de chaque groupe, avec son départ si le système le dit.
    groupes: BTreeMap<u32, Option<Chef>>,
    fiche: Option<(PathBuf, Chef)>,
}

static REGISTRE: Mutex<Registre> = Mutex::new(Registre { groupes: BTreeMap::new(), fiche: None });

fn registre() -> MutexGuard<'static, Registre> {
    REGISTRE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Registre {
    /// Écrit à côté puis renomme : un plantage au milieu garde la liste
    /// précédente. Sans fsync, une coupure de courant emporte aussi les agents.
    fn enregistrer(&self) {
        let Some((chemin, server)) = &self.fiche else { return };
        let agents = self.groupes.values().flatten().cloned().collect();
        let Ok(texte) = serde_json::to_vec(&Fiche { server: server.clone(), agents }) else { return };
        let neuf = chemin.with_extension("neuf");
        let _ = std::fs::write(&neuf, texte).and_then(|()| std::fs::rename(&neuf, chemin));
    }
}

/// Note le groupe d'un CLI d'agent qui vient d'être spawné avec
/// `process_group(0)` (son pgid est son pid).
pub(crate) fn register(pid: Option<u32>) {
    let Some(pid) = pid.filter(|pid| *pid > 1) else { return };
    let mut registre = registre();
    registre.groupes.retain(|pid, _| group_exists(*pid));
    registre.groupes.insert(pid, Chef::lire(pid));
    registre.enregistrer();
}

/// Groupes d'agent encore vivants, triés. Les groupes disparus sont oubliés
/// au passage, ce qui borne la liste sans toucher aux chemins de sortie de
/// chaque fournisseur.
pub fn current() -> Vec<u32> {
    let mut registre = registre();
    registre.groupes.retain(|pid, _| group_exists(*pid));
    registre.groupes.keys().copied().collect()
}

/// Au démarrage du serveur : arrête les agents que des serveurs morts ont
/// laissés, et tient désormais la liste des siens dans `dossier`. Rend les
/// groupes arrêtés.
pub async fn resume(dossier: &Path) -> Vec<u32> {
    let Some(moi) = Chef::lire(std::process::id()) else { return Vec::new() };
    let _ = std::fs::create_dir_all(dossier);
    let (mut lues, mut orphelins) = (Vec::new(), Vec::new());
    for entree in std::fs::read_dir(dossier).into_iter().flatten().flatten() {
        let chemin = entree.path();
        let fiche = std::fs::read(&chemin).ok().and_then(|octets| serde_json::from_slice::<Fiche>(&octets).ok());
        // Un autre serveur vivant garde ses agents.
        if fiche.as_ref().is_some_and(|fiche| fiche.server.vit()) {
            continue;
        }
        orphelins.extend(fiche.into_iter().flat_map(|fiche| fiche.agents).filter(Chef::vit).map(|chef| chef.pid));
        lues.push(chemin);
    }
    stop(orphelins.clone()).await;
    for chemin in lues {
        let _ = std::fs::remove_file(chemin);
    }
    registre().fiche = Some((dossier.join(format!("{}.json", moi.pid)), moi));
    orphelins
}

/// Avant la fin du serveur : arrête tous ses agents, et rend leurs groupes.
pub async fn stop_all() -> Vec<u32> {
    let groupes = current();
    stop(groupes.clone()).await;
    groupes
}

/// Prévient ces groupes. Ce qui reste d'un groupe une fois son chef parti, ou
/// le délai passé, est tué.
async fn stop(mut groupes: Vec<u32>) {
    for groupe in &groupes {
        signal(*groupe, Signal::Fin);
    }
    let limite = tokio::time::Instant::now() + DELAI;
    while !groupes.is_empty() {
        let trop_tard = tokio::time::Instant::now() >= limite;
        groupes.retain(|chef| {
            let attendre = !trop_tard && process::read(*chef).is_some();
            if !attendre {
                signal(*chef, Signal::Mort);
            }
            attendre
        });
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

/// Le même arrêt, pour un agent dont on tient le processus : attend sa sortie.
pub(crate) async fn terminate(child: &mut tokio::process::Child) {
    #[cfg(unix)]
    if let Some(chef) = child.id() {
        signal(chef, Signal::Fin);
        let _ = tokio::time::timeout(DELAI, child.wait()).await;
        signal(chef, Signal::Mort);
    }
    let _ = child.kill().await;
}

enum Signal {
    Fin,
    Mort,
}

#[cfg(unix)]
fn signal(pgid: u32, signal: Signal) {
    let Ok(pgid) = i32::try_from(pgid) else { return };
    let numero = match signal {
        Signal::Fin => libc::SIGTERM,
        Signal::Mort => libc::SIGKILL,
    };
    // SAFETY: signal à un groupe que ce module a vu naître.
    unsafe {
        libc::kill(-pgid, numero);
    }
}

#[cfg(not(unix))]
fn signal(_pgid: u32, _signal: Signal) {}

#[cfg(unix)]
fn group_exists(pgid: u32) -> bool {
    let Ok(pgid) = i32::try_from(pgid) else {
        return false;
    };
    // SAFETY: le signal 0 ne fait que tester l'existence du groupe.
    let rc = unsafe { libc::kill(-pgid, 0) };
    rc == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(not(unix))]
fn group_exists(_pgid: u32) -> bool {
    false
}

/// Attend la fin d'une commande dont un faux agent a noté le numéro.
#[cfg(all(test, unix))]
pub(crate) async fn commande_finie(numero: &Path) -> bool {
    let pid: u32 = std::fs::read_to_string(numero).expect("commande lancée").trim().parse().expect("numéro");
    for _ in 0..40 {
        if process::read(pid).is_none() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    signal(pid, Signal::Mort);
    false
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command};

    /// Un agent de rechange, chef de son groupe.
    struct Agent(Child);

    impl Agent {
        fn lancer(commande: &str) -> Self {
            Self(Command::new("sh").args(["-c", commande]).process_group(0).spawn().expect("sh"))
        }

        fn chef(&self) -> Chef {
            Chef::lire(self.0.id()).expect("agent vivant")
        }

        fn vit(&self) -> bool {
            Chef::lire(self.0.id()).is_some()
        }
    }

    impl Drop for Agent {
        fn drop(&mut self) {
            signal(self.0.id(), Signal::Mort);
            let _ = self.0.wait();
        }
    }

    fn laisser(dossier: &Path, server: Chef, agents: Vec<Chef>) -> PathBuf {
        let chemin = dossier.join(format!("{}.json", server.pid));
        std::fs::write(&chemin, serde_json::to_vec(&Fiche { server, agents }).unwrap()).unwrap();
        chemin
    }

    fn mort(pid: u32) -> Chef {
        Chef { pid, start: "un autre jour".into() }
    }

    #[test]
    fn un_groupe_vivant_est_publie_puis_oublie_a_sa_fin() {
        let mut agent = Agent::lancer("exec sleep 30");
        let pid = agent.0.id();
        register(Some(pid));
        assert!(current().contains(&pid), "groupe vivant absent");
        agent.0.kill().expect("kill");
        agent.0.wait().expect("wait");
        assert!(!current().contains(&pid), "groupe fini encore publié");
    }

    #[test]
    fn pid_absent_ou_init_ignore() {
        register(None);
        register(Some(1));
        assert!(!current().contains(&1));
    }

    #[tokio::test]
    async fn les_agents_d_un_serveur_mort_s_arretent_au_demarrage_suivant() {
        let dir = tempfile::tempdir().unwrap();
        // Celui-ci ignore qu'on lui demande de finir.
        let (sage, tetu) = (Agent::lancer("exec sleep 30"), Agent::lancer("trap '' TERM; sleep 30 & wait; sleep 30"));
        let fiche = laisser(dir.path(), mort(999_999), vec![sage.chef(), tetu.chef()]);
        std::fs::write(dir.path().join("abimee.json"), "{").unwrap();
        // Le shell a posé son piège.
        tokio::time::sleep(Duration::from_millis(200)).await;

        let mut arretes = resume(dir.path()).await;
        arretes.sort_unstable();
        let mut attendus = vec![sage.0.id(), tetu.0.id()];
        attendus.sort_unstable();
        assert_eq!(arretes, attendus);
        while tetu.vit() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert!(!sage.vit());
        assert!(!fiche.exists() && !dir.path().join("abimee.json").exists());

        // La liste de ce serveur-ci suit ses propres agents.
        let suivant = Agent::lancer("exec sleep 30");
        register(Some(suivant.0.id()));
        let chemin = dir.path().join(format!("{}.json", std::process::id()));
        let tenue: Fiche = serde_json::from_slice(&std::fs::read(&chemin).unwrap()).unwrap();
        assert!(tenue.server.vit());
        assert!(tenue.agents.contains(&suivant.chef()));
        // Relue par un autre démarrage, elle est celle d'un vivant.
        assert_eq!(resume(dir.path()).await, Vec::<u32>::new());
        assert!(chemin.exists() && suivant.vit());
    }

    /// Sourd au signal, l'agent est tué, et ce qui vit dans son groupe avec lui.
    #[tokio::test]
    async fn un_agent_sourd_est_tue_avec_son_groupe() {
        let dir = tempfile::tempdir().unwrap();
        let mut agent = tokio::process::Command::new("sh")
            .args(["-c", "trap '' TERM; sleep 300 & echo $! > commande; while :; do sleep 0.05; done"])
            .current_dir(dir.path())
            .process_group(0)
            .spawn()
            .unwrap();
        let numero = dir.path().join("commande");
        while std::fs::read_to_string(&numero).unwrap_or_default().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        terminate(&mut agent).await;
        assert!(agent.try_wait().unwrap().is_some());
        assert!(commande_finie(&numero).await);
    }

    #[tokio::test]
    async fn un_numero_redonne_a_un_autre_programme_n_est_pas_touche() {
        let dir = tempfile::tempdir().unwrap();
        let autre = Agent::lancer("exec sleep 30");
        laisser(dir.path(), mort(999_998), vec![mort(autre.0.id())]);
        assert_eq!(resume(dir.path()).await, Vec::<u32>::new());
        assert!(autre.vit());
    }
}
