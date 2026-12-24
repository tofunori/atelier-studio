//! Les erreurs de compilation en clair.
//!
//! TeX dit en anglais où il s'est arrêté, pas où est la faute : une accolade
//! oubliée dans un chapitre est signalée à la dernière ligne du document
//! principal. Ici, un message connu devient une phrase, la place du mot en
//! cause, et une correction quand elle est évidente. Un message inconnu reste
//! tel que TeX l'a écrit.

mod entries;
mod files;
mod names;
mod sources;

use crate::tex_log::{Compile, Issue, Severity};
use regex::{Captures, Regex};
use sources::{Source, Sources};
use std::{collections::HashSet, ops::Range, path::Path, rc::Rc, sync::LazyLock};

pub use sources::Place;

/// Texte et code LaTeX en alternance, le texte d'abord : « Commande inconnue : »,
/// `\foo`.
pub type Words = Vec<String>;

/// Ce que veut dire un message, où est la faute, et quoi faire.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Fault {
    pub text: Words,
    pub hint: Words,
    pub place: Option<Place>,
    /// Ce qui remplacerait le mot à cette place.
    pub fix: Option<String>,
}

/// `Commande inconnue : `{}`` : le code entre accents graves, chaque `{}`
/// remplacé par la valeur suivante.
fn words(template: &str, values: &[&str]) -> Words {
    let mut values = values.iter();
    let mut words: Words = template
        .split('`')
        .map(|piece| {
            let mut parts = piece.split("{}");
            let mut said = parts.next().unwrap_or_default().to_string();
            for part in parts {
                said.push_str(values.next().unwrap_or(&""));
                said.push_str(part);
            }
            said
        })
        .collect();
    if words.last().is_some_and(String::is_empty) {
        words.pop();
    }
    words
}

impl Fault {
    fn new(text: &str, values: &[&str]) -> Self {
        Self {
            text: words(text, values),
            ..Self::default()
        }
    }

    fn hint(mut self, text: &str, values: &[&str]) -> Self {
        self.hint = words(text, values);
        self
    }

    fn at(mut self, place: impl Into<Option<Place>>) -> Self {
        self.place = place.into();
        self
    }

    fn fix(mut self, fix: impl Into<String>) -> Self {
        self.fix = Some(fix.into());
        self
    }

    /// « Vouliez-vous dire … ? », avec la correction quand il n'y en a qu'une.
    fn meant(self, names: &[String]) -> Self {
        match names {
            [only] => self
                .hint("Vouliez-vous dire `{}` ?", &[only])
                .fix(only.clone()),
            [one, other] => self.hint("Vouliez-vous dire `{}` ou `{}` ?", &[one, other]),
            _ => self,
        }
    }
}

/// Un problème de la compilation, expliqué quand on sait le faire.
pub struct Explained {
    pub issue: Issue,
    pub fault: Option<Fault>,
}

/// Explique les problèmes de la compilation de `root`.
pub fn explain(root: &Path, compile: Compile) -> Vec<Explained> {
    let dir = root.parent().unwrap_or_else(|| Path::new("."));
    let sources = Sources::new(root, dir, compile.opened);
    let failed = compile
        .issues
        .iter()
        .any(|issue| issue.severity == Severity::Error);
    let mut seen = HashSet::new();
    let mut explained: Vec<Explained> = compile
        .issues
        .into_iter()
        .filter(|issue| !HARMLESS.is_match(&issue.message) && !barely_over(&issue.message))
        // Arrêtée en route, une compilation ne connaît pas encore les renvois
        // des chapitres suivants.
        .filter(|issue| !failed || !files::may_come_later(issue, &sources))
        .map(|issue| Explained {
            fault: Case::new(&issue, &sources).explain(),
            issue,
        })
        .collect();
    files::said_once(&mut explained);
    explained.retain(|one| {
        one.fault.as_ref().is_none_or(|fault| {
            let place = fault
                .place
                .clone()
                .map(|place| (place.file, place.line, place.from));
            seen.insert((
                fault.text.clone(),
                place.or(one
                    .issue
                    .file
                    .clone()
                    .zip(one.issue.line)
                    .map(|(file, line)| (file, line, 0))),
            ))
        })
    });
    explained
}

/// Ce qui ne demande rien à l'auteur : le journal le garde, la liste non.
static HARMLESS: LazyLock<Regex> = LazyLock::new(|| {
    pattern(concat!(
        r"^Underfull |^Text page \S+ contains only floats|float specifier changed to|^Rerun to get|[Rr]erun to get |Please \(?re\)?run ",
        r"|^File `[^']+' has changed|^Command \S+\s+has changed|^Foreign command |is \*deprecated\*|^Difference \(\d+\) between bookmark levels"
    ))
});

/// Moins d'un millimètre dans la marge ne se voit pas.
fn barely_over(message: &str) -> bool {
    static SIZE: LazyLock<Regex> = LazyLock::new(|| pattern(r"^Overfull \\[hv]box \(([\d.]+)pt "));
    let size = SIZE
        .captures(message)
        .and_then(|found| millimetres(&found[1]));
    size.is_some_and(|size| size < 1.0)
}

fn pattern(source: &str) -> Regex {
    Regex::new(source).expect("motif d'un message TeX")
}

/// Un message, et l'endroit où TeX s'est arrêté.
struct Case<'a> {
    issue: &'a Issue,
    sources: &'a Sources<'a>,
    /// Le fichier qu'il lisait, quand l'auteur l'a écrit.
    source: Option<Rc<Source>>,
    line: u32,
    stop: usize,
}

type Rule = fn(&Case, &Captures) -> Option<Fault>;

impl<'a> Case<'a> {
    fn new(issue: &'a Issue, sources: &'a Sources<'a>) -> Self {
        let line = issue.line.unwrap_or(0);
        let read = issue.context.read.as_deref();
        if let Some(file) = issue.file.as_deref().filter(|file| file.ends_with(".bbl"))
            && let Some((source, stop)) = sources.behind(file, line, read.unwrap_or_default())
        {
            let line = source.line_of(stop);
            return Self {
                issue,
                sources,
                source: Some(source),
                line,
                stop,
            };
        }
        let source = issue
            .file
            .as_deref()
            .filter(|file| sources.is_mine(file))
            .and_then(|file| sources.get(file));
        let stop = source.as_ref().map_or(0, |source| {
            let end = source.line(line).map_or(source.text.len(), |span| span.end);
            read.and_then(|read| source.stopped_at(line, read))
                .unwrap_or(end)
        });
        Self {
            issue,
            sources,
            source,
            line,
            stop,
        }
    }

    fn explain(&self) -> Option<Fault> {
        RULES
            .iter()
            .find_map(|(message, rule)| rule(self, &message.captures(&self.issue.message)?))
    }

    /// Jusqu'où TeX avait lu, dans la ligne ou dans le texte qu'il tenait déjà
    /// (une note, une légende, une rangée d'équations).
    fn reached(&self) -> Option<(&Rc<Source>, usize)> {
        let source = self.source.as_ref()?;
        let held = self.issue.context.held.as_deref();
        let held = held.and_then(|held| source.held_until(self.stop, held));
        Some((source, held.unwrap_or(self.stop)))
    }

    /// Le mot sur lequel il s'est arrêté.
    fn word(&self) -> Option<Place> {
        let (source, stop) = self.reached()?;
        source.word_before(stop).map(|span| source.place(span))
    }

    /// Le dernier `found` avant l'arrêt.
    fn last(&self, found: &str) -> Option<(Rc<Source>, Range<usize>)> {
        let (source, stop) = self.reached()?;
        let span = source.last(&pattern(found), stop)?;
        Some((source.clone(), span))
    }

    fn last_place(&self, found: &str) -> Option<Place> {
        self.last(found).map(|(source, span)| source.place(span))
    }

    /// Le dernier `found` avant l'arrêt ; sinon, le premier du document.
    fn find(&self, found: &str) -> Option<(Rc<Source>, Range<usize>)> {
        self.last(found).or_else(|| {
            let found = pattern(found);
            let mut files = self.sources.chapters().iter();
            files.find_map(|source| Some((source.clone(), source.next(&found, 0)?)))
        })
    }

    fn find_place(&self, found: &str) -> Option<Place> {
        self.find(found).map(|(source, span)| source.place(span))
    }
}

