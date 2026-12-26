//! Les problèmes d'une compilation LaTeX : message, fichier et ligne.
//!
//! Ils se lisent dans la transcription que TeX laisse à côté du document
//! (`main.log`), pas dans ce que latexmk affiche :
//! - latexmk affiche toutes les passes à la suite ; les renvois que la
//!   première ne connaît pas encore y restent, alors que la dernière les a
//!   tous résolus ;
//! - recompiler sans rien changer n'affiche que « Nothing to do », et
//!   l'erreur, toujours là, disparaissait de l'écran.
//!
//! `-file-line-error` donne le fichier et la ligne d'une erreur. Un
//! avertissement ne dit que sa ligne : son fichier est celui que TeX lisait à
//! ce moment, que l'on suit par les parenthèses du journal
//! (`(./chapitres/un.tex … )`).

mod limited;

use regex::Regex;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::LazyLock,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Issue {
    pub severity: Severity,
    pub message: String,
    /// Nom écrit par l'outil : relatif au dossier de compilation, ou absolu
    /// pour un fichier de la distribution TeX.
    pub file: Option<String>,
    pub line: Option<u32>,
    pub context: Context,
}

/// Ce que TeX tenait en s'arrêtant : de quoi retrouver le mot en cause.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Context {
    /// Début de la ligne, jusqu'à l'arrêt.
    pub read: Option<String>,
    /// Texte pris en entier avant d'être composé (une note, une légende), lui
    /// aussi jusqu'à l'arrêt ; ou celui d'une ligne trop longue.
    pub held: Option<String>,
    /// Argument dont la fin manque.
    pub runaway: Option<String>,
}

/// Ce qu'une compilation laisse à lire.
#[derive(Default)]
pub struct Compile {
    pub issues: Vec<Issue>,
    /// Fichiers que TeX a ouverts, dans l'ordre.
    pub opened: Vec<String>,
}

impl Issue {
    fn new(severity: Severity, message: impl Into<String>) -> Self {
        Self {
            severity,
            message: message.into(),
            file: None,
            line: None,
            context: Context::default(),
        }
    }

    fn at(mut self, place: Option<(String, u32)>) -> Self {
        if let Some((file, line)) = place {
            self.file = Some(file);
            self.line = Some(line);
        }
        self
    }

    fn within(mut self, context: Context) -> Self {
        self.context = context;
        self
    }
}

fn pattern(source: &str) -> Regex {
    Regex::new(source).expect("motif du journal TeX")
}

/// `./chapitres/un.tex:5: Undefined control sequence.`
static LOCATED: LazyLock<Regex> = LazyLock::new(|| pattern(r"^(.+?):(\d+): (.*)$"));
/// Rappel du texte lu, sous une erreur : `l.5 Les glaciers \foo`.
static CONTEXT: LazyLock<Regex> = LazyLock::new(|| pattern(r"^l\.(\d+)(?: |$)"));
static WARNING: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"^(?:LaTeX|(?:Package|Class|Module) (\S+)) Warning: (.*)$"));
static INPUT_LINE: LazyLock<Regex> = LazyLock::new(|| pattern(r"\s*on input line (\d+)\.?"));
static BOX: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"^(?:Overfull|Underfull) \\([hv])box \([^)]*\)"));
static BOX_LINE: LazyLock<Regex> = LazyLock::new(|| pattern(r"\s*at lines? (\d+)(?:--\d+)?"));
static COMMAND: LazyLock<Regex> = LazyLock::new(|| pattern(r"\\(?:[A-Za-z@]+|.)"));
/// BibTeX : `I was expecting a `,' or a `}'---line 3 of file refs.bib`.
static BIBTEX: LazyLock<Regex> = LazyLock::new(|| pattern(r"^(.*)---line (\d+) of file (.+)$"));
static BIBER_SOURCE: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"Found BibTeX data source '(.+)'$"));
/// `\include` d'un fichier absent : TeX continue sans lui.
static NO_FILE: LazyLock<Regex> = LazyLock::new(|| pattern(r"^No file (.+\.tex)\.$"));
/// `(\end occurred inside a group at level 1)`, `(\end occurred when \iftrue on
/// line 7 was incomplete)` : quelque chose n'a jamais été refermé.
static LEFT_OPEN: LazyLock<Regex> = LazyLock::new(|| pattern(r"^\((\\end occurred .+)\)\s*$"));
static BIBER_SYNTAX: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"^BibTeX subsystem: .+?, line (\d+), (.*)$"));

/// Début du message qui nomme une bibliographie absente.
pub const NO_BIBLIOGRAPHY: &str = "Bib file not found: ";

/// Problèmes de la compilation de `root`, erreurs d'abord. `output` est ce que
/// latexmk ou tectonic a affiché. Un échec en nomme toujours au moins une.
pub fn read_compile(root: &Path, output: &str, latexmk: bool, failed: bool) -> Compile {
    let dir = root.parent().unwrap_or_else(|| Path::new("."));
    let mut logs = limited::Logs::default();
    let mut compile = if latexmk {
        match logs.read(&transcript(root, dir, output)) {
            Some(log) => read_transcript(&log, dir),
            // Pas de transcription : l'affichage a la même forme.
            None => read_transcript(output.as_bytes(), dir),
        }
    } else {
        Compile {
            issues: read_tectonic(output, dir),
            opened: Vec::new(),
        }
    };
    let issues = &mut compile.issues;
    if latexmk {
        issues.extend(missing_bibliographies(output));
    }
    if failed {
        for log in failed_rules(output)
            .into_iter()
            .filter_map(|(rule, _)| logs.read(&bibliography_log(rule, dir)?))
        {
            issues.extend(read_bibliography(&String::from_utf8_lossy(&log)));
        }
        if !issues.iter().any(|issue| issue.severity == Severity::Error) {
            issues.push(Issue::new(Severity::Error, failure(output)));
        }
    }
    if logs.shortened {
        issues.push(Issue::new(Severity::Warning,
            "Journal de compilation volumineux. Seule la fin est analysée, le fichier complet reste sur le disque."));
    }
    compile.issues = sorted(compile.issues);
    compile
}

