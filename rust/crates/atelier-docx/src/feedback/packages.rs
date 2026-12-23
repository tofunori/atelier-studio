//! Ce qu'impriment les commandes des extensions courantes.
//!
//! « \SI{1.3}{\celsius} » s'imprime « 1.3 °C » : l'extension écrit un texte
//! que la source ne montre pas, et que Word montre. On l'écrit ici comme
//! pandoc, corrigé là où il se trompe : « m⁻² », une unité que le projet
//! déclare, une formule chimique, un sigle. `None` : une écriture inconnue, et
//! la commande se lit comme une mise en forme.

use super::latex::command_name;
use super::tex::{ARGUMENT, SUBSCRIPTS, SUPERSCRIPTS, group_end, inside, plain_letter};
use std::collections::{HashMap, HashSet};

/// Unités de siunitx.
const UNITS: [(&str, &str); 52] = [
    ("ampere", "A"),
    ("angstrom", "Å"),
    ("arcminute", "′"),
    ("arcsecond", "″"),
    ("astronomicalunit", "au"),
    ("atmosphere", "atm"),
    ("bar", "bar"),
    ("becquerel", "Bq"),
    ("bel", "B"),
    ("candela", "cd"),
    ("celsius", "°C"),
    ("coulomb", "C"),
    ("dalton", "Da"),
    ("day", "d"),
    ("decibel", "dB"),
    ("degree", "°"),
    ("degreeCelsius", "°C"),
    ("electronvolt", "eV"),
    ("farad", "F"),
    ("gram", "g"),
    ("gray", "Gy"),
    ("hectare", "ha"),
    ("henry", "H"),
    ("hertz", "Hz"),
    ("hour", "h"),
    ("joule", "J"),
    ("katal", "kat"),
    ("kelvin", "K"),
    ("kilogram", "kg"),
    ("knot", "kn"),
    ("kWh", "kW\u{a0}h"),
    ("liter", "L"),
    ("litre", "l"),
    ("lumen", "lm"),
    ("lux", "lx"),
    ("meter", "m"),
    ("metre", "m"),
    ("minute", "min"),
    ("mole", "mol"),
    ("nauticalmile", "M"),
    ("newton", "N"),
    ("ohm", "Ω"),
    ("pascal", "Pa"),
    ("percent", "%"),
    ("radian", "rad"),
    ("second", "s"),
    ("siemens", "S"),
    ("steradian", "sr"),
    ("tesla", "T"),
    ("tonne", "t"),
    ("volt", "V"),
    ("watt", "W"),
];
const PREFIXES: [(&str, &str); 20] = [
    ("yocto", "y"),
    ("zepto", "z"),
    ("atto", "a"),
    ("femto", "f"),
    ("pico", "p"),
    ("nano", "n"),
    ("micro", "μ"),
    ("milli", "m"),
    ("centi", "c"),
    ("deci", "d"),
    ("deca", "da"),
    ("hecto", "h"),
    ("kilo", "k"),
    ("mega", "M"),
    ("giga", "G"),
    ("tera", "T"),
    ("peta", "P"),
    ("exa", "E"),
    ("zetta", "Z"),
    ("yotta", "Y"),
];

/// Ce que le projet a déclaré, et ce qu'on a déjà lu.
#[derive(Debug, Clone, Default)]
pub(super) struct Packages {
    /// « \year » → « yr »
    units: HashMap<String, String>,
    /// Clé → le sigle, et ce qu'il abrège.
    acronyms: HashMap<String, (String, String)>,
    /// Ceux qu'on a déjà écrits en toutes lettres.
    met: HashSet<String>,
}

/// Combien d'arguments prend cette commande, si elle se lit ici.
pub(super) fn arity(name: &str) -> Option<usize> {
    match name {
        "si" | "unit" | "num" | "ang" | "numlist" | "ce" => Some(1),
        "SI" | "qty" | "numrange" | "SIlist" | "qtylist" => Some(2),
        "SIrange" | "qtyrange" => Some(3),
        _ => form(name).map(|_| 1),
    }
}