/// Règles, de la plus précise à la plus large : la première qui sait répondre
/// l'emporte.
static RULES: LazyLock<Vec<(Regex, Rule)>> = LazyLock::new(|| {
    let rules: &[(&str, Rule)] = &[
        (
            r"^Undefined control sequence: \\([A-Za-z@]+)$",
            unknown_command,
        ),
        (
            r"^LaTeX Error: Environment (\S*) undefined",
            unknown_environment,
        ),
        // Formules.
        (r"^Missing \$ inserted", outside_a_formula),
        (
            r"Error: \\([A-Za-z]+) allowed only in math mode",
            |case, found| {
                let (source, span) = case.find(&format!(r"(\\{})(?:[^A-Za-z]|$)", &found[1]))?;
                Some(stray(&source, span))
            },
        ),
        (
            r"^Missing \} inserted|\\verb illegal in (?:command )?argument",
            |case, _| {
                let (source, stop) = case.reached()?;
                let from = source.paragraph(stop);
                if let Some(brace) = source
                    .formulas(from, stop)
                    .brace
                    .or_else(|| source.open_braces(from, stop).pop())
                {
                    return Some(never_closed(source, brace));
                }
                let place = case.last_place(r"(\\verb)[^A-Za-z]");
                let fault = Fault::new("`\\verb` dans l'argument d'une commande", &[])
                    .hint("Utilisez `\\texttt{…}`", &[]);
                place.map(|place| fault.at(place))
            },
        ),
        (r"^Extra \}, or forgotten \$|^Too many \}'s", |case, _| {
            Some(
                Fault::new("Accolade `}` en trop", &[])
                    .hint("Retirez-la, ou ouvrez `{` avant elle", &[])
                    .at(case.word()),
            )
        }),
        (r"^Argument of (\\\S+?) ?has an extra \}", |case, _| {
            Some(
                Fault::new("Accolade `}` en trop", &[])
                    .hint("Retirez-la, ou ouvrez `{` avant elle", &[])
                    .at(case.last_place(r"\}")),
            )
        }),
        (r"^Missing \{ inserted", |case, _| {
            let (source, span) = case
                .last(r"([_^])\s*(?:\$|\\end|\\\)|\\\]|\}|&|\\\\)")
                .or_else(|| case.last(r"([_^])\s*$"))?;
            let sign = source.text[span.clone()].to_string();
            Some(Fault::new("Il manque quelque chose après `{}`", &[&sign]).at(source.place(span)))
        }),
        (r"^Display math should end with \$\$", |case, _| {
            Some(
                Fault::new("Formule ouverte par `$$`, fermée par `$`", &[])
                    .at(case.word())
                    .fix("$$"),
            )
        }),
        (r"^Missing \\right\. inserted", |case, _| {
            let (source, span) = case.last(r"\\left(?:\\[A-Za-z]+|\\.|[^A-Za-z\s])")?;
            let opened = source.text[span.clone()].to_string();
            let closed = match opened.trim_start_matches("\\left") {
                "(" => "\\right)",
                "[" => "\\right]",
                "\\{" => "\\right\\}",
                "|" => "\\right|",
                "\\langle" => "\\right\\rangle",
                _ => "\\right.",
            };
            Some(
                Fault::new("`{}` jamais refermé", &[&opened])
                    .hint("Il manque `{}`", &[closed])
                    .at(source.place(span)),
            )
        }),
        (r"^Extra \\right", |case, _| {
            let place = case.last_place(r"\\right(?:\\[A-Za-z]+|\\.|[^A-Za-z\s])");
            Some(Fault::new("`\\right` sans `\\left`", &[]).at(place))
        }),
        (r"^Missing delimiter", |case, _| {
            let (source, span) = case.last(r"\\(?:left|right|[bB]igg?[lrm]?)(?:[^A-Za-z]|$)")?;
            let command = source.text[span.start..]
                .split(|c: char| !c.is_ascii_alphabetic() && c != '\\')
                .next()?
                .to_string();
            let span = span.start..span.start + command.len();
            let hint = "Écrivez par exemple `{}(`, ou `{}.` pour n'en montrer aucune";
            Some(
                Fault::new("Il manque la parenthèse après `{}`", &[&command])
                    .hint(hint, &[&command, &command])
                    .at(source.place(span)),
            )
        }),
        (r"^Double (superscript|subscript)", |case, found| {
            let (what, one, two) = if &found[1] == "superscript" {
                ("exposants", "x^{a}^{b}", "x^{a b}")
            } else {
                ("indices", "x_{a}_{b}", "x_{a b}")
            };
            let hint = "Écrivez `{}` au lieu de `{}`";
            Some(
                Fault::new("Deux {} à la suite", &[what])
                    .hint(hint, &[two, one])
                    .at(case.word()),
            )
        }),
        (r"Bad math environment delimiter", |case, _| {
            let (source, stop) = case.reached()?;
            let span = source.word_before(stop)?;
            let sign = source.text[span.clone()].to_string();
            let fault = match sign.as_str() {
                "\\]" | "\\)" => {
                    let opener = if sign == "\\]" { "\\[" } else { "\\(" };
                    Fault::new("`{}` sans `{}` avant lui", &[&sign, opener])
                }
                _ => Fault::new("`{}` dans une formule déjà ouverte", &[&sign]),
            };
            Some(fault.at(source.place(span)))
        }),
        (r"Erroneous nesting of equation structures", |case, _| {
            let (source, span) = case.last(r"\\end\{([A-Za-z]+\*?)\}")?;
            let name = source.text[span.clone()].to_string();
            let begin = pattern(&format!(r"(\\begin\{{{}\}})", regex::escape(&name)));
            let place = source
                .last(&begin, span.start)
                .map(|span| source.place(span));
            let inner = if name.starts_with("gather") {
                "gathered"
            } else {
                "aligned"
            };
            Some(
                Fault::new("`{}` dans une autre équation", &[&name])
                    .hint("Utilisez `{}` à l'intérieur", &[inner])
                    .at(place),
            )
        }),
        (r"Multiple \\label's: label '([^']+)'", |case, _| {
            let (source, span) = case.last(r"\\label")?;
            let argument =
                sources::braced(&source.text[span.end..]).map_or(0, |argument| argument.end);
            let place = source.place(span.start..span.end + argument);
            Some(
                Fault::new("Deux étiquettes pour une seule équation", &[])
                    .hint("Gardez un seul `\\label`", &[])
                    .at(place),
            )
        }),
        (r"^Ambiguous; you need another", |case, _| {
            Some(
                Fault::new("`\\over` deux fois dans la même formule", &[])
                    .hint("Écrivez plutôt `\\frac{a}{b}`", &[])
                    .at(case.word()),
            )
        }),
        // Tableaux.
        (r"^Misplaced \\noalign", |case, _| {
            let (source, span) =
                case.last(r"\\(?:hline|[a-z]*rule|cline|addlinespace|specialrule|noalign)")?;
            let rule = source.text[span.clone()].to_string();
            let fault = Fault::new("`{}` au milieu d'une rangée", &[&rule]);
            Some(
                fault
                    .hint("Il manque `\\\\` avant", &[])
                    .at(source.place(span))
                    .fix(format!("\\\\ {rule}")),
            )
        }),
        (r"^Misplaced alignment tab character &", |case, _| {
            Some(
                Fault::new("`&` hors d'un tableau", &[])
                    .hint("Écrivez `\\&` pour l'afficher", &[])
                    .at(case.word())
                    .fix("\\&"),
            )
        }),
        (r"^Extra alignment tab has been changed", too_many_columns),
        (r"^Misplaced \\omit", |case, _| {
            let place = case.last_place(r"\\multicolumn");
            Some(
                Fault::new("`\\multicolumn` au milieu d'une cellule", &[])
                    .hint("Il doit la commencer : mettez `&` avant", &[])
                    .at(place),
            )
        }),
        (r"Illegal pream-token \((.*?)\)", |case, found| {
            let kind = &found[1];
            let (source, span) = columns(case)?;
            let at = source.text[span.clone()]
                .find(kind)
                .map_or(span.clone(), |at| {
                    span.start + at..span.start + at + kind.len()
                });
            Some(
                Fault::new("Type de colonne inconnu : `{}`", &[kind])
                    .hint("Les types courants sont `l`, `c`, `r` et `p{3cm}`", &[])
                    .at(source.place(at)),
            )
        }),
        (
            r"^You can't use `macro parameter character #'",
            |case, _| {
                Some(
                    Fault::new("`#` seul dans le texte", &[])
                        .hint("Écrivez `\\#` pour l'afficher", &[])
                        .at(case.word())
                        .fix("\\#"),
                )
            },
        ),
        (
            r"^Illegal parameter number in definition of (\\\S+?)\.?$",
            |case, found| {
                let place = case.last_place(r"#").or_else(|| case.word());
                Some(Fault::new("`#` mal placé dans la définition de `{}`", &[&found[1]]).at(place))
            },
        ),
        // Accolades et arguments.
        (
            r"^(?:Paragraph ended before|File ended while scanning (?:use|definition|text) of) (\S+)",
            argument_without_end,
        ),
        (
            r"^Incomplete (\\if\S*); all text was ignored after line (\d+)",
            |case, found| left_open(case, &found[1], found[2].parse().ok()?),
        ),
        (
            r"^\\end occurred when (\\if\S*) on line (\d+) was incomplete",
            |case, found| left_open(case, &found[1], found[2].parse().ok()?),
        ),
        (
            r"^\\end occurred inside a group.* entered at line (\d+)",
            |case, found| {
                let line = found[1].parse().ok()?;
                let (source, brace) = case.sources.chapters().iter().find_map(|source| {
                    let end = source.line(line)?.end;
                    let brace = source
                        .open_braces(0, source.text.len())
                        .into_iter()
                        .next()?;
                    (brace <= end && source.line_of(brace) == line).then(|| (source.clone(), brace))
                })?;
                Some(never_closed(&source, brace))
            },
        ),
        (r"Error: \\verb ended by end of line", |case, _| {
            let (source, span) = case.last(r"\\verb\*?[^A-Za-z\s]")?;
            let mark = source.text[span.clone()].chars().next_back()?.to_string();
            Some(
                Fault::new("`\\verb` jamais refermé", &[])
                    .hint("Il manque `{}` sur la même ligne", &[&mark])
                    .at(source.place(span)),
            )
        }),
        (r"^Illegal unit of measure", |case, _| {
            let place = case
                .last_place(r"([-+]?[\d.,]+)\s*[}\]]?\s*$")
                .or_else(|| case.word());
            Some(
                Fault::new("Longueur sans unité", &[])
                    .hint("Ajoutez-en une : `2cm`, `10pt`, `1em`", &[])
                    .at(place),
            )
        }),
        (r"^Missing number, treated as zero", |case, _| {
            Some(Fault::new("Il manque un nombre", &[]).at(case.word()))
        }),
        (
            r"^Use of (\\\S+?) doesn't match its definition",
            |case, found| {
                let place =
                    case.last_place(&format!(r"({})(?:[^A-Za-z]|$)", regex::escape(&found[1])));
                Some(Fault::new("`{}` n'est pas suivi de ce qu'il attend", &[&found[1]]).at(place))
            },
        ),
        (r"^TeX capacity exceeded, sorry \[(.*)\]", |case, found| {
            let (source, span) = case.last(r"(\\[A-Za-z]+)")?;
            let name = source.text[span.clone()].to_string();
            let itself = case
                .sources
                .definition(&name[1..])
                .is_some_and(|(source, body)| {
                    pattern(&format!(r"{}(?:[^A-Za-z]|$)", regex::escape(&name)))
                        .is_match(&source.text[body])
                });
            Some(if itself {
                Fault::new("`{}` s'appelle elle-même sans fin", &[&name]).at(source.place(span))
            } else {
                Fault::new("TeX a manqué de mémoire (`{}`)", &[&found[1]]).at(source.place(span))
            })
        }),
        // Listes et environnements.
        (
            r"\\begin\{([^{}]+)\} on input line (\d+) ended by \\end\{([^{}]*)\}",
            wrong_end,
        ),
        (
            r"\\begin\{document\} ended by \\end\{([^{}]*)\}",
            |case, found| {
                let name = &found[1];
                let place = case.last_place(&format!(r"(\\end\s*\{{{}\}})", regex::escape(name)));
                Some(
                    Fault::new("`\\end{{}}` en trop", &[name])
                        .hint("Aucun `\\begin{{}}` ouvert avant lui", &[name])
                        .at(place),
                )
            },
        ),
        (
            r"Error: Something's wrong--perhaps a missing \\item",
            |case, _| {
                let list =
                    r"(\\begin\{(?:itemize|enumerate|description|list|thebibliography)\*?\})";
                Some(
                    Fault::new("Liste qui ne commence pas par `\\item`", &[])
                        .at(case.last_place(list)),
                )
            },
        ),
        (r"Error: Lonely \\item", |case, _| {
            Some(
                Fault::new("`\\item` hors d'une liste", &[])
                    .hint("Il manque `\\begin{itemize}`", &[])
                    .at(case.last_place(r"\\item")),
            )
        }),
        (r"Error: Too deeply nested", |case, _| {
            let place = case.last_place(r"(\\begin\{[a-z]+\})");
            Some(
                Fault::new("Listes trop imbriquées", &[])
                    .hint("LaTeX en accepte quatre du même genre", &[])
                    .at(place),
            )
        }),
        (r"Error: There's no line here to end", |case, _| {
            let place = case.last_place(r"(\\\\|\\newline)");
            Some(
                Fault::new("`\\\\` sans ligne à terminer", &[])
                    .hint("Retirez-le, ou espacez avec `\\vspace`", &[])
                    .at(place),
            )
        }),
        (r"Error: \\caption outside float", |case, _| {
            let hint = "Placez-la dans `figure` ou `table`";
            Some(
                Fault::new("Légende hors d'une figure ou d'un tableau", &[])
                    .hint(hint, &[])
                    .at(case.last_place(r"\\caption")),
            )
        }),
        (r"Error: Not in outer par mode", |case, _| {
            let (source, span) = case.last(r"\\begin\{([a-z]+\*?)\}")?;
            let name = source.text[span.clone()].to_string();
            Some(
                Fault::new("`{}` ne peut pas être placé dans ce cadre", &[&name])
                    .at(source.place(span)),
            )
        }),
        (r"Error: Too many unprocessed floats", |_, _| {
            Some(
                Fault::new("Trop de figures attendent leur place", &[])
                    .hint("Ajoutez `\\clearpage` entre elles", &[]),
            )
        }),
        (r"Error: Unknown float option `(.*?)'", |case, found| {
            let fault = Fault::new("Option de placement inconnue : `{}`", &[&found[1]]);
            let place = case.last_place(r"\\begin\{(?:figure|table)\*?\}\[([^\]]*)");
            Some(
                if &found[1] == "H" {
                    fault.hint("Il manque `\\usepackage{float}`", &[])
                } else {
                    fault
                }
                .at(place),
            )
        }),
        (r"Error: Counter too large", |case, _| {
            Some(
                Fault::new("Trop d'éléments pour être numérotés par des lettres", &[])
                    .at(case.word()),
            )
        }),
        // Préambule.
        (r"Error: Can be used only in preamble", |case, _| {
            let (source, span) = case.last(r"(\\[A-Za-z]+)")?;
            let command = source.text[span.clone()].to_string();
            let hint = "Placez-la avant `\\begin{document}`";
            Some(
                Fault::new("`{}` après le début du document", &[&command])
                    .hint(hint, &[])
                    .at(source.place(span)),
            )
        }),
        (r"Error: Missing \\begin\{document\}", |case, _| {
            static BEGIN: LazyLock<Regex> = LazyLock::new(|| pattern(r"\\begin\s*\{document\}"));
            let begun = case
                .sources
                .chapters()
                .iter()
                .any(|source| source.next(&BEGIN, 0).is_some());
            let text = if begun {
                "Texte avant `\\begin{document}`"
            } else {
                "Il manque `\\begin{document}`"
            };
            Some(Fault::new(text, &[]).at(case.word()))
        }),
        (
            r"The font size command \\normalsize is not defined",
            |case, _| {
                static CLASS: LazyLock<Regex> = LazyLock::new(|| pattern(r"\\documentclass"));
                let classless = case
                    .sources
                    .chapters()
                    .iter()
                    .all(|source| source.next(&CLASS, 0).is_none());
                classless.then(|| {
                    Fault::new("Il manque `\\documentclass{article}` au début", &[])
                        .at(case.source.as_ref().map(|source| source.at_line(1)))
                })
            },
        ),
        (r"^File ended without \\end\{document\}", |_, _| {
            Some(Fault::new("Il manque `\\end{document}` à la fin", &[]))
        }),
        (r"Error: Command (\\\S+) already defined", |case, found| {
            let place = case.last_place(&format!(r"({})(?:[^A-Za-z]|$)", regex::escape(&found[1])));
            let hint = "Prenez un autre nom, ou `\\renewcommand` pour la remplacer";
            Some(
                Fault::new("`{}` existe déjà", &[&found[1]])
                    .hint(hint, &[])
                    .at(place),
            )
        }),
        (r"Error: Command (\\\S+) undefined", |case, found| {
            let place = case.last_place(&format!(r"({})(?:[^A-Za-z]|$)", regex::escape(&found[1])));
            Some(
                Fault::new("`{}` n'existe pas encore", &[&found[1]])
                    .hint("Créez-la avec `\\newcommand`", &[])
                    .at(place),
            )
        }),
        (
            r"Error: Command (\\\S+) unavailable in encoding",
            |case, found| {
                let place =
                    case.last_place(&format!(r"({})(?:[^A-Za-z]|$)", regex::escape(&found[1])));
                Some(
                    Fault::new("Signe absent de la police : `{}`", &[&found[1]])
                        .hint("Il manque `\\usepackage[T1]{fontenc}`", &[])
                        .at(place),
                )
            },
        ),
        (r"Error: No counter '(.+?)' defined", |case, found| {
            let place = case.last_place(&format!(r"\{{({})\}}", regex::escape(&found[1])));
            Some(
                Fault::new("Compteur inconnu : `{}`", &[&found[1]])
                    .hint("Créez-le avec `\\newcounter`", &[])
                    .at(place),
            )
        }),
        (r"Error: Undefined color `(.+?)'", |case, found| {
            static MINE: LazyLock<Regex> =
                LazyLock::new(|| pattern(r"\\(?:definecolor|colorlet)\s*\{([^{}]+)\}"));
            let mut known: Vec<String> = Vec::new();
            case.sources
                .each(&MINE, |_, name, _| known.push(name.to_string()));
            known.extend(names::COLORS.split_whitespace().map(str::to_string));
            Some(misspelt(case, "Couleur inconnue : `{}`", &found[1], &known))
        }),
        (r"Package keyval Error: (.+?) undefined", |case, found| {
            let known: Vec<String> = names::IMAGE_KEYS
                .split_whitespace()
                .map(str::to_string)
                .collect();
            let image = case.last(r"\\includegraphics\s*\[([^\]]*)").is_some();
            Some(misspelt(
                case,
                "Option inconnue : `{}`",
                &found[1],
                if image { &known } else { &[] },
            ))
        }),
        (
            r"Package pgfkeys Error: I do not know the key '(?:.*/)?(.+?)'",
            |case, found| {
                Some(misspelt(
                    case,
                    "Option TikZ inconnue : `{}`",
                    &found[1],
                    &[],
                ))
            },
        ),
        (
            r"Package pgf Error: No shape named `(.+?)' is known",
            |case, found| {
                let place = case.last_place(&format!(r"\(({})[.)]", regex::escape(&found[1])));
                Some(Fault::new("Aucun nœud ne s'appelle `{}`", &[&found[1]]).at(place))
            },
        ),
        (r"Package tikz Error: Giving up on this path", |case, _| {
            // Arrêté sur la commande suivante : c'est la précédente qui ne
            // finit pas.
            let (source, stop) = case.reached()?;
            let path = pattern(r"\\(?:draw|path|node|fill|filldraw|shade|clip|coordinate|addplot)");
            let reached = source.word_before(stop).map_or(stop, |word| word.start);
            let place = source.last(&path, reached).map(|span| source.place(span));
            Some(
                Fault::new("Tracé TikZ sans fin", &[])
                    .hint("Il manque `;`", &[])
                    .at(place),
            )
        }),
        (
            r"Error: Unknown option `(.+?)' for package `(.+?)'",
            |case, found| {
                let place = case.find_place(&format!(
                    r"\\usepackage\s*\[[^\]]*?({})[^\]]*\]\s*\{{",
                    regex::escape(&found[1])
                ));
                Some(
                    Fault::new(
                        "Option inconnue du paquet `{}` : `{}`",
                        &[&found[2], &found[1]],
                    )
                    .at(place),
                )
            },
        ),
        (r"Error: Option clash for package (.+?)\.", |case, found| {
            let hint = "Gardez un seul `\\usepackage{{}}`";
            let place = case.sources.asked(&found[1]);
            Some(
                Fault::new(
                    "Paquet chargé deux fois, avec d'autres options : `{}`",
                    &[&found[1]],
                )
                .hint(hint, &[&found[1]])
                .at(place),
            )
        }),
        (r"Error: No \\title given", |case, _| {
            Some(
                Fault::new("`\\maketitle` sans titre", &[])
                    .hint("Ajoutez `\\title{…}` avant", &[])
                    .at(case.find_place(r"\\maketitle")),
            )
        }),
        (r"Error: \\include cannot be nested", |case, _| {
            let place = case.last_place(r"\\include");
            Some(
                Fault::new("`\\include` dans un fichier déjà inclus", &[])
                    .hint("Utilisez `\\input`", &[])
                    .at(place)
                    .fix("\\input"),
            )
        }),
        (
            r"Bibliography not compatible with author-year citations",
            |case, _| {
                let place = case.find_place(r"\\bibliographystyle\s*\{([^{}]*)\}");
                Some(
                    Fault::new("Style de bibliographie sans auteur ni année", &[])
                        .hint("Prenez `plainnat`, ou l'option `numbers` de `natbib`", &[])
                        .at(place),
                )
            },
        ),
        (r"^OT1 encoding should not be used for French", |_, _| {
            Some(
                Fault::new("Mots accentués mal coupés en fin de ligne", &[])
                    .hint("Il manque `\\usepackage[T1]{fontenc}`", &[]),
            )
        }),
        // Caractères et nombres.
        (
            r"Error: Unicode character .*?\(U\+([0-9A-F]+)\)",
            unknown_character,
        ),
        (
            r"Error: Invalid UTF-8 byte|Invalid UTF-8 byte sequence",
            |case, _| {
                let place = case.source.as_ref().map(|source| source.at_line(case.line));
                Some(
                    Fault::new("Ce fichier n'est pas enregistré en UTF-8", &[])
                        .hint("Enregistrez-le de nouveau en UTF-8", &[])
                        .at(place),
                )
            },
        ),
        (
            r"Package siunitx Error: Invalid number '(.+?)'",
            |case, found| {
                let place =
                    case.last_place(&format!(r"\{{\s*({})\s*\}}", regex::escape(&found[1])));
                Some(
                    Fault::new("Nombre illisible : `{}`", &[&found[1]])
                        .hint("Écrivez par exemple `2.3` ou `1.2e3`", &[])
                        .at(place),
                )
            },
        ),
        // Fichiers, renvois et bibliographie.
        (
            r"^(?:LaTeX Error|Package \S+ Error): File `(.+?)' not found",
            files::missing,
        ),
        (r"^No file (.+)\.tex\.$", files::missing_chapter),
        (r"^File `(.+?)' not found", files::missing),
        (
            r"Error: Unknown graphics extension: (\.\S+?)\.?$",
            files::unreadable_kind,
        ),
        (
            r"^pdfTeX error: .*?\(file (.+?)\): (.*)$",
            files::broken_image,
        ),
        (
            r"^Reference `(.+?)' on page \S+ undefined",
            files::unknown_label,
        ),
        (
            r"^Citation [`'](.+?)' (?:on page \S+ )?undefined",
            files::unknown_citation,
        ),
        (
            r"^The following entry could not be found in the database: (\S+)",
            files::unknown_citation,
        ),
        (r"^Label `(.+?)' multiply defined", files::label_twice),
        (
            r"^(?:Bib file not found|I couldn't open database file):? (.+)$",
            files::missing_bibliography,
        ),
        (
            r"^Empty (?:bibliography|`thebibliography' environment)",
            |case, _| {
                let place = case.find_place(r"(\\(?:bibliography|printbibliography)\b)");
                Some(
                    Fault::new("Bibliographie vide", &[])
                        .hint("Le document ne cite aucune référence", &[])
                        .at(place),
                )
            },
        ),
        (
            r"^I couldn't open style file (.+?)(?:\.bst)?$",
            files::missing_style,
        ),
        (r"^Repeated entry$", files::repeated_entry),
        (r"^I was expecting a|^syntax error: ", files::broken_entry),
        // Mise en page.
        (
            r"^Overfull \\hbox \(([\d.]+)pt too wide\) has occurred while \\output is active",
            |_, found| {
                Some(Fault::new(
                    "En-tête ou pied de page trop long : il dépasse de {}",
                    &[&length(millimetres(&found[1])?)],
                ))
            },
        ),
        (r"^Overfull \\hbox \(([\d.]+)pt too wide\)", too_wide),
        (r"^Overfull \\vbox \(([\d.]+)pt too high\)", |_, found| {
            Some(Fault::new(
                "Page trop pleine : elle dépasse de {} en bas",
                &[&length(millimetres(&found[1])?)],
            ))
        }),
        (r"^Float too large for page by ([\d.]+)pt", |case, found| {
            let size = length(millimetres(&found[1])?);
            let place = case.last_place(r"(\\begin\{(?:figure|table|sideways[a-z]+)\*?\})");
            Some(Fault::new("Trop haut pour la page : dépasse de {}", &[&size]).at(place))
        }),
        (r"^Token not allowed in a PDF string", |case, _| {
            let place = case
                .last_place(r"(\\(?:part|chapter|(?:sub)*section|(?:sub)?paragraph|caption)\*?)");
            let hint = "Pour les signets du PDF : `\\texorpdfstring{formule}{texte}`";
            Some(
                Fault::new("Formule dans un titre", &[])
                    .hint(hint, &[])
                    .at(place),
            )
        }),
    ];
    rules
        .iter()
        .map(|(message, rule)| (pattern(message), *rule))
        .collect()
});

