//! Bout en bout avec un vrai Python (sauté s'il n'y en a pas sur la machine).

use atelier_kernel::{KernelError, KernelManager, RunRequest};
use std::path::{Path, PathBuf};
use std::time::Duration;

fn python() -> Option<PathBuf> {
    let out = std::process::Command::new("python3")
        .args(["-c", "import sys; print(sys.executable)"])
        .output()
        .ok()?;
    let p = PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
    p.is_file().then_some(p)
}

fn req<'a>(thread: &'a str, cwd: &'a Path, env: Option<&'a str>, code: &'a str) -> RunRequest<'a> {
    RunRequest {
        thread_id: thread,
        cwd,
        env,
        default_env: None,
        code,
        wait: Duration::from_secs(20),
        turn_id: Some("tour-1"),
        purpose: None,
        author: None,
        from_cell: None,
        resumed_from: None,
    }
}

#[tokio::test]
async fn les_variables_survivent_d_une_cellule_a_l_autre() {
    let Some(py) = python() else {
        eprintln!("pas de python3 : test sauté");
        return;
    };
    let py = py.display().to_string();
    let data = tempfile::tempdir().unwrap();
    let projet = tempfile::tempdir().unwrap();
    let m = KernelManager::new(data.path(), data.path());

    let r = m
        .run(req(
            "fil",
            projet.path(),
            Some(&py),
            "x = 21\nprint('bonjour')\nx * 2",
        ))
        .await
        .unwrap();
    assert!(r.finished);
    assert!(r.note.as_deref().unwrap().starts_with("Noyau démarré"));
    assert_eq!(r.cell["status"], "ok");
    assert_eq!(r.cell["stdout"], "bonjour\n");
    assert_eq!(r.cell["result"], "42");

    // Même noyau : x est encore là, et le fichier écrit est relevé.
    let r = m
        .run(req(
            "fil",
            projet.path(),
            None,
            "open('sortie.csv', 'w').write(str(x))\nimport os\nos.write(1, b'c\\n')",
        ))
        .await
        .unwrap();
    assert_eq!(r.cell["status"], "ok", "{}", r.cell);
    assert!(r.note.is_none());
    let ecrit = r.cell["filesWritten"][0].as_str().unwrap();
    assert!(ecrit.ends_with("sortie.csv"), "{ecrit}");
    assert_eq!(r.cell["cell"], 2);

    let vars = m.variables("fil").await.unwrap();
    let noms: Vec<&str> = vars
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["name"].as_str().unwrap())
        .collect();
    assert!(noms.contains(&"x"), "{noms:?}");
    assert!(
        !noms.contains(&"os"),
        "les modules ne sont pas des variables"
    );

    // Erreur : trace limitée au code de l'agent.
    let r = m.run(req("fil", projet.path(), None, "1/0")).await.unwrap();
    assert_eq!(r.cell["status"], "error");
    assert_eq!(r.cell["error"]["ename"], "ZeroDivisionError");
    let tb = r.cell["error"]["traceback"].as_str().unwrap();
    assert!(tb.contains("<cellule 3>"), "{tb}");
    assert!(!tb.contains("atelier_noyau"), "{tb}");

    // Le journal garde les trois cellules.
    let cells = m.journal().list("fil", 10);
    assert_eq!(cells.len(), 3);
    assert_eq!(cells[1].files_written.len(), 1);
    assert_eq!(cells[0].turn_id.as_deref(), Some("tour-1"));

    m.shutdown_all().await;
}