/// La même commande pour un autre nombre : « \SI{1.3}{\celsius} » et 1.4.
pub(super) fn with_number(source: &str, number: &str) -> Option<String> {
    let name = command_name(source);
    let mut at = 1 + name.len();
    while matches!(source.as_bytes().get(at)?, b'[') {
        at = group_end(source.as_bytes(), at, b'[', b']');
    }
    let end = group_end(source.as_bytes(), at, b'{', b'}');
    (matches!(name, "SI" | "qty" | "num" | "ang") && source[at..].starts_with('{')).then(|| format!("{}{{{number}}}{}", &source[..at], &source[end..]))
}

/// Combien d'arguments prend cette déclaration.
pub(super) fn declares(name: &str) -> Option<usize> {
    match name {
        "DeclareSIUnit" | "newglossaryentry" | "DeclareAcronym" | "acrodef" | "newacro" => Some(2),
        "newacronym" | "newabbreviation" => Some(3),
        _ => None,
    }
}

impl Packages {
    /// Ce qu'imprime cette commande avec ces arguments.
    pub fn print(&mut self, name: &str, args: &[&str]) -> Option<String> {
        match (name, args) {
            ("SI" | "qty", [value, unit]) => Some(measure(&number(value)?, &self.unit(unit)?)),
            ("si" | "unit", [unit]) => self.unit(unit),
            // Un nombre tout simple se lit comme du texte.
            ("num", [value]) => number(value).filter(|n| n.contains(|c: char| !c.is_ascii_digit() && c != '.')),
            ("SIrange" | "qtyrange", [from, to, unit]) => {
                let unit = self.unit(unit)?;
                Some(format!("{}–{}", measure(&number(from)?, &unit), measure(&number(to)?, &unit)))
            }
            ("numrange", [from, to]) => Some(format!("{}–{}", number(from)?, number(to)?)),
            ("SIlist" | "qtylist", [values, unit]) => list(values, &self.unit(unit)?),
            ("numlist", [values]) => list(values, ""),
            ("ang", [angle]) => {
                let parts = angle.split(';').zip(["°", "′", "″"]).filter(|(n, _)| !n.trim().is_empty());
                parts.map(|(n, sign)| Some(measure(&number(n)?, sign))).collect()
            }
            ("ce", [formula]) => chemistry(formula),
            (_, [key]) => self.acronym(name, key.trim()),
            _ => None,
        }
    }

    /// Une unité, un sigle que le projet déclare ; `option` : ce qui est entre
    /// crochets, `plain` : ce que dit un bout de LaTeX.
    pub fn declare(&mut self, name: &str, args: &[&str], option: Option<&str>, plain: impl Fn(&str) -> Option<String>) {
        let field = |list: &str, field: &str| -> Option<String> {
            let named = |at: &usize| !list[..*at].ends_with(char::is_alphabetic);
            let value = list.match_indices(field).map(|m| m.0).filter(named).find_map(|at| list[at + field.len()..].trim_start().strip_prefix('='))?.trim_start();
            plain(if value.starts_with('{') { inside(value, 0, group_end(value.as_bytes(), 0, b'{', b'}')) } else { value.split(',').next()?.trim() })
        };
        let known = match (name, args) {
            ("DeclareSIUnit", [unit, text]) => {
                if let Some(text) = self.unit(text).or_else(|| plain(text)) {
                    self.units.insert(unit.trim().trim_start_matches('\\').into(), text);
                }
                return;
            }
            ("newacronym" | "newabbreviation", [_, short, long]) if !option.is_some_and(|o| o.contains("plural")) => plain(short).zip(plain(long)),
            ("newglossaryentry", [_, entry]) => field(entry, "name").map(|n| (n, String::new())),
            ("DeclareAcronym", [_, entry]) => field(entry, "short").zip(field(entry, "long")),
            ("acrodef" | "newacro", [key, long]) => plain(option.unwrap_or(key)).zip(plain(long)),
            _ => None,
        };
        if let Some((key, known)) = args.first().zip(known) {
            self.acronyms.insert(key.trim().into(), known);
        }
    }

    /// Les sigles se redisent en toutes lettres : `\glsresetall`.
    pub fn forget(&mut self) {
        self.met.clear();
    }