/// `\foo` : le paquet oublié, le nom le plus proche, ou l'espace oubliée.
fn unknown_command(case: &Case, found: &Captures) -> Option<Fault> {
    let name = &found[1];
    let fault = Fault::new("Commande inconnue : `{}`", &[&format!("\\{name}")]);
    let here = case.find(&format!(r"(\\{name})(?:[^A-Za-z@]|$)"));
    let after = here
        .as_ref()
        .map_or("", |(source, span)| &source.text[span.end..]);
    let similar = similar_commands(case.sources, name, after);
    let fault = fault.at(here
        .as_ref()
        .map(|(source, span)| source.place(span.clone())));
    Some(
        match names::commands()
            .get(name)
            .filter(|package| !package.is_empty())
        {
            Some(package) if !case.sources.loads(package) => {
                fault.hint("Il manque `\\usepackage{{}}`", &[package])
            }
            _ => fault.meant(&similar),
        },
    )
}

/// Commandes que `typed`, suivi de `after`, voulait peut-être dire.
fn similar_commands(sources: &Sources, typed: &str, after: &str) -> Vec<String> {
    let (mine, _) = sources.defined(true);
    let (theirs, _) = sources.defined(false);
    let common = names::commands();
    let loaded: HashSet<&str> = common
        .values()
        .copied()
        .filter(|package| package.is_empty() || sources.loads(package))
        .collect();
    let common = common
        .iter()
        .filter(|(_, package)| loaded.contains(*package))
        .map(|(name, _)| *name);
    let known: Vec<(&str, usize)> = mine
        .iter()
        .map(|name| (name.as_str(), 0))
        .chain(common.map(|name| (name, 1)))
        .chain(theirs.iter().map(|name| (name.as_str(), 2)))
        .collect();
    let mut near = names::nearest(typed, known.iter().copied());
    // `\Si{2.3}{\metre}` : `\SI` en prend deux, `\si` un seul.
    if near.len() == 2 {
        let given = arguments(after);
        let fits: Vec<&str> = near
            .iter()
            .copied()
            .filter(|name| names::takes(name) == Some(given))
            .collect();
        if let [only] = fits[..] {
            near = vec![only];
        }
    }
    // `\alphaT`, `\itemLes` : deux mots collés.
    let glued = match near[..] {
        [only] => typed
            .strip_prefix(only)
            .filter(|rest| !only.ends_with(rest))
            .map(|rest| (only, rest)),
        [] => {
            let starts = known
                .iter()
                .filter(|(name, rank)| *rank < 2 && name.len() > 2);
            let longest = starts
                .filter(|(name, _)| typed.starts_with(name))
                .max_by_key(|(name, _)| name.len());
            longest.map(|(name, _)| (*name, &typed[name.len()..]))
        }
        _ => None,
    };
    if let Some((name, rest)) = glued {
        if name.ends_with(rest) {
            return vec![format!("\\{name}")];
        }
        let joined = if known
            .iter()
            .any(|(known, rank)| *rank < 2 && *known == rest)
        {
            "\\"
        } else {
            " "
        };
        return vec![format!("\\{name}{joined}{rest}")];
    }
    near.into_iter().map(|name| format!("\\{name}")).collect()
}

