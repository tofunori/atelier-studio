//! Sa retouche mot à mot, telle que l'éditeur la montre : d'un mot gardé au
//! suivant, tout ce qu'il retire, puis tout ce qu'il ajoute.

use std::ops::Range;

/// Au-delà (mots d'avant × mots d'après), la phrase entière est remplacée.
const MOST: usize = 250_000;
/// Un mot gardé aussi court (« of », « the »), seul entre deux passages
/// remplacés, hacherait la phrase : il part avec eux.
const LONE: usize = 3;

/// Un mot gardé : son rang avant, son rang après.
type Pair = (usize, usize);

/// ("", texte gardé), ("-", retiré), ("+", ajouté), sans espace au bord de ce
/// qui est retiré ou ajouté.
pub(super) fn word_diff(before: &str, after: &str) -> Vec<(&'static str, String)> {
    let (old, new) = (words(before), words(after));
    let kept = if old.len() * new.len() > MOST { Vec::new() } else { kept(before, &old, after, &new) };
    let mut out: Vec<(&'static str, String)> = Vec::new();
    let mut push = |op: &'static str, text: &str| match out.last_mut() {
        _ if text.is_empty() => {}
        Some((last, so_far)) if *last == op => so_far.push_str(text),
        _ => out.push((op, text.to_string())),
    };
    let (mut x, mut y) = (0, 0);
    for (i, j) in kept {
        for (op, text) in gap(&before[x..old[i].start], &after[y..new[j].start]) {
            push(op, text);
        }
        push("", &after[new[j].clone()]);
        (x, y) = (old[i].end, new[j].end);
    }
    for (op, text) in gap(&before[x..], &after[y..]) {
        push(op, text);
    }
    out
}

/// Ce qui sépare deux mots gardés, avant et après.
fn gap<'a>(gone: &'a str, come: &'a str) -> [(&'static str, &'a str); 4] {
    let around = if come.trim().is_empty() { gone } else { come };
    if around.trim().is_empty() {
        return [("", come), ("-", ""), ("+", ""), ("", "")];
    }
    let head = &around[..around.len() - around.trim_start().len()];
    let tail = &around[around.trim_end().len()..];
    [("", head), ("-", gone.trim()), ("+", come.trim()), ("", tail)]
}

/// Les mots d'une phrase, et un à un les signes qui les bordent ; « 0.05 » et
/// « x=2 » restent d'un tenant.
fn words(text: &str) -> Vec<Range<usize>> {
    let sign = |c: char| !c.is_alphanumeric();
    let mut out = Vec::new();
    let mut at = 0;
    for chunk in text.split_inclusive(char::is_whitespace) {
        let bare = chunk.trim_end();
        let word = bare.trim_matches(sign);
        let start = if word.is_empty() { bare.len() } else { bare.len() - bare.trim_start_matches(sign).len() };
        let signs = |from: usize, to: usize| bare[from..to].char_indices().map(move |(i, c)| from + i..from + i + c.len_utf8());
        let all = signs(0, start).chain([start..start + word.len()]).chain(signs(start + word.len(), bare.len()));
        out.extend(all.filter(|r| !r.is_empty()).map(|r| at + r.start..at + r.end));
        at += chunk.len();
    }
    out
}

/// Les mots gardés : la plus longue suite commune, comptée en lettres.
fn kept(before: &str, old: &[Range<usize>], after: &str, new: &[Range<usize>]) -> Vec<Pair> {
    let same = |i: usize, j: usize| before[old[i].clone()] == after[new[j].clone()];
    let mut best = vec![vec![0; new.len() + 1]; old.len() + 1];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            best[i][j] = if same(i, j) { best[i + 1][j + 1] + old[i].len() } else { best[i + 1][j].max(best[i][j + 1]) };
        }
    }
    let mut pairs = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < old.len() && j < new.len() {
        if same(i, j) {
            pairs.push((i, j));
            (i, j) = (i + 1, j + 1);
        } else if best[i + 1][j] >= best[i][j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    let runs: Vec<&[Pair]> = pairs.chunk_by(|a, b| (a.0 + 1, a.1 + 1) == *b).collect();
    let end = |run: &[Pair]| run.last().map_or((0, 0), |(i, j)| (i + 1, j + 1));
    let replaced = |from: Pair, to: Pair| from.0 < to.0 && from.1 < to.1;
    let lone = |n: &usize| {
        let left = n.checked_sub(1).map_or((0, 0), |n| end(runs[n]));
        let right = runs.get(n + 1).map_or((old.len(), new.len()), |run| run[0]);
        let letters: usize = runs[*n].iter().map(|(i, _)| old[*i].len()).sum();
        letters <= LONE && replaced(left, runs[*n][0]) && replaced(end(runs[*n]), right)
    };
    (0..runs.len()).filter(|n| !lone(n)).flat_map(|n| runs[n].to_vec()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Sa retouche en une ligne : « Snow [-covers-][+hides+] the ice. »
    fn shown(before: &str, after: &str) -> String {
        word_diff(before, after)
            .iter()
            .map(|(op, text)| match *op {
                "" => text.clone(),
                op => format!("[{op}{text}{op}]"),
            })
            .collect()
    }

    #[test]
    fn what_goes_is_said_before_what_comes() {
        assert_eq!(shown("Snow covers the ice.", "Snow hides the ice."), "Snow [-covers-][+hides+] the ice.");
        assert_eq!(shown("Snow is often on the ice.", "Snow covers up much ice."), "Snow [-is often on the-][+covers up much+] ice.");
        assert_eq!(
            shown("The snow line rose on average by 4.2 m per year until 2024.", "The snow line at the end of summer rose by 4.2 m per year on average until 2024."),
            "The snow line [+at the end of summer+] rose [-on average-] by 4.2 m per year [+on average+] until 2024."
        );
    }

    #[test]
    fn a_lone_small_word_goes_with_what_surrounds_it() {
        assert_eq!(shown("Most of the rise happened late.", "Much of this climb happened late."), "[-Most of the rise-][+Much of this climb+] happened late.");
        // Rien n'est remplacé de part et d'autre : il reste.
        assert_eq!(shown("Most of the rise happened late.", "Most of the steady rise happened late."), "Most of the [+steady+] rise happened late.");
        assert_eq!(shown("a b c d", "x b y d"), "[-a b c-][+x b y+] d");
        assert_eq!(shown("Glaciers darken here", "Volcanoes darken now"), "[-Glaciers-][+Volcanoes+] darken [-here-][+now+]");
    }

    #[test]
    fn punctuation_and_spaces_stay_out_of_the_words() {
        assert_eq!(shown("In summer the ice darkens.", "In summer, the ice darkens."), "In summer[+,+] the ice darkens.");
        assert_eq!(shown("The ice darkens (slowly).", "The ice darkens."), "The ice darkens [-(slowly)-].");
        assert_eq!(shown("Values below 0.05 are removed", "Values below 0.5 are removed."), "Values below [-0.05-][+0.5+] are removed[+.+]");
        // Une espace changée en insécable n'est pas une retouche.
        assert_eq!(shown("See Fig. 1 here", "See Fig.\u{a0}1 there"), "See Fig.\u{a0}1 [-here-][+there+]");
        assert_eq!(shown("", "A new sentence."), "[+A new sentence.+]");
        assert_eq!(shown("An old sentence.", ""), "[-An old sentence.-]");
    }
}