/// Ce que TeX a écrit à sa dernière passe. Il dit où (`Transcript written on
/// build/main.log.`) ; s'il n'avait rien à refaire, la transcription d'avant
/// vaut toujours.
fn transcript(root: &Path, dir: &Path, output: &str) -> PathBuf {
    let written = output
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix("Transcript written on "))
        .map(|name| dir.join(name.trim_end().trim_end_matches('.').trim_matches('"')));
    written.unwrap_or_else(|| root.with_extension("log"))
}

/// Bibliographies que latexmk a cherchées en vain. Il n'en fait pas une
/// erreur : le PDF sort sans elles.
fn missing_bibliographies(output: &str) -> Vec<Issue> {
    let mut lines = output.lines();
    let mut names = Vec::new();
    while lines.any(|line| line.starts_with("Bib file(s) not found in search path")) {
        for name in lines.by_ref().map_while(|line| line.strip_prefix("  ")) {
            if !names.contains(&name.trim()) {
                names.push(name.trim());
            }
        }
    }
    names
        .into_iter()
        .map(|name| Issue::new(Severity::Warning, format!("{NO_BIBLIOGRAPHY}{name}")))
        .collect()
}

/// Échec que ni TeX ni la bibliographie n'expliquent : ce qu'en dit latexmk.
fn failure(output: &str) -> String {
    if let Some((rule, text)) = failed_rules(output).first() {
        return format!("{rule} : {text}");
    }
    output
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map_or_else(
            || "La compilation n'a rien produit.".to_string(),
            |line| line.trim_start_matches("Latexmk: ").to_string(),
        )
}

/// Fichiers nommés par le journal, relatifs au dossier de compilation.
struct Folder<'a> {
    dir: &'a Path,
    lines: HashMap<String, Option<u32>>,
}

impl<'a> Folder<'a> {
    fn new(dir: &'a Path) -> Self {
        Self {
            dir,
            lines: HashMap::new(),
        }
    }

    fn has(&self, name: &str) -> bool {
        self.dir.join(name).is_file()
    }

    /// Nombre de lignes de `name` (`None` : illisible).
    fn line_count(&mut self, name: &str) -> Option<u32> {
        let dir = self.dir;
        *self.lines.entry(name.to_string()).or_insert_with(|| limited::line_count(&dir.join(name)))
    }

    /// Nom du fichier que TeX vient d'ouvrir, lu juste après sa parenthèse, et
    /// la place qu'il y prend. Rien ne le termine dans le journal
    /// (`(./mes chapitres/un.tex [1]`) : le bon est le plus court qui existe.
    /// Une parenthèse ordinaire n'en a pas.
    fn opened(&self, rest: &str) -> Option<(String, usize)> {
        let ends = rest
            .char_indices()
            .filter(|(_, c)| matches!(c, ' ' | '(' | ')'))
            .map(|(at, _)| at)
            .chain([rest.len()]);
        let mut first = None;
        for end in ends.filter(|end| *end > 0).take(24) {
            // Un nom à espaces a longtemps été écrit entre guillemets.
            let name = rest[..end].trim_matches('"');
            first.get_or_insert((name, end));
            if name.contains(['.', '/']) && self.has(name) {
                return Some((name.to_string(), end));
            }
        }
        // Fichier effacé depuis (`main.out`) : son chemin suffit.
        first
            .filter(|(name, _)| {
                (name.starts_with("./") || name.starts_with("../") || name.starts_with('/'))
                    && Path::new(name).extension().is_some()
            })
            .map(|(name, end)| (name.to_string(), end))
    }
}

/// Fichiers ouverts à cet endroit du journal, du document au plus profond.
struct Reading<'a> {
    folder: Folder<'a>,
    open: Vec<String>,
    /// Tous, refermés ou non.
    opened: Vec<String>,
    /// Une parenthèse a refermé plus que ce qui était ouvert.
    lost: bool,
}

impl Reading<'_> {
    /// TeX écrit ` (nom` en ouvrant un fichier et `)` en le refermant. Les
    /// parenthèses d'un message, elles, se referment sur leur ligne.
    fn follow(&mut self, line: &str) {
        let mut ordinary = 0usize;
        let mut at = 0;
        while let Some(found) = line[at..].find(['(', ')']) {
            let here = at + found;
            at = here + 1;
            if line.as_bytes()[here] == b')' {
                if ordinary > 0 {
                    ordinary -= 1;
                } else {
                    self.lost |= self.open.pop().is_none();
                }
                continue;
            }
            let may_open = here == 0 || line.as_bytes()[here - 1] == b' ';
            let name = if may_open {
                self.folder.opened(&line[at..])
            } else {
                None
            };
            match name {
                Some((name, length)) => {
                    self.opened.push(name.clone());
                    self.open.push(name);
                    at += length;
                }
                None => ordinary += 1,
            }
        }
    }

    /// Ligne `line` du fichier en cours de lecture. Un fichier trop court pour
    /// l'avoir n'est pas le bon : mieux vaut aucun lien qu'un lien ailleurs.
    fn here(&mut self, line: u32) -> Option<(String, u32)> {
        let name = self.open.last()?.clone();
        let count = self.folder.line_count(&name)?;
        (line >= 1 && line <= count).then_some((name, line))
    }
}