/// Nombre de groupes `{…}` qui suivent une commande.
fn arguments(after: &str) -> usize {
    let mut rest = after;
    let mut count = 0;
    while let Some(group) = sources::braced(rest) {
        rest = &rest[group.end..];
        count += 1;
    }
    count
}

fn unknown_environment(case: &Case, found: &Captures) -> Option<Fault> {
    let name = &found[1];
    let place = case.last_place(&format!(r"\\begin\s*\{{({})\}}", regex::escape(name)));
    if name.is_empty() {
        return Some(
            Fault::new("`\\begin` sans nom d'environnement", &[])
                .at(case.last_place(r"(\\begin\s*\{\s*\})")),
        );
    }
    let fault = Fault::new("Environnement inconnu : `{}`", &[name]).at(place);
    if let Some(package) = names::environments()
        .get(name)
        .filter(|package| !package.is_empty() && !case.sources.loads(package))
    {
        return Some(fault.hint("Il manque `\\usepackage{{}}`", &[package]));
    }
    let (_, mine) = case.sources.defined(true);
    let (_, theirs) = case.sources.defined(false);
    let common = names::environments()
        .iter()
        .filter(|(_, package)| package.is_empty() || case.sources.loads(package));
    let known = mine
        .iter()
        .map(|name| (name.as_str(), 0))
        .chain(common.map(|(name, _)| (*name, 1)))
        .chain(theirs.iter().map(|name| (name.as_str(), 2)));
    let near: Vec<String> = names::nearest(name, known)
        .into_iter()
        .map(str::to_string)
        .collect();
    Some(fault.meant(&near))
}

