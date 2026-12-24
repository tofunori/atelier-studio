//! Sortie et entrée d'un outil, bornées pour le fil et pour l'historique.
//!
//! Une commande peut écrire des mégaoctets. On garde le DÉBUT (ce qui a été
//! lancé, les en-têtes) et la FIN (le bilan, l'erreur) : ne garder que le début
//! cachait l'erreur d'un script bavard, ne garder que la fin cachait son
//! en-tête. La coupe tombe entre deux lignes et se dit dans l'event :
//! `truncated`, la longueur entière (`outputLength`, en octets) et le nombre de
//! lignes écrites (`outputLines`).

use serde_json::{json, Value};

/// Plus longue sortie portée par un event.
pub const OUTPUT_MAX: usize = 64 * 1024;

const HEAD: usize = 16 * 1024;
const TAIL: usize = OUTPUT_MAX - HEAD - GAP.len() - 2;

/// Ce qui remplace un passage retiré, seul sur sa ligne.
pub(crate) const GAP: &str = "[…]";

/// Sortie reçue d'un coup ou morceau par morceau.
#[derive(Debug, Clone, Default)]
pub struct ToolOutput {
    head: String,
    /// Suite de `head`. Dès qu'elle commence, tout y va : seule sa fin compte.
    tail: String,
    bytes: usize,
    line_breaks: usize,
}

impl From<&str> for ToolOutput {
    fn from(text: &str) -> Self {
        let mut output = Self::default();
        output.push(text);
        output
    }
}

impl ToolOutput {
    pub fn push(&mut self, text: &str) {
        self.bytes += text.len();
        self.line_breaks += text.bytes().filter(|byte| *byte == b'\n').count();
        let mut rest = text;
        if self.tail.is_empty() {
            let (head, after) = text.split_at(boundary_before(text, HEAD - self.head.len()));
            self.head.push_str(head);
            rest = after;
        }
        if rest.len() > TAIL {
            self.tail.clear();
            rest = last_bytes(rest, TAIL);
        }
        self.tail.push_str(rest);
        if self.tail.len() > 2 * TAIL {
            self.tail = last_bytes(&self.tail, TAIL).to_string();
        }
    }

    pub fn is_empty(&self) -> bool {
        self.bytes == 0
    }

    /// Il manque quelque chose à ce que rend `text`.
    pub fn is_cut(&self) -> bool {
        let kept = self.head.len() + self.tail.len();
        self.bytes > kept || kept > OUTPUT_MAX
    }

    pub fn text(&self) -> String {
        if !self.is_cut() {
            return format!("{}{}", self.head, self.tail);
        }
        // Une ligne plus longue que la moitié du morceau reste coupée en son
        // milieu : la chercher plus loin perdrait presque tout.
        let head = match self.head.rfind('\n') {
            Some(end) if end >= self.head.len() / 2 => &self.head[..end],
            _ => &self.head,
        };
        let tail = last_bytes(&self.tail, TAIL);
        let tail = match tail.find('\n') {
            Some(end) if end < tail.len() / 2 => &tail[end + 1..],
            _ => tail,
        };
        format!("{head}\n{GAP}\n{tail}")
    }

    fn lines(&self) -> usize {
        let last = if self.tail.is_empty() { &self.head } else { &self.tail };
        self.line_breaks + usize::from(!last.is_empty() && !last.ends_with('\n'))
    }

    /// Pose la sortie sur un event `tool_update`, avec ses marques de coupe.
    pub fn put(&self, event: &mut Value) {
        event["output"] = json!(self.text());
        if self.is_cut() {
            event["truncated"] = json!(true);
            event["outputLength"] = json!(self.bytes);
            event["outputLines"] = json!(self.lines());
        }
    }
}

/// Dernière frontière de caractère à `max` octets ou avant.
fn boundary_before(text: &str, max: usize) -> usize {
    let mut end = max.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    end
}

/// Le début d'un texte. Ce qui en manque se dit : on ne permet pas sans savoir.
pub(crate) fn shortened(text: &str, max: usize) -> String {
    let (shown, rest) = text.split_at(boundary_before(text, max));
    if rest.is_empty() {
        return text.to_string();
    }
    format!("{shown}\n… {} caractères de plus", rest.chars().count())
}