/// Lignes du journal, recollées. TeX les coupe à 79 caractères ; Atelier le
/// lance sans cette coupure, mais relit aussi un journal écrit dans Terminal.
fn whole_lines(log: &[u8]) -> Vec<String> {
    const WIDTH: usize = 79;
    let raw: Vec<&[u8]> = log
        .split(|b| *b == b'\n')
        .map(|line| line.strip_suffix(b"\r").unwrap_or(line))
        // Statistiques et liste des polices : plus rien à y lire.
        .take_while(|line| !line.starts_with(b"Here is how much of TeX's memory"))
        .collect();
    let chars = |line: &[u8]| String::from_utf8_lossy(line).chars().count();
    // La première ligne (version de TeX) n'est jamais coupée.
    let cut = !raw.iter().skip(1).any(|line| chars(line) > WIDTH);
    let mut lines: Vec<String> = Vec::with_capacity(raw.len());
    let mut whole: Vec<u8> = Vec::new();
    for (index, line) in raw.iter().enumerate() {
        whole.extend_from_slice(line);
        let continued = cut
            && (line.len() == WIDTH || chars(line) == WIDTH)
            && raw.get(index + 1).is_some_and(|next| !begins_anew(next));
        if !continued {
            lines.push(String::from_utf8_lossy(&whole).into_owned());
            whole.clear();
        }
    }
    lines
}

/// Une ligne qui en commence une autre, et ne peut pas être la suite coupée
/// de la précédente.
fn begins_anew(line: &[u8]) -> bool {
    line.is_empty()
        || [
            &b"! "[..],
            b"LaTeX ",
            b"Package ",
            b"Class ",
            b"Overfull ",
            b"Underfull ",
            b"File: ",
        ]
        .iter()
        .any(|start| line.starts_with(start))
}