    /// « \gls{smb} » : « surface mass balance (SMB) », puis « SMB ».
    fn acronym(&mut self, name: &str, key: &str) -> Option<String> {
        let (mut form, plural) = form(name)?;
        let (short, long) = self.acronyms.get(key)?;
        if form == Form::First {
            form = if !long.is_empty() && self.met.insert(key.into()) { Form::Full } else { Form::Short };
        }
        let s = if plural { "s" } else { "" };
        let text = match form {
            Form::Long => format!("{long}{s}"),
            Form::Full => format!("{long}{s} ({short}{s})"),
            _ => format!("{short}{s}"),
        };
        let mut chars = text.chars();
        let first = chars.next().filter(|_| name.starts_with(char::is_uppercase));
        Some(first.map_or(text.clone(), |c| c.to_uppercase().chain(chars).collect()))
    }

    /// Une unité, en commandes ou en clair : « \metre\per\second »,
    /// « m.s^{-1} » → « m s⁻¹ ».
    fn unit(&self, latex: &str) -> Option<String> {
        /// Un symbole, sa puissance, s'il divise.
        struct Part(String, String, bool);
        let mut parts: Vec<Part> = Vec::new();
        let (mut prefix, mut power, mut per) = (String::new(), String::new(), false);
        let mut rest = latex.trim_matches(['$', ' ']);
        while let Some(c) = rest.chars().next() {
            rest = &rest[c.len_utf8()..];
            let symbol = match c {
                '^' => {
                    parts.last_mut()?.1 = argument(&mut rest)?.into();
                    continue;
                }
                '\\' => {
                    let end = rest.find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(rest.len());
                    let name = &rest[..end];
                    rest = rest[end..].trim_start();
                    match name {
                        "" => {
                            let sign = rest.chars().next()?;
                            rest = &rest[sign.len_utf8()..];
                            if matches!(sign, ',' | ';' | ':' | ' ') {
                                continue;
                            }
                            sign.to_string()
                        }
                        "per" => {
                            per = true;
                            continue;
                        }
                        "square" | "cubic" | "raiseto" | "squared" | "cubed" | "tothe" => {
                            let value = match name {
                                "square" | "squared" => "2",
                                "cubic" | "cubed" => "3",
                                _ => argument(&mut rest)?,
                            };
                            // « \square\metre », « \metre\squared »
                            *(if matches!(name, "square" | "cubic" | "raiseto") { &mut power } else { &mut parts.last_mut()?.1 }) = value.into();
                            continue;
                        }
                        "text" | "mathrm" | "textrm" => argument(&mut rest)?.trim().into(),
                        _ => match PREFIXES.iter().find(|p| p.0 == name) {
                            Some(p) => {
                                prefix.push_str(p.1);
                                continue;
                            }
                            None => self.symbol(name)?,
                        },
                    }
                }
                '{' | '}' | '.' | '~' => continue,
                c if c.is_whitespace() => continue,
                '_' | '$' | '#' | '&' => return None,
                c => {
                    let end = rest.find(|c: char| "\\^{}.~_$#&".contains(c) || c.is_whitespace()).unwrap_or(rest.len());
                    let run = std::iter::once(c).chain(rest[..end].chars()).map(plain_letter).collect();
                    rest = &rest[end..];
                    run
                }
            };
            parts.push(Part(std::mem::take(&mut prefix) + &symbol, std::mem::take(&mut power), std::mem::take(&mut per)));
        }
        let part = |Part(symbol, power, per): &Part| {
            let power = if *per { format!("-{}", if power.is_empty() { "1" } else { power }) } else { power.clone() };
            Some(format!("{symbol}{}", script(&power, SUPERSCRIPTS)?))
        };
        (prefix.is_empty() && power.is_empty() && !per).then(|| parts.iter().map(part).collect::<Option<Vec<_>>>())?.map(|all| all.join("\u{a0}"))
    }