/// « Missing $ inserted » : TeX a trouvé dans le texte ce qui n'existe que dans
/// une formule, ou une ligne vide dans une formule.
fn outside_a_formula(case: &Case, _: &Captures) -> Option<Fault> {
    let (source, stop) = case.reached()?;
    let read = source.formulas(source.paragraph(stop), stop);
    if let Some(open) = &read.unclosed
        && read
            .stray
            .as_ref()
            .is_none_or(|stray| stray.start > open.start)
    {
        return Some(formula_without_end(source, open.clone(), stop));
    }
    if let Some(found) = read.stray {
        return Some(stray(source, found));
    }
    if let Some(open) = read.open {
        return Some(formula_without_end(source, open, stop));
    }
    // La faute est dans une commande de l'auteur, que cette ligne appelle.
    let line = source.line(case.line)?;
    let mut called = Vec::new();
    source.scan(line.start, stop, |_, token| {
        called.extend(token.strip_prefix('\\').map(str::to_string))
    });
    called.iter().rev().find_map(|name| {
        let (source, body) = case.sources.definition(name)?;
        let found = source.formulas(body.start, body.end).stray?;
        Some(stray(&source, found))
    })
}

/// Formule ouverte par `opener` et jamais refermée avant `stop`.
fn formula_without_end(source: &Source, opener: Range<usize>, stop: usize) -> Fault {
    let sign = source.text[opener.clone()].to_string();
    if let Some(name) = sign.strip_prefix("\\begin") {
        let name = name.trim_matches(|c: char| c.is_whitespace() || matches!(c, '{' | '}'));
        return environment_without_end(source, name, opener.start, stop);
    }
    if let Some(fault) = hidden_by_percent(source, opener.end, "$") {
        return fault;
    }
    let closer = match sign.as_str() {
        "\\[" => "\\]",
        "\\(" => "\\)",
        sign => sign,
    };
    Fault::new("Formule jamais refermée", &[])
        .hint("Il manque `{}`", &[closer])
        .at(source.place(opener))
}

/// `\begin{name}`, ouvert à `begin`, que `stop` a surpris encore ouvert : sa fin
/// manque, ou une ligne vide l'a coupé.
fn environment_without_end(source: &Source, name: &str, begin: usize, stop: usize) -> Fault {
    let name = name.to_string();
    let begins = pattern(&format!(r"\\begin\s*\{{{}\}}", regex::escape(&name)));
    let ends = pattern(&format!(r"\\end\s*\{{{}\}}", regex::escape(&name)));
    let next = source
        .next(&begins, begin + 1)
        .map_or(source.text.len(), |span| span.start);
    let ended = source
        .next(&ends, begin)
        .is_some_and(|end| end.start < next);
    let line = source.line_of(stop);
    if ended && names::is_formula(&name) {
        let blank = (source.line_of(begin)..=line)
            .find(|line| source.is_blank(*line))
            .unwrap_or(line);
        return Fault::new("Ligne vide dans `{}`", &[&name])
            .hint("Retirez-la, ou mettez-y `%`", &[])
            .at(source.at_line(blank));
    }
    let whole = source.next(&begins, begin).unwrap_or(begin..begin);
    Fault::new("`{}` jamais refermé", &[&name])
        .hint("Il manque `\\end{{}}`", &[&name])
        .at(source.place(whole))
}

/// Un signe de formule écrit dans le texte, et comment l'écrire.
fn stray(source: &Source, span: Range<usize>) -> Fault {
    let text = &source.text;
    let sign = text[span.clone()].to_string();
    if sign.starts_with('\\') {
        let whole = span.start..formula_end(text, span.end);
        let formula = format!("${}$", &text[whole.clone()]);
        let fault = Fault::new("`{}` hors d'une formule", &[&sign]).at(source.place(whole.clone()));
        if whole.end == span.end && names::needs_argument(&sign[1..]) {
            return fault.hint("Entourez la formule de `$`", &[]);
        }
        return fault
            .hint("Entourez-la de `$` : `{}`", &[&formula])
            .fix(formula);
    }
    let blank = |c: char| c.is_whitespace() || matches!(c, '{' | '}' | '~' | '"' | '<' | '>');
    let start = text[..span.start].rfind(blank).map_or(0, |at| {
        at + text[at..].chars().next().map_or(1, char::len_utf8)
    });
    let end = text[span.end..]
        .find(blank)
        .map_or(text.len(), |at| span.end + at);
    let address = text[start..end]
        .trim_start_matches('(')
        .trim_end_matches(['.', ',', ';', ')']);
    if address.contains("://") || address.starts_with("www.") {
        let start = start + text[start..end].find(address).unwrap_or(0);
        let fault = Fault::new("Adresse web écrite dans le texte", &[])
            .hint("Mettez-la dans `\\url{…}`", &[]);
        return fault
            .at(source.place(start..start + address.len()))
            .fix(format!("\\url{{{address}}}"));
    }
    let base = text[..span.start]
        .rfind(|c: char| !c.is_alphanumeric())
        .map_or(0, |at| {
            at + text[at..].chars().next().map_or(1, char::len_utf8)
        });
    // `#1_b` : le paramètre d'une commande de l'auteur.
    let base = if text[..base].ends_with('#') {
        base - 1
    } else {
        base
    }
    .max(start);
    let written = &text[base..span.start];
    let fault = Fault::new("`{}` hors d'une formule", &[&sign]);
    if sign == "_" && written.chars().count() > 2 {
        return fault
            .hint("Écrivez `\\_` pour l'afficher", &[])
            .at(source.place(span))
            .fix("\\_");
    }
    let end = formula_end(text, span.start);
    let script = &text[span.end..end];
    let script =
        if script.starts_with('{') || script.chars().count() == 1 || script.starts_with('\\') {
            script.to_string()
        } else {
            format!("{{{script}}}")
        };
    // Une variable s'écrit en italique, une unité ou une molécule non.
    let upright = matches!(written, "m" | "s" | "K" | "g") && sign == "^"
        || written.chars().filter(|c| c.is_alphabetic()).count() > 1;
    let formula = if upright {
        format!("{written}${sign}{script}$")
    } else {
        format!("${written}{sign}{script}$")
    };
    fault
        .hint("Entourez la formule de `$` : `{}`", &[&formula])
        .at(source.place(base..end))
        .fix(formula)
}

/// Fin de la formule qui se poursuit à `at` : `{…}`, `_2`, `^{-2}`.
fn formula_end(text: &str, mut at: usize) -> usize {
    loop {
        let rest = &text[at..];
        if rest.starts_with('{')
            && let Some(group) = sources::braced(rest)
        {
            at += group.end;
            continue;
        }
        let Some(script) = rest.strip_prefix(['_', '^']) else {
            return at;
        };
        let sign = script.len() - script.trim_start_matches(['-', '+']).len();
        let after = &script[sign..];
        let same = |test: fn(&char) -> bool| {
            after
                .chars()
                .take_while(test)
                .map(char::len_utf8)
                .sum::<usize>()
        };
        let length = match after.chars().next() {
            Some('{') => sources::braced(after).map_or(1, |group| group.end),
            Some('\\') => {
                1 + after[1..]
                    .bytes()
                    .take_while(u8::is_ascii_alphabetic)
                    .count()
            }
            Some(c) if c.is_ascii_digit() => same(char::is_ascii_digit),
            Some(c) if c.is_alphabetic() => same(|c| c.is_alphabetic()),
            _ => 0,
        };
        at += 1 + sign + length;
    }
}

/// `50 %` au lieu de `50 \%` : la suite de la ligne, et `closer` avec elle, est
/// devenue un commentaire.
fn hidden_by_percent(source: &Source, from: usize, closer: &str) -> Option<Fault> {
    let line = source.line(source.line_of(from))?;
    let mark = source.text[from..line.end]
        .match_indices('%')
        .map(|(at, _)| from + at)
        .find(|at| !source.text[..*at].ends_with('\\'))?;
    source.text[mark..line.end].contains(closer).then(|| {
        let fault = Fault::new("`%` cache la fin de la ligne", &[])
            .hint("Écrivez `\\%` pour l'afficher", &[]);
        fault.at(source.place(mark..mark + 1)).fix("\\%")
    })
}

/// Accolade jamais refermée, avec la commande qui l'ouvre.
fn never_closed(source: &Source, brace: usize) -> Fault {
    if let Some(fault) = hidden_by_percent(source, brace, "}") {
        return fault;
    }
    // `\caption{L'angle $x_{ab$}` : la dernière accolade ferme celle de la
    // formule, et c'est celle de la légende qui semble ouverte.
    let blank = pattern(r"(\n[ \t]*\n)");
    let end = source
        .next(&blank, brace)
        .map_or(source.text.len(), |blank| blank.start);
    let brace = source.formulas(brace, end).brace.unwrap_or(brace);
    let owner = source.owner(brace);
    let fault = if owner.len() == 1 {
        Fault::new("Accolade `{` jamais refermée", &[])
    } else {
        Fault::new("`{}` jamais refermé", &[&source.text[owner.clone()]])
    };
    fault.hint("Il manque `}`", &[]).at(source.place(owner))
}