/// Problèmes de la transcription `log` d'un document compilé dans `dir`.
fn read_transcript(log: &[u8], dir: &Path) -> Compile {
    let lines = whole_lines(log);
    let mut reading = Reading {
        folder: Folder::new(dir),
        open: Vec::new(),
        opened: Vec::new(),
        lost: false,
    };
    let mut issues: Vec<Issue> = Vec::new();
    let mut runaway: Option<String> = None;
    // Erreur annoncée sans lieu (« File `x.tex' not found ») : l'arrêt qui
    // suit le donne.
    let mut homeless: Option<usize> = None;
    let mut index = 0;
    while index < lines.len() {
        let line = lines[index].as_str();
        index += 1;
        if let Some((place, message)) = located(line, &reading.folder) {
            if message.trim_start().starts_with("==> Fatal error") {
                if let Some(at) = homeless.take() {
                    (issues[at].file, issues[at].line) = (Some(place.0), Some(place.1));
                }
                continue;
            }
            if message.starts_with("Emergency stop")
                && let Some(at) = homeless.take()
            {
                (issues[at].file, issues[at].line) = (Some(place.0), Some(place.1));
                continue;
            }
            let message = whole_message(message, &lines, &mut index);
            let message = with_command(message, lines.get(index));
            let stop = stopped(&lines, index).unwrap_or_default();
            index = stop.after.max(index);
            let context = Context {
                runaway: runaway.take(),
                ..stop.context
            };
            issues.push(
                Issue::new(Severity::Error, message)
                    .at(Some(place))
                    .within(context),
            );
            continue;
        }
        if let Some(message) = line.strip_prefix("! ") {
            let message = message.trim();
            if message.is_empty() || message.starts_with("==> Fatal error") {
                continue;
            }
            // `<*> ./main.tex` : TeX a lu tout le document sans trouver sa fin.
            if let Some(name) = lines
                .get(index)
                .and_then(|next| next.strip_prefix("<*> "))
                .filter(|_| message.starts_with("Emergency stop"))
            {
                let name = name.trim().trim_matches('"');
                let name = if reading.folder.has(name) {
                    name.to_string()
                } else {
                    format!("{name}.tex")
                };
                let last = reading.folder.line_count(&name);
                issues.push(
                    Issue::new(Severity::Error, "File ended without \\end{document}.")
                        .at(last.map(|last| (name, last))),
                );
                continue;
            }
            let message = whole_message(message, &lines, &mut index);
            let message = with_command(message, lines.get(index));
            let stop = stopped(&lines, index).unwrap_or_default();
            index = stop.after.max(index);
            let place = reading.here(stop.line);
            homeless = place.is_none().then_some(issues.len());
            let context = Context {
                runaway: runaway.take(),
                ..stop.context
            };
            issues.push(
                Issue::new(Severity::Error, message)
                    .at(place)
                    .within(context),
            );
            continue;
        }
        if line.starts_with("Runaway ") && line.ends_with('?') {
            runaway = lines.get(index).cloned();
            index += 1;
            continue;
        }
        // `!pdfTeX error: pdflatex (file ./fig.png): …` : ni ligne ni contexte.
        if let Some(message) = line.strip_prefix('!').filter(|rest| rest.contains("error")) {
            issues.push(Issue::new(Severity::Error, message.trim()));
            continue;
        }
        if let Some(found) = WARNING.captures(line) {
            let package = found.get(1).map(|name| format!("({})", name.as_str()));
            let mut message = found[2].trim().to_string();
            while let Some(next) = lines.get(index) {
                let more = match &package {
                    Some(package) => next.strip_prefix(package.as_str()),
                    None => next.strip_prefix("  "),
                };
                let Some(more) = more.map(str::trim).filter(|more| !more.is_empty()) else {
                    break;
                };
                message.push(' ');
                message.push_str(more);
                index += 1;
            }
            // Le détail est déjà dans la liste, renvoi par renvoi.
            if message.starts_with("There were ") {
                continue;
            }
            let at = INPUT_LINE
                .captures(&message)
                .and_then(|n| n[1].parse().ok());
            let place = at.and_then(|at| reading.here(at));
            let message = INPUT_LINE.replace(&message, "").into_owned();
            issues.push(Issue::new(Severity::Warning, message).at(place));
            continue;
        }
        if let Some(found) = BOX.captures(line) {
            let at = BOX_LINE.captures(line).and_then(|n| n[1].parse().ok());
            let place = at.and_then(|at| reading.here(at));
            let message = BOX_LINE.replace(line.trim_end_matches(" []"), "");
            // Le texte de la ligne trop large suit : ses parenthèses sont
            // celles de l'auteur, pas des fichiers.
            let held = lines
                .get(index)
                .filter(|text| &found[1] == "h" && !text.is_empty())
                .cloned();
            index += usize::from(held.is_some());
            let context = Context {
                held,
                ..Context::default()
            };
            issues.push(
                Issue::new(Severity::Warning, message.trim())
                    .at(place)
                    .within(context),
            );
            continue;
        }
        if NO_FILE.is_match(line) {
            issues.push(Issue::new(Severity::Warning, line));
            continue;
        }
        if let Some(found) = LEFT_OPEN.captures(line) {
            // `### simple group (level 1) entered at line 5 ({)`
            let entered = lines[index..]
                .iter()
                .take(4)
                .find(|next| next.starts_with("### ") && next.contains(" at line "))
                .map_or("", |next| next.trim_start_matches("### "));
            let message = format!("{} {entered}", &found[1]);
            issues.push(Issue::new(Severity::Warning, message.trim()));
            continue;
        }
        reading.follow(line);
    }
    // Un document lu jusqu'au bout a tout refermé. Sinon un message portait
    // une parenthèse seule, et les fichiers qui suivent sont décalés : mieux
    // vaut un avertissement sans lien qu'un lien vers un autre chapitre.
    let failed = issues.iter().any(|issue| issue.severity == Severity::Error);
    if reading.lost || !(failed || reading.open.is_empty()) {
        for issue in &mut issues {
            if issue.severity == Severity::Warning {
                (issue.file, issue.line) = (None, None);
            }
        }
    }
    Compile {
        issues: sorted(issues),
        opened: reading.opened,
    }
}

/// `fichier:ligne: message`, quand `fichier` en est bien un.
fn located<'t>(line: &'t str, folder: &Folder) -> Option<((String, u32), &'t str)> {
    let found = LOCATED.captures(line)?;
    let name = found.get(1)?.as_str().trim_matches('"');
    let known = name.starts_with("./") || name.starts_with("../") || folder.has(name);
    let number = found[2].parse().ok()?;
    known.then(|| {
        (
            (name.to_string(), number),
            found.get(3).map_or("", |m| m.as_str()),
        )
    })
}

/// Message d'erreur entier : LaTeX et les paquets le continuent en retrait
/// jusqu'à une ligne vide.
fn whole_message(first: &str, lines: &[String], index: &mut usize) -> String {
    let mut message = first.trim().to_string();
    if !message.contains(" Error: ") {
        return message;
    }
    while let Some(next) = lines.get(*index) {
        let text = next.trim_start();
        let more = match next.strip_prefix('(') {
            // `(hyperref)                suite du message`
            Some(rest) => rest.split_once(") ").map(|(_, more)| more.trim_start()),
            None => (text.len() < next.len()).then_some(text),
        };
        let Some(more) = more.filter(|more| !more.is_empty()) else {
            break;
        };
        message.push(' ');
        message.push_str(more.trim_end());
        *index += 1;
    }
    message
}

/// Où TeX s'est arrêté, et l'indice de ce qui suit son rappel.
#[derive(Default)]
struct Stop {
    line: u32,
    context: Context,
    after: usize,
}

/// Rappel de TeX sous une erreur. Chaque niveau tient sur deux lignes : lu,
/// puis encore à lire ; le dernier est la ligne du fichier (`l.5 …`).
fn stopped(lines: &[String], from: usize) -> Option<Stop> {
    let mut held = None;
    for (index, line) in lines.iter().enumerate().skip(from).take(40) {
        if line.starts_with("! ") {
            return None;
        }
        if let Some(text) = line.strip_prefix("<argument> ") {
            held.get_or_insert_with(|| text.to_string());
        }
        if let Some(found) = CONTEXT.captures(line) {
            let read = &line[found.get(0)?.end()..];
            return Some(Stop {
                line: found[1].parse().ok()?,
                context: Context {
                    read: Some(readable(read)),
                    held: held.map(|text: String| readable(&text)),
                    runaway: None,
                },
                after: index + 2,
            });
        }
    }
    None
}