    /// « \metre » → « m », « \um » → « μm ».
    fn symbol(&self, name: &str) -> Option<String> {
        let known = |name: &str| UNITS.iter().find(|u| u.0 == name).map(|u| u.1.to_string());
        let short = || {
            let is = |symbol: &str| UNITS.iter().any(|u| u.1 == symbol);
            let prefix = |c: char| "fpnumcdhkMGT".contains(c);
            let split = name.chars().next().filter(|c| prefix(*c) && is(&name[1..]))?;
            Some(format!("{}{}", if split == 'u' { 'μ' } else { split }, &name[1..]))
        };
        self.units.get(name).cloned().or_else(|| known(name)).or_else(|| UNITS.iter().any(|u| u.1 == name).then(|| name.into())).or_else(short)
    }
}

/// Ce qu'écrit une commande de sigle.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Form {
    /// En toutes lettres la première fois, puis en bref.
    First,
    Short,
    Long,
    Full,
}

/// « \Glspl » : sa forme, et si elle est au pluriel.
fn form(name: &str) -> Option<(Form, bool)> {
    let name = format!("{}{}", name.get(..1)?.to_lowercase(), &name[1..]);
    let one = name.strip_suffix("pl").or(name.strip_suffix('p')).unwrap_or(&name);
    let form = match one {
        "gls" | "ac" => Form::First,
        "acrshort" | "acs" | "glsxtrshort" => Form::Short,
        "acrlong" | "acl" | "glsxtrlong" => Form::Long,
        "acrfull" | "acf" | "glsxtrfull" => Form::Full,
        _ => return None,
    };
    Some((form, one.len() < name.len()))
}

/// Le groupe, le nombre ou le signe qui suit.
fn argument<'a>(rest: &mut &'a str) -> Option<&'a str> {
    let text = rest.trim_start();
    let end = match text.chars().next()? {
        '{' => group_end(text.as_bytes(), 0, b'{', b'}'),
        c => c.len_utf8(),
    };
    *rest = &text[end..];
    let inner = text[..end].trim_start_matches('{').trim_end_matches('}').trim();
    (!inner.is_empty()).then_some(inner)
}

/// « -2 » en exposant ou en indice ; `None` si ces signes n'y sont pas tous.
fn script(text: &str, set: &str) -> Option<String> {
    let sign = |c: char| "0123456789-+".chars().position(|d| d == if c == '−' { '-' } else { c });
    text.chars().map(|c| set.chars().nth(sign(c)?)).collect()
}

/// Un nombre : « 1.2e5 » → « 1.2 × 10⁵ ».
fn number(latex: &str) -> Option<String> {
    let text: String = latex.replace("\\pm", "+-").replace('E', "e").chars().filter(|c| !c.is_whitespace()).collect();
    if !text.chars().all(|c| c.is_ascii_digit() || "+-.,()<>xe".contains(c) || ARGUMENT.contains(c)) {
        return None;
    }
    let (value, power) = text.split_once('e').map_or((text.as_str(), None), |(value, power)| (value, Some(power)));
    let mut value = value.trim_start_matches('+').replace("+-", "\u{a0}±\u{a0}").replace('x', "\u{a0}×\u{a0}").replace('-', "−").replace(',', ".");
    let Some(power) = power else { return Some(value) };
    if value.contains('±') {
        value = format!("({value})");
    }
    let times = if value.is_empty() { "" } else { "\u{a0}×\u{a0}" };
    Some(format!("{value}{times}10{}", script(power.trim_start_matches('+'), SUPERSCRIPTS)?))
}

/// Un nombre et son unité ; un degré touche son nombre.
fn measure(number: &str, unit: &str) -> String {
    let blank = if number.is_empty() || matches!(unit, "" | "°" | "′" | "″") { "" } else { "\u{a0}" };
    format!("{number}{blank}{unit}")
}

/// « 1;2;3 » → « 1 m, 2 m, & 3 m ».
fn list(values: &str, unit: &str) -> Option<String> {
    let mut all: Vec<String> = values.split(';').map(|v| Some(measure(&number(v)?, unit))).collect::<Option<_>>()?;
    let last = all.pop()?;
    Some(if all.is_empty() { last } else { format!("{}, & {last}", all.join(", ")) })
}

