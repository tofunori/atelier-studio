//! Chaque signe de Word sur le sien dans le .tex.
//!
//! Les mots s'alignent d'abord d'un bout à l'autre du document
//! ([`super::align`]) ; entre deux passages sûrs, les signes se comparent un à
//! un : ponctuation, blancs, morceaux d'équation, citations écrites en clair,
//! numéros de renvoi. Ce que l'auteur a changé depuis l'envoi reste sans
//! réponse.

use super::align;
use super::latex::{Form, Known, Run, worded};
use super::tex::{Kind, TexText};
use super::word::{Doc, Unit, exact, loose, words_of};
use std::collections::HashMap;
use std::ops::Range;

/// Mots qui doivent se suivre des deux côtés pour qu'un passage soit sûr.
const SOLID: usize = 3;
/// Au-delà de tant de couples, un passage réécrit se découpe sur des repères
/// moins sûrs.
const CELLS: usize = 3_000_000;
/// Deux couples qui se suivent des deux côtés.
const NEXT: i32 = 3;

pub(super) struct Located {
    /// Atome de chaque signe de Word.
    pub atom: Vec<Option<usize>>,
    /// Signes de Word de chaque atome.
    pub units: HashMap<usize, Range<usize>>,
    /// Citations et renvois reconnus au passage.
    pub known: Known,
}

/// Un atome du .tex, prêt à comparer.
struct Sign {
    atom: usize,
    kind: Kind,
    exact: String,
    loose: String,
    /// Une ligne vide, un `\\` : jamais un blanc de Word.
    wide: bool,
}

/// Pose les signes de Word sur ceux du .tex.
pub(super) struct Finder<'a> {
    units: &'a [Unit],
    loose: Vec<String>,
    tex: &'a TexText,
    signs: Vec<Sign>,
    /// Citations possibles, par le signe qui suit leur fin.
    runs: HashMap<usize, Vec<Run>>,
    known: Known,
    atom: Vec<Option<usize>>,
}

/// Un blanc qui sépare deux paragraphes ou deux lignes.
pub(super) fn is_break(tex: &TexText, k: usize) -> bool {
    let a = &tex.atoms[k];
    let source = tex.source(a);
    let lines = source.matches('\n').count();
    let after_comment = || k > 0 && tex.atoms[k - 1].kind == Kind::Silent && tex.atoms[k - 1].end == a.start && tex.source(&tex.atoms[k - 1]).ends_with('\n');
    a.kind == Kind::Space && (source.contains("\\\\") || lines > 1 || (lines == 1 && after_comment()))
}

pub(super) fn locate(doc: &Doc, tex: &TexText) -> Located {
    let mut finder = Finder::new(doc, tex);
    finder.run(&doc.para_start);
    let mut back: HashMap<usize, Range<usize>> = HashMap::new();
    for (u, a) in finder.atom.iter().enumerate() {
        if let Some(a) = a {
            back.entry(*a).and_modify(|r| r.end = u + 1).or_insert(u..u + 1);
        }
    }
    finder.learn(&back);
    Located { atom: finder.atom, units: back, known: finder.known }
}