/// TeX a lu un argument jusqu'à la fin du paragraphe, ou du document.
fn argument_without_end(case: &Case, found: &Captures) -> Option<Fault> {
    let name = found[1].trim_start_matches('\\');
    if names::environments().contains_key(name)
        && let Some((source, begin)) =
            case.last(&format!(r"\\begin\s*\{{{}\}}", regex::escape(name)))
    {
        return Some(environment_without_end(
            &source,
            name,
            begin.start,
            case.stop,
        ));
    }
    let swallowed = case
        .issue
        .context
        .runaway
        .as_deref()
        .and_then(|text| text.trim_start().strip_prefix('{'));
    if let Some(swallowed) = swallowed {
        let files = case.source.iter().chain(case.sources.chapters());
        let mut best: Option<(&Rc<Source>, usize, usize)> = None;
        for source in files {
            // À égalité, le fichier où TeX s'est arrêté.
            if let Some((brace, same)) = source.swallowing(swallowed)
                && best.is_none_or(|(_, _, most)| same > most)
            {
                best = Some((source, brace, same));
            }
        }
        if let Some((source, brace, _)) = best {
            return Some(never_closed(source, brace));
        }
    }
    let (source, stop) = case.reached()?;
    let brace = source.open_braces(source.paragraph(stop), stop).pop()?;
    Some(never_closed(source, brace))
}

/// `\iftrue` de la ligne `line`, dans un fichier que TeX ne nomme pas.
fn left_open(case: &Case, name: &str, line: u32) -> Option<Fault> {
    let place = case.sources.chapters().iter().find_map(|source| {
        let span = source.line(line)?;
        let at = span.start + source.text[span].find(name)?;
        Some(source.place(at..at + name.len()))
    })?;
    Some(
        Fault::new("`{}` jamais refermé", &[name])
            .hint("Il manque `\\fi`", &[])
            .at(place),
    )
}

/// `\begin{itemize}` fini par `\end{enumerate}`, ou jamais fini.
fn wrong_end(case: &Case, found: &Captures) -> Option<Fault> {
    let (opened, line, closed) = (&found[1], found[2].parse().ok()?, &found[3]);
    let begin = pattern(&format!(r"(\\begin\s*\{{{}\}})", regex::escape(opened)));
    // La ligne est celle du fichier qui ouvre, pas forcément de celui qui ferme.
    let files = case.source.iter().chain(case.sources.chapters());
    let begun = files.into_iter().find_map(|source| {
        let span = source.line(line)?;
        let begin = source
            .last(&begin, span.end)
            .filter(|begin| begin.start >= span.start)?;
        Some(source.place(begin))
    });
    if closed == "document" {
        return Some(
            Fault::new("`{}` jamais refermé", &[opened])
                .hint("Il manque `\\end{{}}`", &[opened])
                .at(begun),
        );
    }
    let end = case.last_place(&format!(r"\\end\s*\{{({})\}}", regex::escape(closed)));
    if names::nearest(closed, [(opened, 0)]).len() == 1
        && !names::environments().contains_key(closed)
    {
        return Some(
            Fault::new("`{}` ne ferme rien", &[closed])
                .at(end)
                .meant(&[opened.to_string()]),
        );
    }
    let hint = match begun.filter(|begun| end.as_ref().is_some_and(|end| end.file == begun.file)) {
        Some(begun) => words(
            "Ouvert l. {} : il manque `\\end{{}}` avant",
            &[&begun.line.to_string(), opened],
        ),
        None => words("Il manque `\\end{{}}` avant", &[opened]),
    };
    let fault = Fault::new("`{}` fermé par `{}`", &[opened, closed]).at(end);
    Some(Fault { hint, ..fault })
}

/// Colonnes annoncées par le tableau en cours : ce qu'il y a dans `{lcr}`.
fn columns(case: &Case) -> Option<(Rc<Source>, Range<usize>)> {
    let (source, name) =
        case.last(r"\\begin\s*\{(tabular\*?|tabularx|tabulary|array|longtable)\}")?;
    let mut at = name.end + 1;
    if source.text[at..].trim_start().starts_with('[') {
        at += source.text[at..].find(']')? + 1;
    }
    if matches!(&source.text[name], "tabular*" | "tabularx" | "tabulary") {
        at += sources::braced(&source.text[at..])?.end;
    }
    let span = sources::braced(&source.text[at..])?;
    Some((source.clone(), at + span.start + 1..at + span.end - 1))
}

/// Nombre de colonnes de `{l|c@{ }p{3cm}*{2}{r}}`.
fn column_count(columns: &str) -> usize {
    let mut count = 0;
    let mut rest = columns;
    while let Some(sign) = rest.chars().next() {
        rest = &rest[sign.len_utf8()..];
        let mut group = || {
            let span = sources::braced(rest)?;
            let inside = &rest[span.start + 1..span.end - 1];
            rest = &rest[span.end..];
            Some(inside)
        };
        match sign {
            '*' => {
                let times = group()
                    .and_then(|times| times.trim().parse::<usize>().ok())
                    .unwrap_or(1);
                count += times * group().map_or(1, column_count);
            }
            '@' | '!' | '>' | '<' => {
                group();
            }
            sign if sign.is_ascii_alphabetic() => {
                count += 1;
                group();
            }
            _ => {}
        }
    }
    count
}

fn too_many_columns(case: &Case, _: &Captures) -> Option<Fault> {
    let fault = Fault::new("Trop de colonnes dans cette rangée", &[]).at(case.word());
    let (source, stop) = case.reached()?;
    let table = columns(case).filter(|(_, span)| {
        // Le tableau, et non une matrice ou un `align` écrit plus bas.
        let begins =
            pattern(r"(\\begin\{(?:align|matrix|[a-zA-Z]matrix|cases|split|aligned)\*?\})");
        source
            .last(&begins, stop)
            .is_none_or(|begin| begin.start < span.start)
    });
    Some(match table {
        Some((source, span)) => {
            let written = format!("{{{}}}", &source.text[span.clone()]);
            fault.hint(
                "Le tableau en annonce {} : `{}`",
                &[&column_count(&source.text[span]).to_string(), &written],
            )
        }
        None => fault.hint("Retirez un `&`, ou finissez la rangée par `\\\\`", &[]),
    })
}

/// Un nom d'option ou de couleur, avec le plus proche de ceux qu'on connaît.
fn misspelt(case: &Case, text: &str, name: &str, known: &[String]) -> Fault {
    let place = case.last_place(&format!(
        r"[\[{{,\s=]({})(?:[\]}},\s=!]|$)",
        regex::escape(name)
    ));
    let near = names::nearest(name, known.iter().map(|name| (name.as_str(), 0)));
    let near: Vec<String> = near.into_iter().map(str::to_string).collect();
    Fault::new(text, &[name]).at(place).meant(&near)
}

/// Un caractère que la police n'a pas, ou qu'on ne voit pas.
fn unknown_character(case: &Case, found: &Captures) -> Option<Fault> {
    let sign = u32::from_str_radix(&found[1], 16)
        .ok()
        .and_then(char::from_u32)?;
    let (source, stop) = case.reached()?;
    let line = source.line(source.line_of(stop))?;
    // TeX compte en octets : il s'arrête avant, dans ou après la lettre.
    let near = source.text[line.clone()]
        .match_indices(sign)
        .map(|(at, _)| line.start + at)
        .min_by_key(|at| at.abs_diff(stop));
    let at = near.or_else(|| source.text[..line.start].rfind(sign))?;
    let span = at..at + sign.len_utf8();
    let code = format!("U+{}", &found[1]);
    if unicode_normalization::char::is_combining_mark(sign) {
        let letter = source.text[..at]
            .chars()
            .next_back()
            .map_or(at, |letter| at - letter.len_utf8());
        let whole: String =
            unicode_normalization::UnicodeNormalization::nfc(&source.text[letter..span.end])
                .collect();
        let fault =
            Fault::new("Accent séparé de sa lettre", &[]).at(source.place(letter..span.end));
        let single = whole.chars().count() == 1;
        return Some(if single {
            fault
                .hint("Écrivez `{}` d'un seul signe", &[&whole])
                .fix(whole)
        } else {
            fault
        });
    }
    if sign.is_control()
        || matches!(sign, '\u{ad}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{2064}' | '\u{feff}')
    {
        let fault =
            Fault::new("Caractère invisible dans le texte ({})", &[&code]).hint("Retirez-le", &[]);
        return Some(fault.at(source.place(span)).fix(""));
    }
    let fault = if sign.is_whitespace() {
        Fault::new("Espace que la police n'a pas ({})", &[&code])
    } else {
        Fault::new(
            "Caractère que la police n'a pas : `{}`",
            &[&sign.to_string()],
        )
    };
    let fault = fault.at(source.place(span.clone()));
    let Some(written) = names::in_latex(sign) else {
        return Some(fault);
    };
    let in_formula = source.formulas(source.paragraph(at), at).open.is_some();
    let written = if in_formula {
        written.trim_matches('$').to_string()
    } else {
        written
    };
    let fault = if written == " " {
        fault.hint("Remplacez-la par une espace ordinaire", &[])
    } else {
        fault.hint("Écrivez `{}`", &[&written])
    };
    Some(fault.fix(written))
}

