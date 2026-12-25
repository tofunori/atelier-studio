//! Le même travail sur plusieurs PDF à la fois.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::thread;

/// `faire` sur chaque élément, à `bras` au plus ; l'ordre est gardé.
pub fn pour_chacun<T: Sync, R: Send>(liste: &[T], bras: usize, faire: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let suivant = AtomicUsize::new(0);
    let faits: Mutex<Vec<(usize, R)>> = Mutex::new(Vec::with_capacity(liste.len()));
    let travailler = || loop {
        let i = suivant.fetch_add(1, Ordering::Relaxed);
        let Some(un) = liste.get(i) else { break };
        let fait = faire(un);
        faits.lock().unwrap_or_else(|e| e.into_inner()).push((i, fait));
    };
    let bras = thread::available_parallelism().map_or(2, |n| n.get()).min(bras).min(liste.len());
    thread::scope(|s| {
        for _ in 1..bras {
            s.spawn(travailler);
        }
        travailler();
    });
    let mut faits = faits.into_inner().unwrap_or_else(|e| e.into_inner());
    faits.sort_by_key(|(i, _)| *i);
    faits.into_iter().map(|(_, r)| r).collect()
}

#[cfg(test)]
mod tests {
    use super::pour_chacun;

    #[test]
    fn garde_l_ordre_et_ne_saute_rien() {
        let liste: Vec<usize> = (0..200).collect();
        assert_eq!(pour_chacun(&liste, 8, |n| n * 2), liste.iter().map(|n| n * 2).collect::<Vec<_>>());
        assert!(pour_chacun(&[0u8; 0], 8, |n| *n).is_empty());
    }
}