impl<'a> Finder<'a> {
    pub fn new(doc: &'a Doc, tex: &'a TexText) -> Finder<'a> {
        let units = &doc.units;
        let signs: Vec<Sign> = tex
            .atoms
            .iter()
            .enumerate()
            .filter(|(_, a)| a.printed())
            .map(|(k, a)| {
                let exact = if a.kind == Kind::Cite { a.shown.clone() } else { exact(a.kind, &a.shown) };
                Sign { atom: k, kind: a.kind, loose: loose(a.kind, &exact), exact, wide: is_break(tex, k) }
            })
            .collect();
        let known = Known::new(tex);
        let mut runs: HashMap<usize, Vec<Run>> = HashMap::new();
        for p in doc.para_start.windows(2) {
            for end in p[0] + 1..=p[1] {
                let found = known.authors.runs_ending(units, p[0], end);
                if !found.is_empty() {
                    runs.insert(end, found);
                }
            }
        }
        Finder { units, loose: units.iter().map(Unit::loose).collect(), tex, signs, runs, known, atom: vec![None; units.len()] }
    }

    /// Les signes de deux passages qui se répondent, sans regarder ailleurs :
    /// (signe de Word, atome). `None` : trop longs pour les comparer.
    pub fn pairs(&mut self, units: Range<usize>, atoms: &Range<usize>) -> Option<Vec<(usize, usize)>> {
        let rank = |k: usize| self.signs.partition_point(|s| s.atom < k);
        let signs = rank(atoms.start)..rank(atoms.end);
        if units.len() * signs.len() > CELLS {
            return None;
        }
        self.atom[units.clone()].fill(None);
        if !units.is_empty() && !signs.is_empty() {
            self.compare(units.clone(), signs);
        }
        Some(units.filter_map(|u| Some((u, self.atom[u]?))).collect())
    }

    /// `paras` : premier signe de chaque paragraphe, puis la fin.
    fn run(&mut self, paras: &[usize]) {
        // Un titre et le paragraphe qui le suit ne font pas un seul mot.
        let words: Vec<(String, usize, usize)> = paras.windows(2).flat_map(|p| words_of(&self.units[p[0]..p[1]]).into_iter().map(|(w, u, n)| (w, p[0] + u, n))).collect();
        let tokens: Vec<_> = self.tex.tokens.iter().filter(|t| !t.cite).collect();
        let a: Vec<&str> = words.iter().map(|w| w.0.as_str()).collect();
        let b: Vec<&str> = tokens.iter().map(|t| t.word.as_str()).collect();
        let map = align(&a, &b);
        // Rang de chaque atome parmi ceux qui s'impriment.
        let mut rank = vec![0; self.tex.atoms.len()];
        for (r, s) in self.signs.iter().enumerate() {
            rank[s.atom] = r;
        }
        // Couples de mots : (longueur de leur suite, premiers signes, nombre).
        let mut pairs: Vec<(usize, usize, usize, usize)> = Vec::new();
        let mut k = 0;
        while k < map.len() {
            let Some(first) = map[k] else {
                k += 1;
                continue;
            };
            let n = (k..map.len()).take_while(|&x| map[x] == Some(first + x - k)).count();
            for x in 0..n {
                let (_, unit, count) = words[k + x];
                let r = rank[tokens[first + x].atom];
                if (0..count).all(|c| self.signs.get(r + c).is_some_and(|s| s.loose == self.loose[unit + c])) {
                    pairs.push((n, unit, r, count));
                }
            }
            k += n;
        }
        self.between(0..self.units.len(), 0..self.signs.len(), &pairs, SOLID);
    }

    /// Aligne un passage : ses couples sûrs, puis ce qu'il y a entre eux.
    fn between(&mut self, units: Range<usize>, signs: Range<usize>, pairs: &[(usize, usize, usize, usize)], solid: usize) {
        if units.is_empty() || signs.is_empty() {
            return;
        }
        if solid < SOLID && units.len() * signs.len() <= CELLS {
            self.compare(units, signs);
            return;
        }
        if solid == 0 {
            return;
        }
        let (mut u, mut s) = (units.start, signs.start);
        let mut held = pairs.iter().peekable();
        loop {
            while held.peek().is_some_and(|p| p.0 < solid) {
                held.next();
            }
            let next = held.next();
            let (to_u, to_s, count) = next.map_or((units.end, signs.end, 0), |p| (p.1, p.2, p.3));
            let inside: Vec<_> = pairs.iter().skip(pairs.partition_point(|p| p.1 < u)).take_while(|p| p.1 < to_u).copied().collect();
            self.between(u..to_u, s..to_s, &inside, solid - 1);
            for k in 0..count {
                self.atom[to_u + k] = Some(self.signs[to_s + k].atom);
            }
            (u, s) = (to_u + count, to_s + count);
            if next.is_none() {
                return;
            }
        }
    }

    /// Ce que vaut un signe de Word posé sur celui-ci du .tex.
    fn score(&self, u: usize, s: &Sign) -> Option<i32> {
        let unit = &self.units[u];
        let weight = |word: &str| 12 + 4 * word.chars().count().min(8) as i32;
        Some(match (unit.kind, s.kind) {
            (Kind::Space, Kind::Space) if !s.wide => 1,
            (Kind::Word, Kind::Word) if self.loose[u] == s.loose => weight(&s.loose) - if unit.exact == s.exact { 0 } else { 4 },
            (Kind::Mark, Kind::Mark) if self.loose[u] == s.loose => 6 - i32::from(unit.exact != s.exact),
            (Kind::Math, Kind::Math) if unit.exact == s.exact => 24,
            // Une équation récrite par Word reste une équation.
            (Kind::Math, Kind::Math) => 8,
            (Kind::Math, Kind::Word) | (Kind::Word, Kind::Math) if bare_script(&unit.exact) == bare_script(&s.exact) => 12,
            _ => return None,
        })
    }

    /// Ce que valent plusieurs signes de Word, jusqu'à `end`, pour un seul du
    /// .tex : une citation, « S4 » ou « 2.1 » pour un renvoi, « δ¹⁸ ».
    fn wide_scores(&self, from: usize, end: usize, s: &Sign, mut offer: impl FnMut(usize, i32)) {
        let text = |back: usize| if end >= from + back { self.units[end - back].text.as_str() } else { "" };
        let source = self.tex.source(&self.tex.atoms[s.atom]);
        match s.kind {
            Kind::Cite => {
                let keys: Vec<&str> = s.exact.split(',').collect();
                for run in self.runs.get(&end).into_iter().flatten().filter(|r| r.units.start >= from) {
                    let named = keys.iter().filter(|k| run.items.iter().any(|i| self.known.agrees(i, k))).count();
                    // Aucun de ses ouvrages : l'auteur a cité autre chose.
                    if named == 0 && !run.items.is_empty() && keys.iter().all(|k| self.known.is_listed(k)) {
                        continue;
                    }
                    let apart = run.items.len().abs_diff(keys.len());
                    let form = match run.form {
                        Form::Paren => source.starts_with("\\citep") || source.starts_with("\\parencite"),
                        Form::Narrative => source.starts_with("\\citet") || source.starts_with("\\textcite"),
                        Form::Bare => source.starts_with("\\citeal"),
                    };
                    offer(run.units.len(), 40 + run.units.len().min(40) as i32 + 15 * named as i32 + 5 * i32::from(form) - 5 * apart.min(4) as i32);
                }
            }
            Kind::Ref if s.exact.is_empty() => {
                let digits = |back: usize| number(text(back));
                let mut offer = |back: usize, score: i32| {
                    offer(back, score);
                    // « \cref{fig:map} » dit « Fig. 3 » d'un seul tenant.
                    if let Some(at) = worded(self.units, end - back, source).filter(|&at| at >= from) {
                        offer(end - at, score + (end - at) as i32);
                    }
                };
                if digits(1) {
                    offer(1, 20);
                }
                if digits(1) && text(2) == "S" {
                    offer(2, 22);
                }
                // « 2.1 », jusqu'à « 1.0.0.6 ».
                let deep = (1..4).take_while(|n| text(2 * n) == "." && digits(2 * n + 1)).count();
                (1..=deep).filter(|_| digits(1)).for_each(|n| offer(2 * n + 1, 20 + 4 * n as i32));
                if text(1) == ")" && digits(2) {
                    if text(3) == "(" {
                        offer(3, 26);
                    } else if text(3) == "S" && text(4) == "(" {
                        offer(4, 28);
                    }
                }
            }
            // Un texte fixe imprimé par une macro, une équation que Word a
            // écrite en plusieurs morceaux.
            Kind::Ref | Kind::Math => {
                let whole = s.exact.replace(' ', "");
                let mut joined = String::new();
                for back in 1..=end - from {
                    joined.insert_str(0, self.units[end - back].exact.trim());
                    if (back > 1 || s.kind == Kind::Ref) && joined == whole {
                        offer(back, 24.max(whole.len().min(40) as i32));
                    }
                    if !whole.ends_with(&joined) {
                        break;
                    }
                }
            }
            _ => {}
        }
    }

    /// Compare tous les signes de deux passages : la meilleure somme de
    /// couples dans le même ordre, à égalité celle dont les couples se suivent.
    fn compare(&mut self, units: Range<usize>, signs: Range<usize>) {
        const NONE: i32 = i32::MIN / 2;
        let (n, m) = (units.len(), signs.len());
        let w = m + 1;
        // Meilleure somme jusque-là ; la même quand un couple finit juste là ;
        // et ce couple : ses signes de Word, et s'il suit le précédent.
        let mut best = vec![0i32; (n + 1) * w];
        let mut here = vec![NONE; (n + 1) * w];
        let mut back = vec![(0u16, false); (n + 1) * w];
        here[0] = 0;
        for i in 1..=n {
            let u = units.start + i - 1;
            for j in 1..=m {
                let s = &self.signs[signs.start + j - 1];
                let at = i * w + j;
                let mut offer = |count: usize, score: i32| {
                    let from = (i - count) * w + j - 1;
                    let next = here[from] + NEXT > best[from];
                    let total = score + if next { here[from] + NEXT } else { best[from] };
                    if total > here[at] {
                        here[at] = total;
                        back[at] = (count as u16, next);
                    }
                };
                if let Some(score) = self.score(u, s) {
                    offer(1, score);
                }
                if matches!(s.kind, Kind::Cite | Kind::Ref | Kind::Math) {
                    self.wide_scores(units.start, u + 1, s, &mut offer);
                }
                best[at] = here[at].max(best[at - w]).max(best[at - 1]);
            }
        }
        let (mut i, mut j) = (n, m);
        let mut inside = here[n * w + m] + NEXT >= best[n * w + m];
        while i > 0 && j > 0 {
            let at = i * w + j;
            if inside || best[at] == here[at] {
                let (count, next) = back[at];
                for k in 1..=count as usize {
                    self.atom[units.start + i - k] = Some(self.signs[signs.start + j - 1].atom);
                }
                i -= count as usize;
                j -= 1;
                inside = next;
            } else if best[at] == best[at - w] {
                i -= 1;
            } else {
                j -= 1;
            }
        }
    }

    /// Retient comment le projet cite chaque ouvrage et renvoie à chaque
    /// figure, tels que Word les a imprimés.
    fn learn(&mut self, back: &HashMap<usize, Range<usize>>) {
        for (&k, units) in back {
            let a = &self.tex.atoms[k];
            match a.kind {
                Kind::Cite => {
                    let run = self.runs.get(&units.end).into_iter().flatten().find(|r| r.units == *units).cloned();
                    if let Some(run) = run {
                        self.known.learn_cite(&run, a);
                    }
                }
                Kind::Ref if a.shown.is_empty() => {
                    let source = self.tex.source(a);
                    // « Fig. 3 » : le numéro seul.
                    let from = units.clone().rfind(|&u| self.units[u].blank()).map_or(units.start, |u| u + 1);
                    self.known.learn_ref(self.units, from..units.end, source);
                }
                _ => {}
            }
        }
    }
}