/// `^^I` pour une tabulation, `^^c3` pour un octet : TeX écrit ainsi ce qu'il
/// ne sait pas afficher.
fn readable(text: &str) -> String {
    static CODE: LazyLock<Regex> = LazyLock::new(|| pattern(r"\^\^(?:([0-9a-f]{2})|([@-_?]))"));
    if !text.contains("^^") {
        return text.to_string();
    }
    let mut bytes = Vec::with_capacity(text.len());
    let mut from = 0;
    for code in CODE.captures_iter(text) {
        let whole = code.get(0).expect("code");
        bytes.extend_from_slice(&text.as_bytes()[from..whole.start()]);
        bytes.push(match (code.get(1), code.get(2)) {
            (Some(hex), _) => u8::from_str_radix(hex.as_str(), 16).unwrap_or(b'?'),
            (_, Some(letter)) => letter.as_str().as_bytes()[0] ^ 64,
            _ => b'?',
        });
        from = whole.end();
    }
    bytes.extend_from_slice(&text.as_bytes()[from..]);
    String::from_utf8_lossy(&bytes).into_owned()
}

/// « Undefined control sequence. » ne dit pas laquelle : c'est la dernière
/// lue, au bout de la première ligne du rappel.
fn with_command(message: String, context: Option<&String>) -> String {
    if !message.starts_with("Undefined control sequence") {
        return message;
    }
    match context.and_then(|text| COMMAND.find_iter(text).last()) {
        Some(command) => format!("Undefined control sequence: {}", command.as_str()),
        None => message,
    }
}

/// Erreurs d'abord (TeX s'arrête dessus : elles sont au bout du journal,
/// derrière tous les avertissements), puis avertissements, puis lignes trop
/// larges ou trop lâches ; chacun une fois.
fn sorted(mut issues: Vec<Issue>) -> Vec<Issue> {
    // Ne pas construire des milliers d'explications et de liens pour le
    // même avertissement répété. Garder en priorité les erreurs, même
    // lorsqu'elles n'arrivent qu'après des milliers de lignes trop larges.
    const MAX: usize = 1024;
    issues.sort_by_cached_key(|issue| match issue.severity {
        Severity::Error => 0,
        Severity::Warning if !BOX.is_match(&issue.message) => 1,
        Severity::Warning => 2,
    });
    let mut seen = std::collections::HashSet::new();
    let mut kept: Vec<Issue> = Vec::with_capacity(issues.len().min(MAX + 1));
    let mut errors = 0;
    for issue in issues {
        if !seen.insert((issue.message.clone(), issue.file.clone(), issue.line)) {
            continue;
        }
        // Une erreur redit parfois l'avertissement qui l'a précédée.
        if issue.severity == Severity::Warning && kept[..errors].iter().any(|error| {
            error.file == issue.file && error.line == issue.line && error.message.contains(&issue.message)
        }) {
            continue;
        }
        if kept.len() == MAX {
            kept.push(Issue::new(Severity::Warning, format!(
                "Affichage limité aux {MAX} premiers problèmes. Consulte le journal de compilation pour la suite."
            )));
            break;
        }
        errors += usize::from(issue.severity == Severity::Error);
        kept.push(issue);
    }
    kept
}

/// Erreurs de BibTeX ou de biber, lues dans leur journal (`main.blg`).
fn read_bibliography(log: &str) -> Vec<Issue> {
    let mut issues = Vec::new();
    let mut source: Option<String> = None;
    let mut previous = "";
    for line in log.lines() {
        if let Some(found) = BIBTEX.captures(line) {
            // Le message tient parfois sur la ligne d'avant, seul.
            let message = match found[1].trim() {
                "" => previous.trim(),
                message => message,
            };
            issues.push(
                Issue::new(Severity::Error, message).at(found[2]
                    .parse()
                    .ok()
                    .map(|at| (found[3].trim().to_string(), at))),
            );
        } else if let Some(found) = BIBER_SOURCE.captures(line) {
            source = Some(found[1].to_string());
        } else if let Some((_, message)) = line.split_once("ERROR - ") {
            // biber lit une copie : la ligne est bonne, le nom non.
            issues.push(match BIBER_SYNTAX.captures(message) {
                Some(found) => Issue::new(Severity::Error, &found[2])
                    .at(source.clone().zip(found[1].parse().ok())),
                None => Issue::new(Severity::Error, message),
            });
        }
        previous = line;
    }
    sorted(issues)
}

/// Problèmes annoncés par tectonic (`error: main.tex:5: …`), qui ne laisse
/// pas de transcription.
fn read_tectonic(output: &str, dir: &Path) -> Vec<Issue> {
    let folder = Folder::new(dir);
    let mut issues = Vec::new();
    let mut closing = Vec::new();
    for line in output.lines() {
        let (severity, text) = if let Some(text) = line.strip_prefix("error: ") {
            (Severity::Error, text)
        } else if let Some(text) = line.strip_prefix("warning: ") {
            (Severity::Warning, text)
        } else {
            continue;
        };
        match LOCATED.captures(text) {
            Some(found) => {
                let name = &found[1];
                let name = if folder.has(name) || Path::new(name).extension().is_some() {
                    name.to_string()
                } else {
                    format!("{name}.tex")
                };
                let place = found[2].parse().ok().map(|at| (name, at));
                issues.push(Issue::new(severity, found[3].trim()).at(place));
            }
            // « halted on potentially-recoverable error as specified » : ne
            // compte que si rien d'autre n'explique l'échec.
            None if severity == Severity::Error => {
                closing.push(Issue::new(severity, text.trim_start_matches('!').trim()));
            }
            None => {}
        }
    }
    if !issues.iter().any(|issue| issue.severity == Severity::Error) {
        issues.append(&mut closing);
    }
    sorted(issues)
}