#[tokio::test]
async fn une_longue_cellule_rend_la_main_puis_s_interrompt() {
    let Some(py) = python() else {
        return;
    };
    let py = py.display().to_string();
    let data = tempfile::tempdir().unwrap();
    let projet = tempfile::tempdir().unwrap();
    let m = KernelManager::new(data.path(), data.path());
    let mut r = req(
        "fil",
        projet.path(),
        Some(&py),
        "import time\nprint('debut')\ntime.sleep(60)",
    );
    r.wait = Duration::from_millis(800);
    let out = m.run(r).await.unwrap();
    assert!(!out.finished);
    assert_eq!(out.cell["status"], "running");

    let busy = m
        .run(req("fil", projet.path(), None, "1"))
        .await
        .unwrap_err();
    assert_eq!(busy, KernelError::Busy(1));
    assert_eq!(m.status("fil").busy_cell, Some(1));

    assert_eq!(m.interrupt("fil").await.unwrap(), Some(1));
    let fin = m.wait("fil", 1, Duration::from_secs(10)).await.unwrap();
    assert_eq!(
        fin.cell["error"]["ename"], "KeyboardInterrupt",
        "{}",
        fin.cell
    );

    // Le noyau survit à l'interruption.
    let r = m
        .run(req("fil", projet.path(), None, "2 + 2"))
        .await
        .unwrap();
    assert_eq!(r.cell["result"], "4");
    m.shutdown_all().await;
}

#[tokio::test]
async fn un_noyau_mort_est_relance_et_le_dit() {
    let Some(py) = python() else {
        return;
    };
    let py = py.display().to_string();
    let data = tempfile::tempdir().unwrap();
    let projet = tempfile::tempdir().unwrap();
    let m = KernelManager::new(data.path(), data.path());
    m.run(req("fil", projet.path(), Some(&py), "a = 1"))
        .await
        .unwrap();
    let r = m
        .run(req("fil", projet.path(), None, "import os\nos._exit(3)"))
        .await
        .unwrap();
    assert_eq!(r.cell["error"]["ename"], "NoyauArrete", "{}", r.cell);
    let r = m
        .run(req("fil", projet.path(), Some(&py), "'a' in globals()"))
        .await
        .unwrap();
    assert!(r
        .note
        .as_deref()
        .unwrap()
        .contains("variables sont perdues"));
    assert_eq!(r.cell["result"], "False");
    assert_eq!(
        r.cell["cell"], 3,
        "la numérotation continue après une relance"
    );
    m.shutdown_all().await;
}

#[tokio::test]
async fn l_inactivite_arrete_le_noyau_mais_pas_un_calcul_en_cours() {
    let Some(py) = python() else {
        return;
    };
    let py = py.display().to_string();
    let data = tempfile::tempdir().unwrap();
    let projet = tempfile::tempdir().unwrap();
    let m = KernelManager::new(data.path(), data.path());
    m.run(req("calme", projet.path(), Some(&py), "1"))
        .await
        .unwrap();
    let mut long = req(
        "occupe",
        projet.path(),
        Some(&py),
        "import time; time.sleep(30)",
    );
    long.wait = Duration::from_millis(300);
    m.run(long).await.unwrap();
    let arretes = m.reap_idle(Duration::ZERO).await;
    assert_eq!(arretes, vec!["calme".to_string()]);
    assert!(m.status("occupe").running);
    m.shutdown_all().await;
}