/// Ligne qui sort de la page.
fn too_wide(case: &Case, found: &Captures) -> Option<Fault> {
    let size = length(millimetres(&found[1])?);
    let fault = Fault::new(
        "Ligne trop longue : elle dépasse de {} dans la marge",
        &[&size],
    );
    let outside = case.issue.context.held.as_deref().and_then(|text| {
        let source = case.source.as_ref()?;
        let words = boxed_words(text);
        let last = words.last()?;
        let from = source.line(case.line)?.start;
        let to = source
            .next(&pattern(r"(\n[ \t]*\n)"), from)
            .map_or(source.text.len(), |span| span.start);
        let exact = words
            .iter()
            .rev()
            .take(2)
            .rev()
            .map(|word| word.as_str())
            .collect::<Vec<_>>()
            .join(r"[^\pL\pN]+");
        let found = [exact.as_str(), last.as_str()]
            .into_iter()
            .find_map(|word| {
                let found = Regex::new(&format!(r"(?s)(?:^|[^\pL\pN]){word}")).ok()?;
                found
                    .find_iter(&source.text[from..to])
                    .last()
                    .map(|hit| from + hit.start()..from + hit.end())
            })?;
        source.word_before(found.end).map(|span| source.place(span))
    });
    Some(match outside {
        Some(place) => fault.at(place),
        None => fault,
    })
}

/// Derniers mots d'une ligne telle que TeX la montre, en motifs :
/// `\T1/cmr/m/n/10 le rayon-ne-ment so-laire`. Une lettre accentuée y est écrite
/// dans le code de la police, un tiret marque chaque césure possible.
fn boxed_words(text: &str) -> Vec<String> {
    static FONT: LazyLock<Regex> = LazyLock::new(|| pattern(r"\\[A-Z][A-Za-z0-9]*/\S+ ?|\[\]"));
    let plain = FONT.replace_all(text, "");
    let words = plain.split(|c: char| !(c.is_alphanumeric() || matches!(c, '-' | '\u{fffd}')));
    words
        .map(|word| {
            word.chars()
                .filter(|c| *c != '-')
                .map(|c| {
                    if c.is_ascii() {
                        format!("{c}-?")
                    } else {
                        "\\pL-?".to_string()
                    }
                })
                .collect::<String>()
        })
        .filter(|word| !word.is_empty())
        .collect()
}

fn millimetres(points: &str) -> Option<f64> {
    points
        .parse::<f64>()
        .ok()
        .map(|points| points * 25.4 / 72.27)
}

