//! Temps du moteur sur une bibliothèque inventée.
//! `cargo run --release -p atelier-zotero --features essai --example mesure -- 479 30`
//! (nombre de notices, taille de la base en Mo) ; ou, à la place des deux, un
//! dossier Zotero à lire.

use atelier_zotero::essai::Base;
use atelier_zotero::{cherche, index, reponse, Biblio};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const MOTS: [&str; 40] = [
    "glacier", "albedo", "surface", "melt", "firn", "snow", "density", "refreezing", "station", "energy", "balance", "debris", "layer",
    "winter", "summer", "record", "model", "satellite", "station", "gradient", "wind", "cloud", "dust", "carbon", "ablation", "accumulation",
    "the", "of", "and", "in", "with", "from", "between", "during", "over", "shows", "measured", "remains", "daily", "mean",
];

/// Suite de nombres sans hasard : deux mesures lisent la même bibliothèque.
struct Des(u64);

impl Des {
    fn suivant(&mut self, max: usize) -> usize {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) as usize % max
    }

    fn phrase(&mut self, mots: usize) -> String {
        (0..mots).map(|_| MOTS[self.suivant(MOTS.len())]).collect::<Vec<_>>().join(" ")
    }

    /// Texte d'article : quelques mots partout, beaucoup de mots rares, comme
    /// dans une vraie langue. Lignes courtes, une césure parfois.
    fn texte(&mut self, mots: usize) -> String {
        let mut t = String::new();
        for i in 0..mots {
            let rang = 24_000 / (1 + self.suivant(24_000));
            if rang <= MOTS.len() {
                t.push_str(MOTS[(rang * 17) % MOTS.len()]);
            } else {
                let mut n = rang * 7919 + self.suivant(6) * 104_729;
                for _ in 0..3 {
                    t.push_str(["ra", "lo", "mi", "ten", "sur", "vek", "pol", "ga", "thi", "nor", "des", "cu"][n % 12]);
                    n /= 12;
                }
            }
            t.push_str(if i % 97 == 96 { "-\n" } else if i % 12 == 11 { "\n" } else { " " });
        }
        t
    }
}

fn fabriquer(dossier: &Path, notices: usize, mo: u64) {
    let b = Base::vide(dossier);
    let mut des = Des(20_261_225);
    b.executer("BEGIN");
    let collections: Vec<i64> = (0..60).map(|i| b.collection(1, &format!("COL{i:05}"), &format!("Collection {i}"), (i > 9).then_some(i % 10 + 1), &[])).collect();
    for i in 0..notices {
        let titre = des.phrase(11);
        let n = b.notice("journalArticle", &format!("N{i:07}"), &[
            ("title", &titre), ("date", &format!("{}-03-00 03", 1980 + des.suivant(46))), ("publicationTitle", ["Journal of Invented Glaciology", "Invented Cryosphere"][i % 2]),
            ("DOI", &format!("10.5555/mesure.{i}")), ("abstractNote", &des.phrase(180)), ("volume", "12"), ("url", &format!("https://example.org/{i}")), ("language", "en"),
        ]);
        for _ in 0..1 + des.suivant(6) {
            let nom = format!("Auteur{}", des.suivant(900));
            b.auteur(n, "author", "A.", &nom);
        }
        for _ in 0..des.suivant(4) {
            let c = collections[des.suivant(60)];
            b.executer(&format!("INSERT OR IGNORE INTO collectionItems (collectionID, itemID) VALUES ({c}, {n})"));
        }
        for j in 0..des.suivant(4) {
            b.tag(n, &format!("étiquette {}", (i * 7 + j * 31) % 120), j == 2);
        }
        if i % 5 == 0 {
            continue;
        }
        let texte = des.texte(9_000);
        let pdf = b.pdf(n, &format!("P{i:07}"), &format!("Auteur - 2020 - {i}.pdf"), Some(&texte));
        for j in 0..des.suivant(4) {
            b.annotation(pdf, &format!("A{i:05}{j:02}"), 1, j as i64, &des.phrase(16), if j == 0 { "À revoir" } else { "" });
        }
    }
    b.executer("CREATE TABLE remplissage (x BLOB); COMMIT");
    let taille = || fs::metadata(dossier.join("zotero.sqlite")).unwrap().len();
    while taille() < mo * 1_000_000 {
        b.executer("BEGIN; INSERT INTO remplissage SELECT randomblob(4000) FROM items LIMIT 250; COMMIT");
    }
}