#[tokio::test]
async fn les_figures_restees_ouvertes_sont_captees_hors_des_fichiers_ecrits() {
    let Some(py) = python() else {
        eprintln!("pas de python3 : test sauté");
        return;
    };
    let py = py.display().to_string();
    let data = tempfile::tempdir().unwrap();
    let projet = tempfile::tempdir().unwrap();
    let m = KernelManager::new(data.path(), data.path());
    // Faux pyplot (matplotlib n'est pas requis pour tester le pilote) : deux
    // figures ouvertes, que le pilote doit enregistrer puis fermer.
    let code = r#"
import sys, types
plt = types.ModuleType("matplotlib.pyplot")
ouvertes = [1, 2]
class Fig:
    def __init__(self, n): self.n = n
    def savefig(self, chemin, **kw): open(chemin, "w").write("png %d" % self.n)
plt.get_fignums = lambda: list(ouvertes)
plt.figure = lambda n: Fig(n)
plt.close = lambda quoi: ouvertes.clear()
sys.modules["matplotlib.pyplot"] = plt
"#;
    let r = m
        .run(req("fil", projet.path(), Some(&py), code))
        .await
        .unwrap();
    assert_eq!(r.cell["status"], "ok", "{}", r.cell);
    let figures: Vec<String> = serde_json::from_value(r.cell["figures"].clone()).unwrap();
    assert_eq!(figures.len(), 2, "{}", r.cell);
    let dossier = m.figures_dir("fil");
    assert!(figures[0].starts_with(&dossier.display().to_string()));
    assert_eq!(std::fs::read_to_string(&figures[1]).unwrap(), "png 2");
    assert!(r.cell.get("filesWritten").is_none(), "les PNG ne sont pas des écritures de la cellule");

    // Fermées : la cellule suivante n'en recapte aucune.
    let r = m.run(req("fil", projet.path(), None, "1")).await.unwrap();
    assert!(r.cell.get("figures").is_none(), "{}", r.cell);

    // Une figure copiée dans le projet rejoint les écritures de sa cellule.
    let copie = projet.path().join("figure.png").display().to_string();
    assert!(m.journal().add_written("fil", 1, &copie).unwrap());
    let cellules = m.journal().list("fil", 10);
    assert_eq!(cellules.len(), 2, "la cellule réécrite remplace l'ancienne");
    assert_eq!(cellules[0].files_written, vec![copie.clone()]);
    assert_eq!(m.journal().writers_of("fil", &copie)[0].id, 1);
    m.shutdown_all().await;
}

/// Un `.venv` qui est un lien (environnement partagé, NAS) : Python ouvre ses
/// bibliothèques par le lien, elles ne sont pas pour autant des données lues.
#[cfg(unix)]
#[tokio::test]
async fn les_sources_d_un_env_derriere_un_lien_ne_sont_pas_des_donnees_lues() {
    let Some(py) = python() else {
        return;
    };
    let data = tempfile::tempdir().unwrap();
    // Hors de /tmp, que le pilote ignore comme dossier temporaire.
    let lieu = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let projet = lieu.path().join("projet");
    let env_reel = lieu.path().join("env-partage");
    std::fs::create_dir_all(&projet).unwrap();
    let cree = std::process::Command::new(&py)
        .args(["-m", "venv", "--without-pip"])
        .arg(&env_reel)
        .status();
    if !matches!(cree, Ok(s) if s.success()) {
        eprintln!("module venv absent : test sauté");
        return;
    }
    let site = std::process::Command::new(env_reel.join("bin/python"))
        .args(["-c", "import sysconfig; print(sysconfig.get_path('purelib'))"])
        .output()
        .unwrap();
    let site = PathBuf::from(String::from_utf8_lossy(&site.stdout).trim());
    std::fs::write(site.join("mabib.py"), "def moyenne(v):\n    return sum(v) / len(v)\n").unwrap();
    std::os::unix::fs::symlink(&env_reel, projet.join(".venv")).unwrap();
    std::fs::write(projet.join("panel.csv"), "1\n2\n").unwrap();
    let avant = std::time::SystemTime::now() - Duration::from_secs(3600);
    std::fs::File::options()
        .write(true)
        .open(projet.join("panel.csv"))
        .unwrap()
        .set_modified(avant)
        .unwrap();

    let m = KernelManager::new(data.path(), data.path());
    let r = m
        .run(req(
            "fil",
            &projet,
            None,
            concat!(
                "import ast, mabib\n",
                "try:\n    ast.parse('a b')\nexcept SyntaxError:\n    pass\n",
                "mabib.moyenne([int(x) for x in open('panel.csv')])",
            ),
        ))
        .await
        .unwrap();
    assert_eq!(r.cell["status"], "ok", "{}", r.cell);
    let cells = m.journal().list("fil", 1);
    assert!(cells[0].env.contains(".venv"), "{}", cells[0].env);
    let lus: Vec<&str> = cells[0]
        .files_read
        .iter()
        .map(|f| f.rsplit('/').next().unwrap())
        .collect();
    assert_eq!(lus, vec!["panel.csv"], "{:?}", cells[0].files_read);
    m.shutdown_all().await;
}