/// Les derniers caractères entiers d'un texte, en `max` octets au plus.
pub(crate) fn last_bytes(text: &str, max: usize) -> &str {
    let mut start = text.len().saturating_sub(max);
    while !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

/// Texte lisible d'un résultat rendu en blocs (Claude, MCP, outils de Codex).
/// Une image se signale, elle ne se recopie pas : son base64 ne se lit pas.
pub fn readable(content: &Value) -> String {
    match content {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks.iter().map(readable_block).collect::<Vec<_>>().join("\n"),
        other => other.to_string(),
    }
}

fn readable_block(block: &Value) -> String {
    let text_at = |path: &str| block.pointer(path).and_then(Value::as_str);
    if let Some(text) = block.as_str().or_else(|| text_at("/text")).or_else(|| text_at("/resource/text")) {
        return text.to_string();
    }
    let kind = text_at("/type").unwrap_or("").to_lowercase();
    let data_url = ["/imageUrl", "/image_url", "/url"]
        .iter()
        .find_map(|path| text_at(path))
        .and_then(|url| url.strip_prefix("data:"));
    let mime = ["/source/media_type", "/mimeType", "/resource/mimeType"]
        .iter()
        .find_map(|path| text_at(path))
        .or_else(|| data_url.and_then(|url| url.split([';', ',']).next()));
    if kind.contains("image") {
        return format!("[image jointe : {}]", mime.unwrap_or("image"));
    }
    let embedded = ["/data", "/source/data", "/resource/blob"].iter().any(|path| text_at(path).is_some());
    match mime {
        Some(mime) if embedded => format!("[fichier joint : {mime}]"),
        _ => block.to_string(),
    }
}

/// Entrée d'un outil au-delà de laquelle ses longs textes sont coupés.
const INPUT_MAX: usize = 16 * 1024;

/// L'entrée d'un outil sans ses longs textes. La forme reste : couper le
/// contenu d'un fichier ne doit emporter ni son chemin, ni la commande.
pub fn bounded_input(input: &Value) -> Value {
    let size = |value: &Value| value.to_string().len();
    if size(input) <= INPUT_MAX {
        return input.clone();
    }
    for longest in [8 * 1024, 2 * 1024, 256] {
        let shorter = shorten(input, longest);
        if size(&shorter) <= INPUT_MAX {
            return shorter;
        }
    }
    // Des milliers de petites valeurs : le début suffit à reconnaître l'appel.
    let text = input.to_string();
    json!({"truncated": true, "preview": &text[..boundary_before(&text, INPUT_MAX)]})
}

fn shorten(value: &Value, longest: usize) -> Value {
    match value {
        Value::String(text) if text.len() > longest => {
            json!(format!("{}\n{GAP}", &text[..boundary_before(text, longest)]))
        }
        Value::Array(items) => items.iter().map(|item| shorten(item, longest)).collect(),
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .map(|(key, field)| (key.clone(), shorten(field, longest)))
                .collect(),
        ),
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn numbered(range: std::ops::RangeInclusive<usize>) -> String {
        range.map(|n| format!("ligne {n}\n")).collect()
    }

    #[test]
    fn une_sortie_courte_passe_telle_quelle() {
        for text in ["", "a", "a\nb", "é\n\n", &"x".repeat(OUTPUT_MAX - 10)] {
            let output = ToolOutput::from(text);
            assert_eq!(output.text(), text);
            let mut event = json!({});
            output.put(&mut event);
            assert_eq!(event, json!({"output": text}), "aucune marque de coupe");
        }
    }

    #[test]
    fn une_longue_sortie_garde_des_lignes_entieres_aux_deux_bouts() {
        let text = numbered(1..=30_000);
        let output = ToolOutput::from(text.as_str());
        let kept = output.text();
        assert!(kept.len() <= OUTPUT_MAX);
        let lines: Vec<&str> = kept.lines().collect();
        let gap = lines.iter().position(|line| *line == GAP).expect("la coupe se voit");
        for (rank, line) in lines[..gap].iter().enumerate() {
            assert_eq!(*line, format!("ligne {}", rank + 1));
        }
        for (rank, line) in lines[gap + 1..].iter().rev().enumerate() {
            assert_eq!(*line, format!("ligne {}", 30_000 - rank));
        }
        let mut event = json!({});
        output.put(&mut event);
        assert_eq!(event["truncated"], true);
        assert_eq!(event["outputLength"], text.len());
        assert_eq!(event["outputLines"], 30_000);
    }

    /// Recevoir la même sortie en un ou en mille morceaux donne le même texte.
    #[test]
    fn le_decoupage_ne_change_rien() {
        let text = format!("{}{}fin sans saut", numbered(1..=9_000), "é😀".repeat(20_000));
        let whole = ToolOutput::from(text.as_str());
        for size in [1, 7, 1_000, 40_000, 70_000] {
            let mut output = ToolOutput::default();
            let mut rest = text.as_str();
            while !rest.is_empty() {
                let mut end = size.min(rest.len());
                while !rest.is_char_boundary(end) {
                    end += 1;
                }
                output.push(&rest[..end]);
                rest = &rest[end..];
            }
            assert_eq!(output.text(), whole.text(), "morceaux de {size}");
            assert_eq!(output.lines(), whole.lines(), "morceaux de {size}");
            assert_eq!(output.bytes, text.len());
        }
        assert!(whole.text().ends_with("fin sans saut"));
    }

    /// Une seule ligne énorme (un JSON, un base64) : rien à aligner, mais
    /// jamais un caractère coupé en deux.
    #[test]
    fn une_ligne_sans_fin_garde_ses_deux_bouts() {
        let text = format!("début{}fin", "é".repeat(200_000));
        let kept = ToolOutput::from(text.as_str()).text();
        assert!(kept.len() <= OUTPUT_MAX && kept.len() > OUTPUT_MAX / 2);
        assert!(kept.starts_with("débuté"));
        assert!(kept.ends_with("éfin"));
    }

    #[test]
    fn un_resultat_en_blocs_se_lit_sans_base64() {
        assert_eq!(readable(&json!(null)), "");
        assert_eq!(readable(&json!("tel quel")), "tel quel");
        let blocks = json!([
            {"type": "text", "text": "{\"cell\": 3}"},
            "à nu",
            {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "iVBOR"}},
            {"type": "image", "mimeType": "image/jpeg", "data": "iVBOR"},
            {"type": "inputImage", "imageUrl": "data:image/webp;base64,iVBOR"},
            {"type": "inputImage", "imageUrl": "https://exemple.org/a.png"},
            {"type": "resource", "resource": {"uri": "file:///p/a.md", "mimeType": "text/markdown", "text": "# Titre"}},
            {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": "JVBER"}},
            {"type": "tool_reference", "tool_name": "Lire"},
        ]);
        assert_eq!(
            readable(&blocks).lines().collect::<Vec<_>>(),
            [
                "{\"cell\": 3}",
                "à nu",
                "[image jointe : image/png]",
                "[image jointe : image/jpeg]",
                "[image jointe : image/webp]",
                "[image jointe : image]",
                "# Titre",
                "[fichier joint : application/pdf]",
                "{\"tool_name\":\"Lire\",\"type\":\"tool_reference\"}",
            ]
        );
    }

    #[test]
    fn une_grande_entree_garde_le_chemin_et_la_commande() {
        let small = json!({"command": "ls", "n": 3});
        assert_eq!(bounded_input(&small), small);

        let write = json!({"file_path": "/p/rapport.md", "content": "é".repeat(50_000)});
        let kept = bounded_input(&write);
        assert_eq!(kept["file_path"], "/p/rapport.md");
        let content = kept["content"].as_str().unwrap();
        assert!(content.starts_with("éé") && content.ends_with("\n[…]"));
        assert!(kept.to_string().len() <= INPUT_MAX);

        let edits: Vec<Value> = (0..20)
            .map(|n| json!({"old_string": "a".repeat(3_000), "new_string": format!("{n}")}))
            .collect();
        let kept = bounded_input(&json!({"file_path": "/p/a.py", "edits": edits}));
        assert_eq!(kept["file_path"], "/p/a.py");
        assert_eq!(kept["edits"][19]["new_string"], "19");
        assert!(kept.to_string().len() <= INPUT_MAX);

        let many: Vec<Value> = (0..10_000).map(|n| json!(n)).collect();
        let kept = bounded_input(&json!({"valeurs": many}));
        assert_eq!(kept["truncated"], true);
        assert!(kept["preview"].as_str().unwrap().starts_with("{\"valeurs\":[0,1,2"));
    }
}