/// Règles que latexmk dit en échec, telles qu'il les nomme : `pdflatex`,
/// `bibtex main`, `biber main`… avec ce qu'il en dit.
fn failed_rules(output: &str) -> Vec<(&str, &str)> {
    let Some((_, summary)) = output.rsplit_once("Collected error summary") else {
        return Vec::new();
    };
    summary
        .lines()
        .skip(1)
        .take_while(|line| line.starts_with("  "))
        // Deux espaces : une règle ; davantage : la suite de son message.
        .filter(|line| !line.starts_with("   "))
        .filter_map(|line| line.trim_start().split_once(": "))
        .collect()
}

/// Où la règle `bibtex main` ou `biber main` a écrit son journal.
fn bibliography_log(rule: &str, dir: &Path) -> Option<PathBuf> {
    let base = rule
        .strip_prefix("bibtex ")
        .or_else(|| rule.strip_prefix("biber "))?;
    Some(dir.join(format!("{}.blg", base.trim())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn la_derniere_erreur_survit_a_un_journal_volumineux() {
        use std::io::{Seek, SeekFrom, Write};
        let dir = folder(&["main.tex"]);
        let root = dir.path().join("main.tex");
        let mut file = fs::File::create(root.with_extension("log")).unwrap();
        file.seek(SeekFrom::Start(64 << 20)).unwrap();
        file.write_all(b"\n./main.tex:3: Probleme final.\n").unwrap();
        let result = read_compile(&root, "", true, true);
        assert_eq!(result.issues[0].message, "Probleme final.");
        assert_eq!(result.issues[0].line, Some(3));
        assert!(result.issues.iter().any(|i| i.message.contains("volumineux")));
    }

    #[test]
    fn les_avertissements_repetes_ne_masquent_pas_les_erreurs() {
        let mut list: Vec<_> = (0..3000).map(|k| Issue::new(Severity::Warning, format!("warning {k}"))).collect();
        list.push(Issue::new(Severity::Error, "error"));
        let issues = sorted(list);
        assert_eq!(issues.len(), 1025);
        assert_eq!(issues[0].severity, Severity::Error);
        assert!(issues.last().unwrap().message.contains("limité"));
    }

    /// Dossier où chaque fichier nommé compte 12 lignes.
    fn folder(names: &[&str]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for name in names {
            let path = dir.path().join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "ligne\n".repeat(11) + "ligne").unwrap();
        }
        dir
    }

    /// `E ./main.tex:5 | message`
    fn shown(issues: &[Issue]) -> Vec<String> {
        issues
            .iter()
            .map(|issue| {
                let kind = match issue.severity {
                    Severity::Error => "E",
                    Severity::Warning => "W",
                };
                let place = match (&issue.file, issue.line) {
                    (Some(file), Some(line)) => format!("{file}:{line}"),
                    _ => "-".to_string(),
                };
                format!("{kind} {place} | {}", issue.message)
            })
            .collect()
    }

    fn read(names: &[&str], log: &str) -> Vec<String> {
        shown(&read_transcript(log.as_bytes(), folder(names).path()).issues)
    }

    #[test]
    fn an_error_names_its_chapter_its_line_and_its_command() {
        let log = r"This is pdfTeX, Version 3.141592653-2.6-1.40.25 (TeX Live 2023/Debian)
**./main.tex
(./main.tex
LaTeX2e <2023-11-01> patch level 1
(/usr/share/texlive/texmf-dist/tex/latex/base/report.cls
Document Class: report 2023/05/17 v1.4n Standard LaTeX document class
) (./main.aux (./chapitres/un.aux)) (./chapitres/un.tex
Chapter 1.

LaTeX Warning: Reference `plus-loin' on page 1 undefined on input line 3.

./chapitres/un.tex:5: Undefined control sequence.
l.5 Les glaciers \alb
                     edo fondent (vite.
Here is how much of TeX's memory you used:
 9567 strings out of 476080

./chapitres/un.tex:5:  ==> Fatal error occurred, no output PDF file produced!
";
        assert_eq!(
            read(&["main.tex", "chapitres/un.tex"], log),
            [
                r"E ./chapitres/un.tex:5 | Undefined control sequence: \alb",
                r"W ./chapitres/un.tex:3 | Reference `plus-loin' on page 1 undefined",
            ]
        );
    }

    #[test]
    fn a_missing_file_is_reported_where_it_is_asked_for() {
        let log = r"(./main.tex (./chapitres/deux.tex
Chapter 2.

! LaTeX Error: File `chapitres/absent.tex' not found.

Type X to quit or <RETURN> to proceed,
or enter new name. (Default extension: tex)

Enter file name: 
./chapitres/deux.tex:5: Emergency stop.
<read *> 
         
l.5 \input{chapitres/absent}
                           ^^M 
./chapitres/deux.tex:5:  ==> Fatal error occurred, no output PDF file produced!
";
        assert_eq!(
            read(&["main.tex", "chapitres/deux.tex"], log),
            ["E ./chapitres/deux.tex:5 | LaTeX Error: File `chapitres/absent.tex' not found."]
        );
    }

    #[test]
    fn a_document_without_its_end_points_to_its_last_line() {
        let log = "(./main.tex\n[1] [2])\n! Emergency stop.\n<*> ./main.tex\n               \n*** (job aborted, no legal \\end found)\n";
        assert_eq!(
            read(&["main.tex"], log),
            [r"E ./main.tex:12 | File ended without \end{document}."]
        );
    }

    #[test]
    fn a_package_error_keeps_its_continuation_and_not_the_help_text() {
        let log = r"(./main.tex
./main.tex:3: Package babel Error: Unknown option 'francais'. Either you misspelled it
(babel)                or the language definition file francais.ldf was not found.

See the babel package documentation for explanation.
Type  H <return>  for immediate help.
 ...

l.3 \usepackage
               [francais]{babel}
";
        assert_eq!(
            read(&["main.tex"], log),
            [
                "E ./main.tex:3 | Package babel Error: Unknown option 'francais'. Either you misspelled it or the language definition file francais.ldf was not found."
            ]
        );
    }

    const WARNINGS: &str = r"(./main.tex (./main.aux) (./chapitres/un.tex

LaTeX Warning: Reference `a' on page 1 undefined on input line 2.

(./mes parties/d(2).tex
Overfull \hbox (267.9pt too wide) in paragraph at lines 7--8
 \T1/cmr/m/n/10 Un mot (jamais re-fer-mé
 []

Étape (un) du chapitre
) [1]

Package natbib Warning: Citation `personne2020' on page 2 undefined on input line 8.

) [2] (./chapitres/deux.tex

LaTeX Warning: Reference `b' on page 3 undefined on input line 4.


LaTeX Warning: `h' float specifier changed to `ht'.

)