fn number(text: &str) -> bool {
    !text.is_empty() && text.len() <= 3 && text.chars().all(|c| c.is_ascii_digit())
}

/// « _2 », « ^2 » et « 2 » : le même signe, avec ou sans sa mise en indice.
fn bare_script(exact: &str) -> &str {
    exact.trim_start_matches(['_', '^'])
}

#[cfg(test)]
mod tests {
    use super::super::word::tests::doc;
    use super::*;
    use std::path::Path;

    /// Le .tex, lu par le relecteur : chaque signe de Word et la source du
    /// signe qui lui répond (« · » : aucun).
    fn pairs(word: &str, tex: &str) -> String {
        let source = tex.to_string();
        let tex = super::super::tex::read_tex(Path::new("/m.tex"), &move |_| Some(source.clone()));
        let doc = doc(&[word]);
        let found = locate(&doc, &tex);
        let mut out: Vec<(String, String)> = Vec::new();
        let mut last = None;
        for (u, a) in doc.units.iter().zip(&found.atom) {
            if a.is_some() && *a == last {
                out.last_mut().unwrap().0.push_str(&u.text);
                continue;
            }
            last = *a;
            out.push((u.text.clone(), a.map_or("·".into(), |a| tex.source(&tex.atoms[a]).to_string())));
        }
        out.iter().filter(|(w, t)| !w.trim().is_empty() && w != t).map(|(w, t)| format!("{w}={t}")).collect::<Vec<_>>().join(" | ")
    }