#[tokio::test]
async fn lignee_des_variables_et_empreintes_des_donnees() {
    let Some(py) = python() else {
        return;
    };
    let py = py.display().to_string();
    let data = tempfile::tempdir().unwrap();
    // Hors de /tmp, que le pilote ignore comme dossier temporaire.
    let projet = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let panel = projet.path().join("panel.csv");
    std::fs::write(&panel, "a\n1\n2\n").unwrap();
    // Assez ancien pour ne pas passer pour une écriture de la cellule.
    let avant = std::time::SystemTime::now() - Duration::from_secs(3600);
    std::fs::File::options().write(true).open(&panel).unwrap().set_modified(avant).unwrap();
    let m = KernelManager::new(data.path(), data.path());
    let mut r = req("fil", projet.path(), Some(&py), "lignes = open('panel.csv').read().split()\nn = len(lignes)");
    r.purpose = Some("Charger le panel");
    m.run(r).await.unwrap();
    m.run(req("fil", projet.path(), None, "lignes.append('3')\ntotal = n + 1"))
        .await
        .unwrap();
    let cells = m.journal().list("fil", 10);
    assert_eq!(cells[0].purpose.as_deref(), Some("Charger le panel"));
    let lin = cells[0].lineage.as_ref().unwrap();
    assert_eq!(lin.created, vec!["lignes", "n"]);
    let lin = cells[1].lineage.as_ref().unwrap();
    assert_eq!(lin.created, vec!["total"]);
    assert_eq!(lin.modified, vec!["lignes"]);
    let uses: Vec<(String, Option<u64>)> = lin.uses.iter().map(|u| (u.name.clone(), u.cell)).collect();
    assert_eq!(uses, vec![("lignes".into(), Some(1)), ("n".into(), Some(1))]);
    assert_eq!(cells[0].session, cells[1].session);

    // Empreinte du fichier lu, puis « Données modifiées depuis ».
    let print = &cells[0].prints[0];
    assert!(print.path.ends_with("panel.csv") && print.sha256.is_some(), "{print:?}");
    assert!(m.panel_cells("fil", 10)[0].get("stale").is_none());
    std::fs::write(projet.path().join("panel.csv"), "a\n1\n2\n9\n").unwrap();
    assert_eq!(m.panel_cells("fil", 10)[0]["stale"][0]["state"], "modified");

    // Les variables portent leur origine.
    let vars = m.variables("fil").await.unwrap();
    let lignes = vars.as_array().unwrap().iter().find(|v| v["name"] == "lignes").unwrap();
    assert_eq!(lignes["origin"]["created"], 1);
    assert_eq!(lignes["origin"]["modified"], 2);
    assert_eq!(m.journal().verify_chain("fil").broken_at, None);
    m.shutdown_all().await;
}