/// `4,2 mm`, `11,5 cm`.
fn length(millimetres: f64) -> String {
    let (size, unit) = if millimetres < 100.0 {
        (millimetres, "mm")
    } else {
        (millimetres / 10.0, "cm")
    };
    format!("{size:.1} {unit}").replace('.', ",")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tex_log::read_compile;
    use std::fs;

    /// Ce que la liste dirait de ce journal : `texte | piste | fichier:ligne «mot» | correction`.
    fn told(files: &[(&str, &str)], log: &str) -> Vec<String> {
        let dir = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let path = dir.path().join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        let said = |words: &Words| {
            let piece = |(index, word): (usize, &String)| {
                if index % 2 == 1 {
                    format!("`{word}`")
                } else {
                    word.clone()
                }
            };
            words.iter().enumerate().map(piece).collect::<String>()
        };
        let root = dir.path().join("main.tex");
        let explained = explain(&root, read_compile(&root, log, true, false));
        explained
            .iter()
            .map(|Explained { issue, fault }| {
                let Some(fault) = fault else {
                    return format!("?? {}", issue.message);
                };
                let place = fault.place.as_ref().map(|place| {
                    let name = place.file.trim_start_matches("./");
                    let text = files.iter().find(|(file, _)| *file == name).unwrap().1;
                    let line: Vec<u16> = text
                        .lines()
                        .nth(place.line as usize - 1)
                        .unwrap()
                        .encode_utf16()
                        .collect();
                    format!(
                        "{name}:{} «{}»",
                        place.line,
                        String::from_utf16(&line[place.from as usize..place.to as usize]).unwrap()
                    )
                });
                [
                    said(&fault.text),
                    said(&fault.hint),
                    place.unwrap_or_default(),
                    fault.fix.clone().unwrap_or("-".to_string()),
                ]
                .join(" | ")
            })
            .collect()
    }

    /// Un document dont TeX a refusé `body` : `message`, après avoir lu `read`
    /// sur la ligne.
    fn refused(body: &str, message: &str, read: &str) -> String {
        let text = format!(
            "\\documentclass{{article}}\n\\usepackage{{siunitx}}\n\\begin{{document}}\n{body}\n\\end{{document}}\n"
        );
        let at = if read.is_empty() {
            text.find("\n\n").unwrap() + 1
        } else {
            text.find(read).unwrap() + read.len()
        };
        let line = text[..at].matches('\n').count() + 1;
        let log = format!(
            "(./main.tex\n./main.tex:{line}: {message}.\nl.{line} {read}\n{}\n)\n",
            " ".repeat(read.chars().count() + 6)
        );
        told(&[("main.tex", &text)], &log).join("\n")
    }

    #[test]
    fn a_misspelt_command_gets_the_nearest_name() {
        let unknown = |body: &str, read: &str| refused(body, "Undefined control sequence", read);
        assert_eq!(
            unknown("Un flux de \\Si{2.3}{\\watt}.", "Un flux de \\Si"),
            "Commande inconnue : `\\Si` | Vouliez-vous dire `\\SI` ? | main.tex:4 «\\Si» | \\SI"
        );
        assert_eq!(
            unknown("La pente $\\alphaT$ augmente.", "La pente $\\alphaT"),
            "Commande inconnue : `\\alphaT` | Vouliez-vous dire `\\alpha T` ? | main.tex:4 «\\alphaT» | \\alpha T"
        );
        assert_eq!(
            unknown("\\includepdf{annexe.pdf}", "\\includepdf"),
            "Commande inconnue : `\\includepdf` | Il manque `\\usepackage{pdfpages}` | main.tex:4 «\\includepdf» | -"
        );
        assert_eq!(
            unknown("Un \\zorglub ici.", "Un \\zorglub"),
            "Commande inconnue : `\\zorglub` |  | main.tex:4 «\\zorglub» | -"
        );
    }

    /// Les commandes de l'auteur passent avant celles de LaTeX, d'un chapitre à
    /// l'autre.
    #[test]
    fn a_misspelt_command_of_the_author_is_recognized() {
        let main = "\\documentclass{report}\n\\newcommand{\\fluxnet}{Q}\n\\begin{document}\n\\input{chapitres/un}\n\\end{document}\n";
        let chapter = "Le bilan \\fluxnte est positif.\n";
        let log = "(./main.tex (./chapitres/un.tex\n./chapitres/un.tex:1: Undefined control sequence.\nl.1 Le bilan \\fluxnte\n                      est positif.\n";
        assert_eq!(
            told(&[("main.tex", main), ("chapitres/un.tex", chapter)], log),
            [
                "Commande inconnue : `\\fluxnte` | Vouliez-vous dire `\\fluxnet` ? | chapitres/un.tex:1 «\\fluxnte» | \\fluxnet"
            ]
        );
    }

    #[test]
    fn what_belongs_in_a_formula_is_wrapped_or_escaped() {
        let missing = |body: &str, read: &str| refused(body, "Missing $ inserted", read);
        assert_eq!(
            missing("Une aire de 3 km^2 en tout.", "Une aire de 3 km^"),
            "`^` hors d'une formule | Entourez la formule de `$` : `km$^2$` | main.tex:4 «km^2» | km$^2$"
        );
        assert_eq!(
            missing("Le fichier albedo_2020 est lu.", "Le fichier albedo_"),
            "`_` hors d'une formule | Écrivez `\\_` pour l'afficher | main.tex:4 «_» | \\_"
        );
        assert_eq!(
            missing("Un angle \\theta_0 faible.", "Un angle \\theta"),
            "`\\theta` hors d'une formule | Entourez-la de `$` : `$\\theta_0$` | main.tex:4 «\\theta_0» | $\\theta_0$"
        );
        assert_eq!(
            missing("Voir http://a.b/c_d.", "Voir http://a.b/c_"),
            "Adresse web écrite dans le texte | Mettez-la dans `\\url{…}` | main.tex:4 «http://a.b/c_d» | \\url{http://a.b/c_d}"
        );
        // TeX n'a signalé que la fin de la note.
        assert_eq!(
            missing(
                "Un mot\\footnote{Avec x^2\net la suite.} ici.",
                "et la suite.}"
            ),
            "`^` hors d'une formule | Entourez la formule de `$` : `$x^2$` | main.tex:4 «x^2» | $x^2$"
        );
    }

    #[test]
    fn a_formula_that_does_not_end_is_shown_where_it_starts() {
        let missing = |body: &str| refused(body, "Missing $ inserted", "");
        assert_eq!(
            missing("Le flux $Q_H est grand\net varie.\n\nLa suite."),
            "Formule jamais refermée | Il manque `$` | main.tex:4 «$» | -"
        );
        assert_eq!(
            missing("\\begin{equation}\n a = b\n\n c = d\n\\end{equation}"),
            "Ligne vide dans `equation` | Retirez-la, ou mettez-y `%` | main.tex:6 «» | -"
        );
        assert_eq!(
            missing("\\begin{equation}\n a = b\n\nDu texte."),
            "`equation` jamais refermé | Il manque `\\end{equation}` | main.tex:4 «\\begin{equation}» | -"
        );
        assert_eq!(
            missing("Près de $50 % de$ la glace.\n\nLa suite."),
            "`%` cache la fin de la ligne | Écrivez `\\%` pour l'afficher | main.tex:4 «%» | \\%"
        );
    }

    /// TeX ne s'en aperçoit qu'à la dernière ligne du document principal.
    #[test]
    fn a_brace_that_never_closes_is_found_in_its_chapter() {
        let main = "\\documentclass{report}\n\\begin{document}\n\\input{un}\n\\input{deux}\n\\end{document}\n";
        let one = "Un \\textbf{mot} gras.\n";
        let two = "Du texte.\n\nUn \\textbf{mot en gras sans fin.\n\nLa suite.\n";
        let log = "(./main.tex (./un.tex) (./deux.tex)\nRunaway argument?\n{mot en gras sans fin. \\par La suite. \\end {document} \n./main.tex:5: File ended while scanning use of \\textbf .\n<inserted text> \n                \\par \n<*> main.tex\n";
        assert_eq!(
            told(
                &[("main.tex", main), ("un.tex", one), ("deux.tex", two)],
                log
            ),
            ["`\\textbf{` jamais refermé | Il manque `}` | deux.tex:3 «\\textbf{» | -"]
        );
    }

    #[test]
    fn an_environment_closed_by_another_names_both() {
        let main = "\\documentclass{report}\n\\begin{document}\n\\begin{itemize}\n\\item Un\n\\end{enumerate}\n\\end{document}\n";
        let log = "(./main.tex\n./main.tex:5: LaTeX Error: \\begin{itemize} on input line 3 ended by \\end{enumerate}.\n\nl.5 \\end{enumerate}\n                 \n";
        assert_eq!(
            told(&[("main.tex", main)], log),
            [
                "`itemize` fermé par `enumerate` | Ouvert l. 3 : il manque `\\end{itemize}` avant | main.tex:5 «enumerate» | -"
            ]
        );
        // La ligne 2 est celle du chapitre, l'erreur est dite dans l'autre fichier.
        let main = "\\documentclass{report}\n\\begin{document}\n\\input{un}\n\\end{document}\n";
        let chapter = "Du texte.\n\\begin{itemize}\n\\item Un\n";
        let log = "(./main.tex (./un.tex)\n./main.tex:4: LaTeX Error: \\begin{itemize} on input line 2 ended by \\end{document}.\n\nl.4 \\end{document}\n                 \n";
        assert_eq!(
            told(&[("main.tex", main), ("un.tex", chapter)], log),
            [
                "`itemize` jamais refermé | Il manque `\\end{itemize}` | un.tex:2 «\\begin{itemize}» | -"
            ]
        );
    }

    #[test]
    fn a_table_says_how_many_columns_it_has() {
        assert_eq!(
            refused(
                "\\begin{tabular}{l@{ }p{3cm}*{2}{r}}\na & b & c & d & e \\\\\n\\end{tabular}",
                "Extra alignment tab has been changed to \\cr",
                "a & b & c & d &"
            ),
            "Trop de colonnes dans cette rangée | Le tableau en annonce 4 : `{l@{ }p{3cm}*{2}{r}}` | main.tex:5 «&» | -"
        );
        assert_eq!(
            refused(
                "\\begin{tabular}{l}\nun \\hline\n\\end{tabular}",
                "Misplaced \\noalign",
                "un \\hline"
            ),
            "`\\hline` au milieu d'une rangée | Il manque `\\\\` avant | main.tex:5 «\\hline» | \\\\ \\hline"
        );
    }

    #[test]
    fn a_missing_file_gets_the_nearest_one_of_the_folder() {
        let body = "\\includegraphics[width=5cm]{figures/tendance}\n\\input{chapitres/troi}";
        let text =
            format!("\\documentclass{{article}}\n\\begin{{document}}\n{body}\n\\end{{document}}\n");
        let files = [
            ("main.tex", text.as_str()),
            ("figures/tendances.pdf", "%PDF"),
            ("chapitres/trois.tex", "Trois.\n"),
        ];
        let log = "(./main.tex\n./main.tex:3: LaTeX Error: File `figures/tendance' not found.\n\nl.3 \\includegraphics[width=5cm]{figures/tendance}\n     \n./main.tex:4: LaTeX Error: File `chapitres/troi.tex' not found.\n\nl.4 \\input{chapitres/troi}\n     \n";
        assert_eq!(
            told(&files, log),
            [
                "Image introuvable : `figures/tendance` | La plus proche : `figures/tendances` | main.tex:3 «figures/tendance» | figures/tendances",
                "Fichier introuvable : `chapitres/troi.tex` | Le plus proche : `chapitres/trois` | main.tex:4 «chapitres/troi» | chapitres/trois",
            ]
        );
    }

    const BIBLIOGRAPHY: &str = "@article{haugen2023,\n  title = {Un titre},\n  year = {2023}\n}\n";

    #[test]
    fn an_unknown_reference_gets_the_nearest_key() {
        let main = "\\documentclass{report}\n\\begin{document}\nVoir \\ref{fig:trnd} et \\cite{haugen2024}.\n\\input{un}\n\\bibliography{references}\n\\end{document}\n";
        let chapter = "\\begin{figure}\n\\caption{T}\\label{fig:trend}\n\\end{figure}\n";
        let files = [
            ("main.tex", main),
            ("un.tex", chapter),
            ("references.bib", BIBLIOGRAPHY),
        ];
        let log = "(./main.tex\n\nLaTeX Warning: Reference `fig:trnd' on page 1 undefined on input line 3.\n\n\nLaTeX Warning: Citation `haugen2024' on page 1 undefined on input line 3.\n\n(./un.tex))\n";
        assert_eq!(
            told(&files, log),
            [
                "Renvoi introuvable : `fig:trnd` | Le plus proche : `fig:trend` | main.tex:3 «fig:trnd» | fig:trend",
                "Citation absente de la bibliographie : `haugen2024` | La plus proche : `haugen2023` | main.tex:3 «haugen2024» | haugen2023",
            ]
        );
    }

    /// Arrêtée au premier chapitre, la compilation ne connaît pas les étiquettes
    /// du suivant : elles existent, rien n'est à corriger.
    #[test]
    fn a_stopped_compile_does_not_blame_the_references_to_come() {
        let main = "\\documentclass{report}\n\\begin{document}\nVoir \\ref{sec:b} et \\ref{sec:c}.\n\\oups\n\\section{B}\\label{sec:b}\n\\end{document}\n";
        let log = "(./main.tex\n\nLaTeX Warning: Reference `sec:b' on page 1 undefined on input line 3.\n\n\nLaTeX Warning: Reference `sec:c' on page 1 undefined on input line 3.\n\n./main.tex:4: Undefined control sequence.\nl.4 \\oups\n          \n";
        let told = told(&[("main.tex", main)], log);
        assert_eq!(told.len(), 2, "{told:?}");
        assert!(
            told[0].starts_with("Commande inconnue : `\\oups`"),
            "{told:?}"
        );
        assert!(
            told[1].starts_with("Renvoi introuvable : `sec:c`"),
            "{told:?}"
        );
    }

    /// L'erreur est dite dans la liste imprimée ; la faute est dans le fichier
    /// de l'auteur.
    #[test]
    fn a_fault_of_the_bibliography_is_shown_in_the_bib_file() {
        let bib = "@article{haugen2023,\n  title = {Neige & glace},\n  year = {2023}\n}\n";
        let bbl = "\\begin{thebibliography}{1}\n\\bibitem{haugen2023}\nHaugen.\n\\newblock Neige & glace.\n\\end{thebibliography}\n";
        let main = "\\documentclass{article}\n\\begin{document}\nVoir \\cite{haugen2023}.\n\\bibliography{references}\n\\end{document}\n";
        let log = "(./main.tex (./main.bbl\n./main.bbl:4: Misplaced alignment tab character &.\nl.4 \\newblock Neige &\n                   glace.\n";
        assert_eq!(
            told(
                &[
                    ("main.tex", main),
                    ("references.bib", bib),
                    ("main.bbl", bbl)
                ],
                log
            ),
            ["`&` hors d'un tableau | Écrivez `\\&` pour l'afficher | references.bib:2 «&» | \\&"]
        );
    }

    #[test]
    fn a_line_in_the_margin_shows_its_last_word_and_a_hair_is_forgiven() {
        let body = "Voir le dépôt \\texttt{resultats/bilan/annuel.csv}\npour la suite.";
        let text =
            format!("\\documentclass{{article}}\n\\begin{{document}}\n{body}\n\\end{{document}}\n");
        let log = "(./main.tex\nOverfull \\hbox (37.0pt too wide) in paragraph at lines 3--5\n[]\\T1/cmr/m/n/10 Voir le d^^e9p^^f4t \\T1/cmtt/m/n/10 resultats/bilan/annuel.csv\n []\n\n\nOverfull \\hbox (1.2pt too wide) in paragraph at lines 3--5\n[]\\T1/cmr/m/n/10 pour la suite\n []\n\n)\n";
        assert_eq!(
            told(&[("main.tex", &text)], log),
            ["Ligne trop longue : elle dépasse de 13,0 mm dans la marge |  | main.tex:3 «csv» | -"]
        );
    }

    /// Les colonnes sont celles de l'éditeur : un émoji y compte pour deux.
    #[test]
    fn a_place_counts_like_the_editor() {
        assert_eq!(
            refused(
                "🏔️ été \\Si{2}{\\metre}",
                "Undefined control sequence",
                "🏔️ été \\Si"
            ),
            "Commande inconnue : `\\Si` | Vouliez-vous dire `\\SI` ? | main.tex:4 «\\Si» | \\SI"
        );
        assert_eq!(
            refused(
                "La température T₂ monte.",
                "LaTeX Error: Unicode character ₂ (U+2082)",
                "La température T₂"
            ),
            "Caractère que la police n'a pas : `₂` | Écrivez `$_2$` | main.tex:4 «₂» | $_2$"
        );
    }

    #[test]
    fn an_unknown_message_stays_as_tex_wrote_it() {
        assert_eq!(
            refused(
                "Du texte.",
                "Package truc Error: Something odd",
                "Du texte."
            ),
            "?? Package truc Error: Something odd."
        );
    }
}
