//! Écrit les faux programmes que les essais lancent.
//!
//! Écrit par l'essai lui-même, le fichier peut rester ouvert un instant dans un
//! processus qu'un essai voisin est en train de lancer, et Linux refuse alors
//! de l'exécuter (« Text file busy »). Écrit par un `sh` déjà terminé, il n'est
//! plus ouvert nulle part.
use std::path::Path;

#[cfg(unix)]
pub(crate) fn ecrire(chemin: &Path, script: &str) {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let mut sh = Command::new("/bin/sh")
        .args(["-c", "cat > \"$1\" && chmod 755 \"$1\"", "sh"])
        .arg(chemin)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    sh.stdin.take().unwrap().write_all(script.as_bytes()).unwrap();
    assert!(sh.wait().unwrap().success(), "écrire {}", chemin.display());
}

#[cfg(not(unix))]
pub(crate) fn ecrire(chemin: &Path, script: &str) {
    std::fs::write(chemin, script).unwrap();
}

#[cfg(all(test, unix))]
mod tests {
    use std::process::Command;

    /// Plusieurs essais écrivent et lancent leur faux programme en même temps.
    #[test]
    fn un_faux_programme_se_lance_pendant_que_les_voisins_lancent_les_leurs() {
        let dir = tempfile::tempdir().unwrap();
        std::thread::scope(|s| {
            for fil in 0..8 {
                let dir = dir.path();
                s.spawn(move || {
                    for tour in 0..40 {
                        let bin = dir.join(format!("faux-{fil}-{tour}"));
                        super::ecrire(&bin, "#!/bin/sh\nexit 0\n");
                        let fini = Command::new(&bin).status();
                        assert!(fini.as_ref().is_ok_and(|x| x.success()), "{fini:?}");
                    }
                });
            }
        });
    }
}