/// « utilise i [1] » n'a de sens que si la cellule lit vraiment le `i` d'avant :
/// ni la variable d'une boucle ou d'une compréhension, ni un argument, ni un nom
/// que la cellule vient de refaire.
#[tokio::test]
async fn une_cellule_n_utilise_que_les_variables_d_avant_elle() {
    let Some(py) = python() else {
        return;
    };
    let py = py.display().to_string();
    let data = tempfile::tempdir().unwrap();
    let m = KernelManager::new(data.path(), data.path());
    m.run(req("fil", data.path(), Some(&py), "i, base, seuil = 3, 10, 0\nlignes = [1, 2]\nbilan = {'a': 1}\nserie = [5]"))
        .await
        .unwrap();
    let masques = r#"carres = [i * i for i in range(4) if i]
paires = {i: base for i, base in enumerate('ab')}
bilan = {'b': 2}
cles = list(bilan)
for serie in ([1], [2]):
    serie.append(0)
def plus(base, *seuil):
    i = base + len(lignes)
    return i, seuil
trie = sorted(lignes, key=lambda i: -i)
try:
    i = plus(1)
except ValueError as erreur:
    i = None
print(i)"#;
    m.run(req("fil", data.path(), None, masques)).await.unwrap();
    m.run(req("fil", data.path(), None, "bilan = dict(bilan, c=3)\nif base:\n    seuil = 1\nlignes.append(seuil)\nserie += [1]"))
        .await
        .unwrap();
    // Mille termes : l'arbre a mille étages, la lecture ne s'y perd pas.
    let somme = format!("total = {}", vec!["base"; 1000].join(" + "));
    m.run(req("fil", data.path(), None, &somme)).await.unwrap();
    let cells = m.journal().list("fil", 10);
    assert!(cells.iter().all(|c| c.status == "ok"), "{cells:?}");
    let uses = |i: usize| -> Vec<(String, Option<u64>)> {
        cells[i].lineage.as_ref().unwrap().uses.iter().map(|u| (u.name.clone(), u.cell)).collect()
    };
    assert_eq!(uses(1), vec![("lignes".into(), Some(1))]);
    assert!(cells[1].lineage.as_ref().unwrap().modified.is_empty(), "{:?}", cells[1].lineage);
    assert_eq!(
        uses(2),
        vec![("base".into(), Some(1)), ("bilan".into(), Some(2)), ("lignes".into(), Some(1)), ("serie".into(), Some(2)), ("seuil".into(), Some(1))],
    );
    assert_eq!(cells[2].lineage.as_ref().unwrap().modified, vec!["lignes", "serie"]);
    assert_eq!(uses(3), vec![("base".into(), Some(1))]);
    m.shutdown_all().await;
}