LaTeX Warning: There were undefined references.


Package rerunfilecheck Warning: File `main.out' has changed.
(rerunfilecheck)                Rerun to get outlines right
(rerunfilecheck)                or use package `bookmark'.

)
";

    #[test]
    fn a_warning_goes_to_the_file_tex_was_reading() {
        let names = [
            "main.tex",
            "chapitres/un.tex",
            "chapitres/deux.tex",
            "mes parties/d(2).tex",
        ];
        assert_eq!(
            read(&names, WARNINGS),
            [
                "W ./chapitres/un.tex:2 | Reference `a' on page 1 undefined",
                "W ./chapitres/un.tex:8 | Citation `personne2020' on page 2 undefined",
                "W ./chapitres/deux.tex:4 | Reference `b' on page 3 undefined",
                "W - | `h' float specifier changed to `ht'.",
                "W - | File `main.out' has changed. Rerun to get outlines right or use package `bookmark'.",
                r"W ./mes parties/d(2).tex:7 | Overfull \hbox (267.9pt too wide) in paragraph",
            ],
            "les lignes trop larges passent après le reste"
        );
    }

    #[test]
    fn a_lone_parenthesis_in_a_message_never_shifts_the_links() {
        let names = [
            "main.tex",
            "chapitres/un.tex",
            "chapitres/deux.tex",
            "mes parties/d(2).tex",
        ];
        let with = |message| read(&names, &WARNINGS.replace("Étape (un) du chapitre", message));
        // Ouverte et jamais fermée, elle ne compte pas au-delà de sa ligne.
        assert_eq!(with("Étape (un"), read(&names, WARNINGS));
        // Fermée sans avoir été ouverte, elle referme un fichier à tort : plus
        // aucun lien n'est sûr.
        let placed: Vec<String> = with("Étape un :-)")
            .into_iter()
            .filter(|line| !line.starts_with("W - "))
            .collect();
        assert_eq!(placed, [""; 0]);
    }

    #[test]
    fn a_line_the_file_does_not_have_gives_no_link() {
        let log = "(./main.tex\n\nLaTeX Warning: Reference `a' on page 1 undefined on input line 300.\n\n)\n";
        assert_eq!(
            read(&["main.tex"], log),
            ["W - | Reference `a' on page 1 undefined"]
        );
    }

    /// Sans `max_print_line`, TeX coupe à 79 caractères, n'importe où.
    fn cut_at_79(log: &str) -> String {
        let mut cut = String::new();
        for line in log.lines() {
            let chars: Vec<char> = line.chars().collect();
            let pieces: Vec<String> = chars
                .chunks(79)
                .map(|piece| piece.iter().collect())
                .collect();
            cut += &(pieces.join("\n") + "\n");
        }
        cut
    }

    #[test]
    fn a_log_written_in_a_terminal_is_joined_back() {
        let long = "chapitres/un-chapitre-dont-le-nom-n-en-finit-plus-de-s-allonger.tex";
        let log = format!(
            "(./main.tex (./chapitres/deux.tex) (./{long}\n\nLaTeX Warning: Citation `quelqu-un-dont-la-clé-est-très-longue-2020' on page 1 undefined on input line 4.\n\n))\n"
        );
        let names = ["main.tex", "chapitres/deux.tex", long];
        let expected = [format!(
            "W ./{long}:4 | Citation `quelqu-un-dont-la-clé-est-très-longue-2020' on page 1 undefined"
        )];
        assert_eq!(read(&names, &log), expected);
        assert_eq!(read(&names, &cut_at_79(&log)), expected);

        let log = format!(
            "(./main.tex (./{long}\n./{long}:6: Package amsmath Error: \\bar allowed only in math mode.\n\nl.6 \\bar\n         \n"
        );
        let expected = [format!(
            "E ./{long}:6 | Package amsmath Error: \\bar allowed only in math mode."
        )];
        assert_eq!(read(&names, &log), expected);
        assert_eq!(read(&names, &cut_at_79(&log)), expected);
    }

    #[test]
    fn a_broken_bibliography_names_its_file_and_line() {
        let bibtex = "Database file #1: refs.bib\nI was expecting a `,' or a `}'---line 3 of file refs.bib\n :   \n :   title = {Un titre},\nWarning--empty year in a2020\n";
        assert_eq!(
            shown(&read_bibliography(bibtex)),
            ["E refs.bib:3 | I was expecting a `,' or a `}'"]
        );
        let biber = r#"[182] bibtex.pm:1519> INFO - Found BibTeX data source 'refs.bib'
[207] Utils.pm:399> ERROR - BibTeX subsystem: /tmp/biber_tmp_7eLu/8fe4_25576.utf8, line 3, syntax error: found "title", expected end of entry
[207] Biber.pm:136> INFO - ERRORS: 1
"#;
        assert_eq!(
            shown(&read_bibliography(biber)),
            [r#"E refs.bib:3 | syntax error: found "title", expected end of entry"#]
        );
    }

    #[test]
    fn tectonic_messages_are_placed_too() {
        let dir = folder(&["main.tex", "chapitres/un.tex"]);
        let output = "note: Running TeX ...\nwarning: chapitres/un.tex:4: Overfull \\hbox (12.0pt too wide) in paragraph at lines 4--5\nerror: chapitres/un:5: Undefined control sequence\nerror: halted on potentially-recoverable error as specified\n";
        assert_eq!(
            shown(&read_tectonic(output, dir.path())),
            [
                "E chapitres/un.tex:5 | Undefined control sequence",
                r"W chapitres/un.tex:4 | Overfull \hbox (12.0pt too wide) in paragraph at lines 4--5",
            ]
        );
        assert_eq!(
            shown(&read_tectonic("error: failed to open bundle\n", dir.path())),
            ["E - | failed to open bundle"]
        );
    }

    /// Recompiler sans rien changer : latexmk ne relance rien et n'affiche plus
    /// l'erreur. Elle est toujours dans la transcription.
    #[test]
    fn an_error_stays_listed_when_nothing_is_compiled_again() {
        let dir = folder(&["main.tex", "chapitres/un.tex"]);
        let root = dir.path().join("main.tex");
        fs::write(
            dir.path().join("main.log"),
            "(./main.tex (./chapitres/un.tex\n./chapitres/un.tex:5: Too many }'s.\nl.5 trop}\n         \n",
        )
        .unwrap();
        let output = "Latexmk: Nothing to do for './main.tex'.\nCollected error summary (may duplicate other messages):\n  pdflatex: gave an error in previous invocation of latexmk.\n";
        assert_eq!(
            shown(&read_compile(&root, output, true, true).issues),
            ["E ./chapitres/un.tex:5 | Too many }'s."]
        );
    }

    /// latexmk affiche toutes les passes ; seule la dernière compte.
    #[test]
    fn a_reference_found_by_the_second_pass_is_not_a_problem() {
        let dir = folder(&["main.tex"]);
        let root = dir.path().join("main.tex");
        fs::create_dir(dir.path().join("build")).unwrap();
        fs::write(dir.path().join("build/main.log"), "(./main.tex [1])\n").unwrap();
        fs::write(
            dir.path().join("main.log"),
            "! Vieille erreur d'un autre jour.\n",
        )
        .unwrap();
        let output = "(./main.tex\n\nLaTeX Warning: Reference `a' on page 1 undefined on input line 3.\n\n)\nTranscript written on build/main.log.\n(./main.tex [1])\nTranscript written on build/main.log.\n";
        assert_eq!(
            shown(&read_compile(&root, output, true, false).issues),
            [""; 0]
        );
    }

    #[test]
    fn a_failure_always_says_something() {
        let dir = folder(&["main.tex"]);
        let root = dir.path().join("main.tex");
        fs::write(
            dir.path().join("main.blg"),
            "I was expecting a `,' or a `}'---line 3 of file refs.bib\n",
        )
        .unwrap();
        let bib = "Collected error summary (may duplicate other messages):\n  bibtex main: Bibtex errors: See file 'main.blg'\n\nLatexmk: Sometimes, the -f option can help\n";
        assert_eq!(
            shown(&read_compile(&root, bib, true, true).issues),
            ["E refs.bib:3 | I was expecting a `,' or a `}'"]
        );
        let rule = "Collected error summary (may duplicate other messages):\n  makeindex main.idx: Command for 'makeindex main.idx' gave return code 1\n      Refer to 'main.log'\n";
        assert_eq!(
            shown(&read_compile(&root, rule, true, true).issues),
            ["E - | makeindex main.idx : Command for 'makeindex main.idx' gave return code 1"]
        );
        assert_eq!(
            shown(&read_compile(&root, "Latexmk: Could not find file 'x'\n\n", true, true).issues),
            ["E - | Could not find file 'x'"]
        );
        assert_eq!(
            shown(&read_compile(&root, "", true, true).issues),
            ["E - | La compilation n'a rien produit."]
        );
    }
}