/// Médiane et pire de plusieurs passages.
fn mesurer(nom: &str, passages: usize, mut quoi: impl FnMut(usize) -> String) {
    let mut temps: Vec<Duration> = Vec::new();
    let mut dit = String::new();
    for i in 0..passages {
        let debut = Instant::now();
        dit = quoi(i);
        temps.push(debut.elapsed());
    }
    temps.sort();
    let ms = |d: Duration| d.as_secs_f64() * 1000.0;
    println!("{nom:<34} médiane {:>8.2} ms   pire {:>8.2} ms   {dit}", ms(temps[passages / 2]), ms(temps[passages - 1]));
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let travail = std::env::temp_dir().join(format!("atelier-mesure-{}", std::process::id()));
    let zotero = match args.first().map(PathBuf::from) {
        Some(d) if d.is_dir() => d,
        _ => {
            let lu = |i: usize, defaut| args.get(i).and_then(|a| a.parse().ok()).unwrap_or(defaut);
            fabriquer(&travail.join("Zotero"), lu(0, 479), lu(1, 30) as u64);
            travail.join("Zotero")
        }
    };
    let app = |i: usize| travail.join(format!("app{i}"));

    // Un dossier neuf à chaque fois : la copie et la lecture sont entières.
    mesurer("copie et catalogue", 9, |i| {
        let cat = Biblio::new(&zotero, &app(i)).catalogue().unwrap();
        format!("{} notices", cat.notices.len())
    });
    let b = Biblio::new(&zotero, &app(0));
    let revision = b.revision();
    let json = |connue: Option<&str>| reponse::bibliotheque(&b, connue, |r| serde_json::to_string(r).unwrap());
    mesurer("zoteroLibrary inchangée", 50, |_| json(Some(&revision)));
    mesurer("zoteroLibrary complète", 20, |_| format!("{} Ko", json(None).len() / 1000));
    let cat = b.catalogue().unwrap();
    let premier = cat.notices.iter().max_by_key(|n| n.pieces.iter().map(|p| p.annotations.len()).sum::<usize>()).unwrap();
    mesurer("zoteroArticle", 50, |_| {
        let a = reponse::article(&b, &premier.cle, premier.bibliotheque).unwrap();
        format!("{} octets", serde_json::to_string(&a).unwrap().len())
    });
    mesurer("index du texte, tout", 1, |_| format!("{} PDF", index::mettre_a_jour(&b, || true).unwrap().lus));
    mesurer("index du texte, rien à refaire", 9, |_| format!("{} PDF", index::mettre_a_jour(&b, || true).unwrap().lus));
    println!("index : {} Ko", fs::metadata(b.app().join(index::BASE)).unwrap().len() / 1000);
    let questions = std::env::var("QUESTIONS").unwrap_or_else(|_| "albedo|surface albedo|refreezing meltwater firn|\"energy balance\"|the|al|a|snow densi".into());
    for q in questions.split('|') {
        mesurer(&format!("zoteroFind « {q} »"), 15, |_| {
            let t = cherche::trouver(&b, q, 50).unwrap();
            format!("{} articles, {} annotés, {} Ko", t.text_total, t.annotations_total, serde_json::to_string(&t).unwrap().len() / 1000)
        });
    }
    let _ = fs::remove_dir_all(&travail);
}