#[tokio::test]
async fn rejouer_a_neuf_compare_et_reconstruit_l_etat() {
    let Some(py) = python() else {
        return;
    };
    let py = py.display().to_string();
    let data = tempfile::tempdir().unwrap();
    let projet = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let m = KernelManager::new(data.path(), data.path());
    m.run(req("fil", projet.path(), Some(&py), "x = 20\nprint(x + 1)"))
        .await
        .unwrap();
    m.run(req("fil", projet.path(), None, "open('sortie.txt', 'w').write(str(x))\nx * 2"))
        .await
        .unwrap();
    m.run(req("fil", projet.path(), None, "import random\nprint(random.random())"))
        .await
        .unwrap();
    m.run(req("fil", projet.path(), None, "1/0")).await.unwrap();
    // L'utilisateur a retouché le fichier produit : le rejeu ne doit pas
    // l'écraser.
    std::fs::write(projet.path().join("sortie.txt"), "retouche").unwrap();
    m.shutdown("fil").await;

    let summary = m.replay("fil", projet.path(), |_, _, _| {}).await.unwrap();
    assert_eq!(summary.total, 3, "la cellule en erreur ne compte pas : {summary:?}");
    assert_eq!(summary.differs, 1, "le tirage aléatoire diffère : {summary:?}");
    assert_eq!(summary.skipped, 1, "la cellule en erreur n'est pas rejouée");
    assert_eq!(summary.same + summary.files, 2, "{summary:?}");
    assert!(summary.adopted, "aucun noyau ne tournait : le rejeu le remplace");
    assert_eq!(std::fs::read_to_string(projet.path().join("sortie.txt")).unwrap(), "retouche");

    let cells = m.journal().list("fil", 10);
    assert_eq!(cells.len(), 4, "les marques remplacent les cellules, sans doublon");
    assert_eq!(cells[0].replay.as_ref().unwrap().status, "same");
    assert_eq!(cells[2].replay.as_ref().unwrap().status, "differs");
    assert_eq!(cells[3].replay.as_ref().unwrap().status, "skipped");

    // L'état est revenu : x existe dans le noyau adopté.
    let r = m.run(req("fil", projet.path(), None, "x")).await.unwrap();
    assert_eq!(r.cell["result"], "20");
    assert!(r.note.is_none(), "pas de redémarrage : le noyau rejoué sert");

    // Cellule relancée à la main d'après la 2.
    let mut user = req("fil", projet.path(), None, "x * 3");
    user.author = Some("user");
    user.from_cell = Some(2);
    m.run(user).await.unwrap();
    let last = m.journal().list("fil", 1).pop().unwrap();
    assert_eq!(last.author.as_deref(), Some("user"));
    let panel = m.panel_cells("fil", 1);
    assert_eq!(panel[0]["fromDiff"]["added"][0], "x * 3");

    let py_export = m.export("fil", "Essai", false).unwrap();
    assert!(py_export.contains("# %% [6]"), "{py_export}");
    assert!(py_export.contains("(modifiée à la main d'après [2])"), "{py_export}");
    m.shutdown_all().await;
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[tokio::test]
async fn l_etat_du_noyau_porte_sa_memoire_et_son_processeur() {
    let Some(py) = python() else {
        return;
    };
    let py = py.display().to_string();
    let data = tempfile::tempdir().unwrap();
    let projet = tempfile::tempdir().unwrap();
    let m = KernelManager::new(data.path(), data.path());
    assert!(m.status("fil").rss_bytes.is_none(), "pas de noyau, pas de relevé");
    m.run(req("fil", projet.path(), Some(&py), "x = 1"))
        .await
        .unwrap();
    let avant = m.status("fil");
    let rss_avant = avant.rss_bytes.unwrap();
    assert!(rss_avant > 1024 * 1024, "{avant:?}");
    assert_eq!(avant.processes, Some(1));
    assert!(avant.cpu_seconds.is_some());
    assert!(avant.cpu_percent.is_none(), "le pour cent demande deux relevés");
    // Premier relevé : il part vers le panneau ; rien n'a bougé ensuite.
    assert_eq!(m.usage_updates(), vec!["fil".to_string()]);
    assert!(m.usage_updates().is_empty());

    // 64 Mo écrits en mémoire, une demi-seconde de processeur et un
    // sous-processus : le relevé suivant (pas avant une seconde) les voit.
    // La boucle compte le temps processeur, pas l'horloge : sur une machine
    // chargée, une demi-seconde d'horloge ne donne pas toujours 0,3 s de calcul.
    let code = "import subprocess, sys, time\n\
gros = b'x' * (64 * 1024 * 1024)\n\
fin = time.process_time() + 0.5\n\
while time.process_time() < fin: pass\n\
enfant = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])";
    let r = m.run(req("fil", projet.path(), None, code)).await.unwrap();
    assert_eq!(r.cell["status"], "ok", "{}", r.cell);
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let apres = m.status("fil");
    assert!(
        apres.rss_bytes.unwrap() >= rss_avant + 48 * 1024 * 1024,
        "{avant:?} puis {apres:?}"
    );
    assert!(
        apres.cpu_seconds.unwrap() >= avant.cpu_seconds.unwrap() + 0.3,
        "{avant:?} puis {apres:?}"
    );
    assert!(apres.cpu_percent.unwrap() > 0.0, "{apres:?}");
    assert_eq!(apres.processes, Some(2), "le sous-processus est compté");
    assert_eq!(m.usage_updates(), vec!["fil".to_string()]);

    // Champs en plus de ceux que le panneau lit déjà, sous ces noms.
    let json = serde_json::to_value(&apres).unwrap();
    assert!(json["rssBytes"].as_u64().unwrap() > 0, "{json}");
    assert!(json["cpuSeconds"].is_number() && json["cpuPercent"].is_number(), "{json}");
    assert_eq!(json["processes"], 2);
    assert_eq!(json["running"], true);
    m.shutdown_all().await;
    assert!(m.status("fil").rss_bytes.is_none());
}

#[tokio::test]
async fn un_noyau_fauche_pour_inactivite_previent_a_la_cellule_suivante() {
    let Some(py) = python() else {
        return;
    };
    let py = py.display().to_string();
    let data = tempfile::tempdir().unwrap();
    let projet = tempfile::tempdir().unwrap();
    let m = KernelManager::new(data.path(), data.path());
    let r = m
        .run(req("fil", projet.path(), Some(&py), "a = 1"))
        .await
        .unwrap();
    assert!(r.warning.is_none(), "premier démarrage : rien n'est perdu");
    m.run(req("fil", projet.path(), None, "b = a + 1"))
        .await
        .unwrap();

    assert_eq!(m.reap_idle(Duration::ZERO).await, vec!["fil".to_string()]);
    // Le panneau et l'agent savent pourquoi le noyau ne tourne plus.
    let etat = m.status("fil");
    assert!(!etat.running);
    assert_eq!(etat.last_stop.as_ref().unwrap().reason, "idle");
    let erreur = m.variables("fil").await.unwrap_err().message();
    assert!(
        erreur.starts_with("no_kernel") && erreur.contains("inactivité") && erreur.contains("perdues"),
        "{erreur}"
    );

    // La cellule suivante tourne dans un noyau neuf, et le dit d'abord.
    let r = m
        .run(req("fil", projet.path(), None, "'a' in globals()"))
        .await
        .unwrap();
    assert_eq!(r.cell["result"], "False");
    assert_eq!(r.cell["cell"], 3);
    let note = r.note.as_deref().unwrap();
    assert!(note.starts_with("Noyau relancé") && note.contains("inactivité"), "{note}");
    let attention = r.warning.as_deref().unwrap();
    for attendu in ["noyau neuf", "inactivité", "cellules 1 à 2", "Reprends d'abord"] {
        assert!(attention.contains(attendu), "« {attendu} » manque : {attention}");
    }
    let texte = serde_json::to_value(&r).unwrap().to_string();
    assert!(
        texte.starts_with("{\"attention\":"),
        "l'avertissement ouvre la réponse : {texte}"
    );
    assert!(m.status("fil").last_stop.is_none(), "un noyau tourne de nouveau");

    // Dit une fois : la cellule d'après n'a plus rien à signaler.
    let r = m.run(req("fil", projet.path(), None, "1")).await.unwrap();
    assert!(r.warning.is_none() && r.note.is_none());

    // Arrêt demandé par l'utilisateur, qui relance ensuite lui-même une
    // cellule : elle démarre le noyau, mais l'avertissement attend l'agent.
    assert!(m.shutdown("fil").await);
    assert_eq!(m.status("fil").last_stop.unwrap().reason, "requested");
    let mut main = req("fil", projet.path(), None, "c = 3");
    main.author = Some("user");
    let r = m.run(main).await.unwrap();
    assert!(r.note.as_deref().unwrap().starts_with("Noyau relancé"));
    assert!(r.warning.is_none(), "une cellule lancée à la main n'emporte pas l'avertissement");
    let r = m.run(req("fil", projet.path(), None, "1")).await.unwrap();
    assert!(r.note.is_none());
    let attention = r.warning.as_deref().unwrap();
    assert!(
        attention.contains("arrêté ou redémarré à la demande") && attention.contains("cellules 1 à 4"),
        "{attention}"
    );
    m.shutdown_all().await;

    // Atelier relancé : aucun arrêt noté, mais le journal a des cellules.
    let relance = KernelManager::new(data.path(), data.path());
    let r = relance
        .run(req("fil", projet.path(), Some(&py), "1"))
        .await
        .unwrap();
    let attention = r.warning.as_deref().unwrap();
    assert!(
        attention.contains("Atelier a été relancé") && attention.contains("cellules 1 à 6"),
        "{attention}"
    );
    // Redémarrage demandé par l'agent : il le sait, la cellule suivante se
    // tait. Demandé au panneau : elle le lui dit.
    relance
        .restart("fil", projet.path(), Some(&py), None, true)
        .await
        .unwrap();
    let r = relance
        .run(req("fil", projet.path(), None, "1"))
        .await
        .unwrap();
    assert!(r.warning.is_none() && r.note.is_none());
    relance
        .restart("fil", projet.path(), Some(&py), None, false)
        .await
        .unwrap();
    let r = relance
        .run(req("fil", projet.path(), None, "1"))
        .await
        .unwrap();
    assert!(r.warning.as_deref().unwrap().contains("noyau neuf"));
    relance.shutdown_all().await;
}

/// Pilote en mode riche (cahier sans ipykernel) : display(), IPython.display
/// (vrai ou réduit), résultat envoyé comme sortie riche, « ; », !commande.
/// Et en mode simple (outil Python du chat), display() écrit son texte.
#[test]
fn le_pilote_riche_imite_ipython() {
    use std::io::{BufRead, BufReader, Write};
    let Some(py) = python() else {
        eprintln!("pas de python3 : test sauté");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let pilote = dir.path().join("atelier_noyau.py");
    std::fs::write(&pilote, atelier_kernel::DRIVER_SOURCE).unwrap();
    let mut enfant = std::process::Command::new(py)
        .arg("-u")
        .arg(&pilote)
        .current_dir(dir.path())
        .env("MPLBACKEND", "module://atelier_inline")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let mut entree = enfant.stdin.take().unwrap();
    let mut sortie = BufReader::new(enfant.stdout.take().unwrap()).lines();
    let mut lire = move || -> serde_json::Value {
        serde_json::from_str(&sortie.next().unwrap().unwrap()).unwrap()
    };
    assert_eq!(lire()["t"], "ready");
    let mut cellule = |id: u64, code: &str, riche: bool| -> Vec<serde_json::Value> {
        let req = serde_json::json!({ "op": "exec", "id": id, "code": code, "rich": riche });
        writeln!(entree, "{req}").unwrap();
        let mut messages = Vec::new();
        loop {
            let m = lire();
            let fini = m["t"] == "done";
            messages.push(m);
            if fini {
                return messages;
            }
        }
    };
    let affichages = |ms: &[serde_json::Value]| -> Vec<serde_json::Value> {
        ms.iter().filter(|m| m["t"] == "display").cloned().collect()
    };
    let texte = |ms: &[serde_json::Value]| -> String {
        ms.iter()
            .filter(|m| m["t"] == "stream")
            .filter_map(|m| m["text"].as_str())
            .collect()
    };

    let ms = cellule(1, "display('a')", true);
    let d = affichages(&ms);
    assert_eq!(d.len(), 1, "{ms:?}");
    assert_eq!(d[0]["data"]["text/plain"], "'a'");
    assert_eq!(ms.last().unwrap()["status"], "ok");

    let ms = cellule(
        2,
        "from IPython.display import HTML\ndisplay(HTML('<b>x</b>'))",
        true,
    );
    let d = affichages(&ms);
    assert_eq!(d.len(), 1, "{ms:?}");
    assert_eq!(d[0]["data"]["text/html"], "<b>x</b>");

    let ms = cellule(
        3,
        "class T:\n    def _repr_html_(self):\n        return '<i>t</i>'\nT()",
        true,
    );
    let d = affichages(&ms);
    assert_eq!(d.len(), 1, "{ms:?}");
    assert_eq!(d[0]["result"], true);
    assert_eq!(d[0]["data"]["text/html"], "<i>t</i>");

    let ms = cellule(4, "1 + 1;", true);
    assert!(affichages(&ms).is_empty(), "{ms:?}");
    assert!(ms.last().unwrap()["result"].is_null(), "{ms:?}");

    let ms = cellule(5, "!echo coquille", true);
    assert_eq!(texte(&ms).trim(), "coquille", "{ms:?}");

    let ms = cellule(6, "%timeit 1", true);
    let fin = ms.last().unwrap();
    assert_eq!(fin["status"], "error");
    assert!(
        fin["error"]["evalue"]
            .as_str()
            .unwrap()
            .contains("ipykernel"),
        "{fin}"
    );

    // Mode simple (chat) : display() écrit dans la sortie, sans message riche.
    let ms = cellule(7, "display('b')", false);
    assert!(affichages(&ms).is_empty(), "{ms:?}");
    assert_eq!(texte(&ms), "'b'\n");

    let _ = enfant.kill();
}