    #[test]
    fn signs_word_writes_another_way_are_recognised() {
        assert_eq!(pairs("slope of −0.004 (95%, 5\u{a0}°C) – “so”", "slope of $-0.004$ (95\\%, 5~\\textdegree{}C) -- ``so''"), "−=- | %=\\% | °=\\textdegree{} | –=-- | “=`` | ”=''");
        assert_eq!(pairs("9.0 ± 0.9 Gt yr⁻¹ here", "9.0~$\\pm$~0.9~Gt~yr$^{-1}$ here"), "±=\\pm | ⁻¹=^{-1}");
    }

    #[test]
    fn citations_and_references_are_one_sign_each() {
        assert_eq!(
            pairs("darken in summer (Ren et al. 2021; Wang 2020). Following Pu et al. (2019), we", "darken in summer \\citep{Ren_2021,wang2020}. Following \\citet{Pu2019}, we"),
            "(Ren et al. 2021; Wang 2020)=\\citep{Ren_2021,wang2020} | Pu et al. (2019)=\\citet{Pu2019}"
        );
        assert_eq!(
            pairs("dark (soot, Ren et al. 2021; Fig. 1b and S4) ice (Eq. (3))", "dark (soot, \\citealp{Ren_2021}; Fig.~\\ref{fig:map}b and \\ref{fig:s}) ice (Eq.~\\eqref{e})"),
            "Ren et al. 2021=\\citealp{Ren_2021} | 1=\\ref{fig:map} | S4=\\ref{fig:s} | (3)=\\eqref{e}"
        );
    }