/// Une formule chimique : « SO4^2- » → « SO₄²⁻ ».
fn chemistry(latex: &str) -> Option<String> {
    let mut out = String::new();
    let mut rest = latex.trim();
    while let Some(c) = rest.chars().next() {
        let holds = out.ends_with(|c: char| c.is_alphabetic() || matches!(c, ')' | ']') || SUBSCRIPTS.contains(c));
        let digits = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
        rest = &rest[c.len_utf8()..];
        match c {
            '0'..='9' if holds => {
                // « PM2.5 »
                if rest[digits - 1..].starts_with('.') && rest[digits..].starts_with(|c: char| c.is_ascii_digit()) {
                    return None;
                }
                out.push_str(&script(&format!("{c}{}", &rest[..digits - 1]), SUBSCRIPTS)?);
                rest = &rest[digits - 1..];
            }
            '^' if rest.starts_with('{') => out.push_str(&script(argument(&mut rest)?, SUPERSCRIPTS)?),
            '^' => {
                let end = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
                let end = end + usize::from(rest[end..].starts_with(['+', '-']));
                out.push_str(&script(&rest[..end], SUPERSCRIPTS)?);
                rest = &rest[end..];
            }
            '_' => out.push_str(&script(argument(&mut rest)?, SUBSCRIPTS)?),
            '-' if rest.starts_with('>') => {
                out.push('→');
                rest = &rest[1..];
            }
            '+' | '-' if holds && !rest.starts_with(|c: char| c.is_alphanumeric()) => out.push_str(&script(c.encode_utf8(&mut [0; 4]), SUPERSCRIPTS)?),
            '-' if holds => out.push('–'),
            '*' | '.' if !out.is_empty() => out.push('·'),
            c if c.is_alphanumeric() || matches!(c, '(' | ')' | '[' | ']' | ' ' | '+' | ',') => out.push(c),
            _ => return None,
        }
    }
    (!out.is_empty()).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Ce qu'impriment ces commandes, « · » pour un blanc insécable.
    fn printed(packages: &mut Packages, cases: &[(&str, &[&str], &str)]) {
        for (name, args, shown) in cases {
            assert_eq!(packages.print(name, args).map(|t| t.replace('\u{a0}', "·")).as_deref(), Some(*shown), "\\{name}{args:?}");
        }
    }

    #[test]
    fn a_quantity_prints_its_unit() {
        printed(
            &mut Packages::default(),
            &[
                ("SI", &["1.3", "\\celsius"], "1.3·°C"),
                ("SI", &["12", "\\metre\\per\\second"], "12·m·s⁻¹"),
                ("SI", &["12", "m/s"], "12·m/s"),
                ("SI", &["12", "m.s^{-1}"], "12·m·s⁻¹"),
                ("SI", &["5", "W m^{-2}"], "5·W·m⁻²"),
                ("SI", &["5", "W/m^2"], "5·W/m²"),
                ("qty", &["-0.004", "\\per\\second"], "−0.004·s⁻¹"),
                ("SI", &["0.012", "\\kilo\\metre\\squared"], "0.012·km²"),
                ("SI", &["0.012", "\\square\\kilo\\metre"], "0.012·km²"),
                ("SI", &["5", "\\kilogram\\per\\square\\metre\\per\\second"], "5·kg·m⁻²·s⁻¹"),
                ("SI", &["5", "\\watt\\per\\metre\\tothe{2}"], "5·W·m⁻²"),
                ("SI", &["5", "\\raiseto{4}\\metre"], "5·m⁴"),
                ("SI", &["95", "\\percent"], "95·%"),
                ("SI", &["95", "\\%"], "95·%"),
                ("SI", &["15", "\\degree"], "15°"),
                ("SI", &["3", "\\micro\\metre"], "3·μm"),
                ("SI", &["3", "\\um"], "3·μm"),
                ("SI", &["3", "\\hPa"], "3·hPa"),
                ("SI", &["5", "\\kg\\per\\m\\squared"], "5·kg·m⁻²"),
                ("SI", &["5", "\\ug\\per\\g"], "5·μg·g⁻¹"),
                ("SI", &["", "\\metre"], "m"),
                ("SI", &["1.2e5", "\\joule"], "1.2·×·10⁵·J"),
                ("SI", &["1.2 +- 0.3", "\\metre"], "1.2·±·0.3·m"),
                ("SI", &["1.2(3)", "\\metre"], "1.2(3)·m"),
                ("si", &["\\kilogram\\per\\cubic\\metre"], "kg·m⁻³"),
                ("unit", &["hPa"], "hPa"),
                ("SIrange", &["250", "500", "\\metre"], "250·m–500·m"),
                ("numrange", &["5", "10"], "5–10"),
                ("SIlist", &["1;2;3", "\\metre"], "1·m, 2·m, & 3·m"),
                ("num", &["1.2e-5"], "1.2·×·10⁻⁵"),
                ("num", &["e5"], "10⁵"),
                ("num", &["-3"], "−3"),
                ("num", &["1.2 \\pm 0.3e4"], "(1.2·±·0.3)·×·10⁴"),
                ("ang", &["15"], "15°"),
                ("ang", &["10;5;3"], "10°5′3″"),
            ],
        );
        // Un nombre tout simple se lit comme du texte ; une unité inconnue
        // ne s'invente pas.
        for (name, args) in [("num", vec!["12000.5"]), ("SI", vec!["5", "\\furlong"]), ("SI", vec!["n", "\\metre"]), ("SI", vec!["5", "\\metre\\per"])] {
            assert_eq!(Packages::default().print(name, &args), None, "\\{name}{args:?}");
        }
    }

    #[test]
    fn a_formula_prints_its_scripts() {
        let mut packages = Packages::default();
        printed(
            &mut packages,
            &[
                ("ce", &["CO2"], "CO₂"),
                ("ce", &["SO4^2-"], "SO₄²⁻"),
                ("ce", &["Na+"], "Na⁺"),
                ("ce", &["^{18}O"], "¹⁸O"),
                ("ce", &["^14C"], "¹⁴C"),
                ("ce", &["Ca(HCO3)2"], "Ca(HCO₃)₂"),
                ("ce", &["CaCO3 + H2O -> Ca^2+ + 2HCO3-"], "CaCO₃ + H₂O → Ca²⁺ + 2HCO₃⁻"),
            ],
        );
        assert_eq!(packages.print("ce", &["PM2.5"]), None);
        assert_eq!(packages.print("ce", &["$\\delta$O"]), None);
    }

    #[test]
    fn units_and_acronyms_follow_their_declaration() {
        let mut packages = Packages::default();
        let plain = |text: &str| Some(text.to_string());
        packages.declare("DeclareSIUnit", &["\\year", "yr"], None, plain);
        packages.declare("DeclareSIUnit", &["\\we", "\\metre~w.e."], None, plain);
        packages.declare("newacronym", &["smb", "SMB", "surface mass balance"], None, plain);
        packages.declare("newacronym", &["aws", "AWS", "station"], Some("longplural={stations}"), plain);
        packages.declare("newglossaryentry", &["firn", "name={firn}, description={Old snow}"], None, plain);
        packages.declare("DeclareAcronym", &["ela", "short = ELA , long = {equilibrium line, altitude}"], None, plain);
        packages.declare("acrodef", &["DEM", "digital elevation model"], None, plain);
        printed(
            &mut packages,
            &[
                ("SI", &["5", "\\giga\\tonne\\per\\year"], "5·Gt·yr⁻¹"),
                ("gls", &["smb"], "surface mass balance (SMB)"),
                ("gls", &["smb"], "SMB"),
                ("glspl", &["smb"], "SMBs"),
                ("Acrlong", &["smb"], "Surface mass balance"),
                ("Gls", &["firn"], "Firn"),
                ("acp", &["ela"], "equilibrium line, altitudes (ELAs)"),
                ("ac", &["DEM"], "digital elevation model (DEM)"),
                ("acs", &["DEM"], "DEM"),
            ],
        );
        packages.forget();
        printed(&mut packages, &[("gls", &["smb"], "surface mass balance (SMB)")]);
        assert_eq!(packages.print("gls", &["aws"]), None);
        assert_eq!(packages.print("gls", &["unknown"]), None);
    }
}
