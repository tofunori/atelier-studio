//! Un processus vivant, lu dans le système sans lancer de commande : `/proc`
//! sous Linux, `proc_pidinfo` sous macOS.
//!
//! Un fichier d'état retient le numéro d'un processus. Après un plantage ou une
//! coupure de courant, le système a pu redonner ce numéro à un autre programme
//! de l'utilisateur : on ne l'arrête pas sans avoir vérifié qui le porte.

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Process {
    /// Nom du programme.
    pub name: String,
    /// Instant du départ, sous la forme que donne le système. Avec le numéro, il
    /// désigne ce processus et lui seul.
    pub start: String,
}

/// `None` si le processus n'existe plus (un zombie a fini) ou si le système ne
/// dit rien de lui.
pub fn read(pid: u32) -> Option<Process> {
    if pid == 0 {
        return None;
    }
    system::read(pid)
}

#[cfg(target_os = "linux")]
mod system {
    use super::Process;

    pub(super) fn read(pid: u32) -> Option<Process> {
        let ticks = start_ticks(&std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?)?;
        // Les tics comptent depuis le démarrage de la machine.
        let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id").ok()?;
        let program = std::fs::read_link(format!("/proc/{pid}/exe")).ok()?;
        let name = program.file_name()?.to_str()?;
        Some(Process {
            // Une mise à jour a remplacé le programme pendant qu'il tournait.
            name: name.trim_end_matches(" (deleted)").to_string(),
            start: format!("{}:{ticks}", boot.trim()),
        })
    }

    pub(super) fn start_ticks(stat: &str) -> Option<u64> {
        // Le nom, entre parenthèses, peut contenir des espaces et des
        // parenthèses : les champs se comptent après la dernière, au champ 3.
        let mut fields = stat[stat.rfind(')')? + 1..].split_whitespace();
        let state = fields.next()?;
        if matches!(state, "Z" | "X") {
            return None;
        }
        fields.nth(22 - 4)?.parse().ok()
    }
}

#[cfg(target_os = "macos")]
mod system {
    use super::Process;

    pub(super) fn read(pid: u32) -> Option<Process> {
        // SAFETY: structure de nombres et d'octets, valide à zéro.
        let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
        // SAFETY: l'appel écrit au plus `size` octets dans `info`. Un zombie
        // n'est pas trouvé (troisième argument à zéro).
        let read = unsafe {
            libc::proc_pidinfo(
                libc::pid_t::try_from(pid).ok()?,
                libc::PROC_PIDTBSDINFO,
                0,
                (&mut info as *mut libc::proc_bsdinfo).cast(),
                size,
            )
        };
        if read != size {
            return None;
        }
        let name: Vec<u8> = info.pbi_name.iter().take_while(|c| **c != 0).map(|c| *c as u8).collect();
        Some(Process {
            name: String::from_utf8_lossy(&name).into_owned(),
            start: format!("{}.{:06}", info.pbi_start_tvsec, info.pbi_start_tvusec),
        })
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
mod system {
    pub(super) fn read(_pid: u32) -> Option<super::Process> {
        None
    }
}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn un_processus_garde_son_depart_et_le_perd_a_sa_fin() {
        let mut child = Command::new("sleep").arg("30").spawn().unwrap();
        let seen = read(child.id()).unwrap();
        assert_eq!(read(child.id()), Some(seen.clone()));
        assert_ne!(read(std::process::id()).unwrap().start, seen.start);
        child.kill().unwrap();
        // Fini mais pas encore attendu : plus personne n'y travaille.
        while read(child.id()).is_some() {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        child.wait().unwrap();
        assert_eq!(read(child.id()), None);
        assert_eq!(read(0), None);
    }

    #[test]
    fn le_nom_est_celui_du_programme() {
        let program = std::env::current_exe().unwrap();
        let name = program.file_name().unwrap().to_str().unwrap();
        // macOS coupe à 32 octets.
        assert!(name.starts_with(&read(std::process::id()).unwrap().name));
        assert!(!read(std::process::id()).unwrap().name.is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn stat_se_lit_meme_avec_un_nom_a_parentheses() {
        let line = "4242 (py (v3) x) S 1 4242 4242 0 -1 4194560 100 0 0 0 250 50 30 20 20 0 4 0 12345 1000000 2048";
        assert_eq!(system::start_ticks(line), Some(12345));
        assert_eq!(system::start_ticks(&line.replace(") S ", ") Z ")), None);
        assert_eq!(system::start_ticks("4242 (tronqué) S 1"), None);
    }
}