    #[test]
    fn what_a_package_prints_is_one_sign() {
        assert_eq!(
            pairs("warmed by 1.3\u{a0}°C and 12 m s⁻¹ there", "warmed by \\SI{1.3}{\\celsius} and \\SI{12}{\\metre\\per\\second} there"),
            "1.3\u{a0}°C=\\SI{1.3}{\\celsius} | 12 m s⁻¹=\\SI{12}{\\metre\\per\\second}"
        );
        // Le mot fait partie du renvoi, sauf si le .tex l'écrit.
        assert_eq!(pairs("melt in Fig. 3 and in Fig. 4", "melt in \\cref{fig:a} and in Fig.~\\ref{fig:b}"), "Fig. 3=\\cref{fig:a} | 4=\\ref{fig:b}");
        assert_eq!(pairs("see Figs. 2, 3 and 4 there", "see \\cref{fig:a,fig:b,fig:c} there"), "Figs. 2, 3 and 4=\\cref{fig:a,fig:b,fig:c}");
        assert_eq!(pairs("the « long » summer", "the \\og long\\fg{} summer"), "« =\\og  |  »=\\fg{}");
    }

    #[test]
    fn what_changed_since_has_no_answer() {
        assert_eq!(pairs("Snow covers ice in early June.", "Snow covers the ice in June."), "early=·");
        assert_eq!(pairs("The old glacier melts, and the ice goes.", "The ice sheet melts, and the snow goes."), "old=· | glacier=· | ice=·");
    }

    #[test]
    fn a_removed_sentence_does_not_borrow_its_neighbours_signs() {
        assert_eq!(pairs("Ice melts. Snow falls. Rain comes.", "Ice melts. Rain comes."), "Snow=· | falls=· | .=·");
    }
}
