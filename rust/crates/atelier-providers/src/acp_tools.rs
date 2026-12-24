//! Les outils d'un tour ACP (OpenCode, Kimi, Antigravity).
//!
//! Un agent ACP annonce un outil (`tool_call`) puis n'envoie que ce qui change
//! (`tool_call_update`) : un champ absent veut dire « inchangé ». L'interface,
//! elle, remplace la rangée entière à chaque message. Chaque outil a donc sa
//! fiche : les messages la complètent, et c'est la fiche entière qui part.
//!
//! Contrat de l'interface (src/lib/ws.ts) : `tool_update.output` est une
//! chaîne, jamais absente.

use crate::acp_map::todos_event;
use crate::file_change::{created, replaced, written};
use crate::tool_detail::target;
use crate::tool_output::{bounded_input, ToolOutput, GAP};
use serde_json::{json, Map, Value};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashSet;
use std::hash::{Hash, Hasher};
use std::path::Path;

/// Natures d'outil que l'interface sait illustrer et dire en mots. Les autres
/// (`think`, `other`…) n'apprennent rien de plus que le titre.
const SPOKEN_KINDS: &[&str] = &["execute", "read", "edit", "search", "fetch"];

/// État d'un outil dont le modèle écrit encore l'appel : rien ne s'exécute, et
/// le modèle peut l'abandonner. Seul un agent qui le dit clairement l'emploie :
/// « pending » veut aussi dire « attend un accord ».
pub(crate) const DRAFT: &str = "draft";

/// Un appel que le modèle n'a jamais fini d'écrire : rien n'a eu lieu.
const DROPPED: &str = "dropped";

/// Les outils d'un tour, dans l'ordre où l'agent les a ouverts.
#[derive(Default)]
pub struct AcpTools(Vec<ToolCall>);

impl AcpTools {
    /// Complète la fiche de l'outil avec ce message (`tool_call` ou
    /// `tool_call_update`) et rend sa rangée, suivie de la modification de
    /// fichier si elle vient d'être faite.
    pub(crate) fn update(&mut self, update: &Value, source: &str) -> Vec<Value> {
        let id = first_text(update, &["/toolCallId"]).unwrap_or("");
        // Sans identifiant, rien ne relie ce message aux suivants.
        let mut alone = ToolCall::default();
        let call = if id.is_empty() { &mut alone } else { self.call(id) };
        call.apply(update);
        call.events(source)
    }

    fn call(&mut self, id: &str) -> &mut ToolCall {
        // Depuis la fin : c'est presque toujours le dernier ouvert qui parle.
        let place = self.0.iter().rposition(|call| call.id == id).unwrap_or_else(|| {
            self.0.push(ToolCall { id: id.to_string(), ..ToolCall::default() });
            self.0.len() - 1
        });
        &mut self.0[place]
    }

    /// Termine les outils en cours nommés `name`. `note` tient lieu de la
    /// sortie qu'ils n'ont pas donnée.
    pub(crate) fn finish_named(&mut self, name: &str, note: &str, source: &str) -> Vec<Value> {
        self.finish(note, source, |call| call.name() == name)
    }

    fn finish(&mut self, note: &str, source: &str, over: impl Fn(&ToolCall) -> bool) -> Vec<Value> {
        let mut events = Vec::new();
        for call in self.0.iter_mut().filter(|call| call.is_running() && over(call)) {
            call.status = Some("completed");
            if call.output().is_empty() {
                call.content = ToolOutput::from(note);
            }
            events.extend(call.events(source));
        }
        events
    }

    /// Les outils ouverts à cet instant.
    pub(crate) fn open(&self) -> Vec<&str> {
        self.0.iter().filter(|call| call.is_running()).map(|call| call.id.as_str()).collect()
    }

    /// Le modèle recommence sa réponse : les appels qu'il écrivait n'auront pas
    /// lieu.
    pub(crate) fn drop_drafts(&mut self) {
        for call in self.0.iter_mut().filter(|call| call.status == Some(DRAFT)) {
            call.status = Some(DROPPED);
        }
    }
}

/// Un outil, tel que l'ont dit tous ses messages jusqu'ici.
#[derive(Default)]
struct ToolCall {
    id: String,
    /// Nom que l'agent donne à part du titre (`run_command`, `read_file`).
    native: Option<String>,
    /// Le titre de l'annonce nomme l'outil, les suivants disent ce qu'il fait.
    first_title: Option<String>,
    title: Option<String>,
    kind: Option<String>,
    input: Option<Value>,
    status: Option<&'static str>,
    content: ToolOutput,
    /// Sortie brute, lue quand l'agent ne donne pas de contenu.
    raw: ToolOutput,
    exit_code: Option<i64>,
    changes: Vec<FileChange>,
    /// Fichier que l'outil écrit en entier, pour l'agent qui n'en donne pas le
    /// diff.
    written: Option<FileChange>,
    /// Fichiers dont la modification est déjà partie.
    told: HashSet<String>,
    /// Empreinte de la dernière rangée partie.
    last_row: Option<u64>,
}

impl ToolCall {
    fn apply(&mut self, update: &Value) {
        let text = |paths: &[&str]| first_text(update, paths).map(str::to_string);
        self.native = native_name(update).map(str::to_string).or(self.native.take());
        self.kind = text(&["/kind"]).or(self.kind.take());
        if let Some(title) = text(&["/title"]) {
            self.first_title.get_or_insert_with(|| title.clone());
            self.title = Some(title);
        }
        if let Some(input) = tool_input(update) {
            self.input = Some(bounded_input(input));
            if self.kind.as_deref() == Some("edit") && self.written.is_none() {
                self.written = written_file(input);
            }
        }

        // Un contenu vide veut dire « rien de neuf », comme un contenu absent :
        // ce qui a été montré ne s'efface pas.
        let content = update.get("content").and_then(Value::as_array).filter(|items| !items.is_empty());
        if let Some(items) = content {
            self.content = ToolOutput::from(content_text(items).as_str());
            let changes = file_changes(items);
            if !changes.is_empty() {
                self.changes = changes;
            }
        }
        let raw = update.get("rawOutput").filter(|raw| !raw.is_null());
        if let Some(raw) = raw {
            self.raw = ToolOutput::from(raw_text(raw).as_str());
            self.exit_code = exit_code(raw).or(self.exit_code);
            if let Some(file) = &mut self.written {
                file.confirm(&raw["metadata"]);
            }
        }

        let printed = content.is_some() || raw.is_some();
        let announced = update["sessionUpdate"] == "tool_call";
        match (first_text(update, &["/status"]).map(status_of), self.status) {
            (Some("cancelled"), Some(DRAFT | DROPPED)) => self.status = Some(DROPPED),
            (Some(status), _) => self.status = Some(status),
            // Un agent qui ne dit jamais l'état d'un outil donne sa sortie à la fin.
            (None, None) if printed && !announced => self.status = Some("completed"),
            _ => {}
        }
    }

    fn is_running(&self) -> bool {
        matches!(self.status, None | Some("running" | DRAFT))
    }

    fn output(&self) -> &ToolOutput {
        if self.content.is_empty() { &self.raw } else { &self.content }
    }

    /// Le nom choisit l'icône et le verbe de la rangée : il ne change pas quand
    /// le titre se précise.
    fn name(&self) -> &str {
        let title = self.first_title.as_deref();
        let kind = self.kind.as_deref();
        self.native
            .as_deref()
            .or_else(|| title.and_then(leading_name))
            .or_else(|| kind.filter(|kind| SPOKEN_KINDS.contains(kind)))
            .or(title)
            .or(kind)
            .unwrap_or("tool")
    }

    /// Ce que vise l'outil : ses arguments le disent dès l'annonce, le titre
    /// change en route. À défaut, ce que le dernier titre dit de plus que le nom.
    fn detail(&self) -> Option<String> {
        self.input.as_ref().and_then(target).or_else(|| {
            let (name, title) = (self.name(), self.title.as_deref()?);
            let more = title.strip_prefix(name).and_then(|rest| rest.strip_prefix(": ")).unwrap_or(title);
            Some(more).filter(|more| !more.is_empty() && *more != name).map(str::to_string)
        })
    }

    fn events(&mut self, source: &str) -> Vec<Value> {
        match self.status {
            Some(DRAFT) => return vec![json!({"kind": "drafting", "tool": self.name()})],
            Some(DROPPED) => return Vec::new(),
            _ => {}
        }
        // La liste de tâches a sa place dans le chat : elle n'est pas une rangée.
        if self.name().eq_ignore_ascii_case("todowrite") {
            let done = self.status == Some("completed");
            return self.input.as_ref().filter(|_| done).map(todos_event).into_iter().collect();
        }
        let row = self.row(source);
        let mut events = Vec::new();
        // OpenCode redit le même état plusieurs fois de suite.
        if self.last_row.replace(fingerprint(&row)) != self.last_row {
            events.push(row);
        }
        events.extend(self.edit());
        events
    }

    fn row(&self, source: &str) -> Value {
        let mut row = json!({
            "kind": "tool_update",
            "id": self.id,
            "name": self.name(),
            "status": self.status.unwrap_or("running"),
            "input": self.input,
            "source": source,
        });
        if let Some(detail) = self.detail() {
            row["detail"] = json!(detail);
        }
        if let Some(code) = self.exit_code.filter(|_| !self.is_running()) {
            row["exitCode"] = json!(code);
        }
        self.output().put(&mut row);
        row
    }

    /// La modification de fichiers, une fois faite : une annonce, un refus ou
    /// un échec ne modifient rien. Un fichier ne se dit qu'une fois par outil.
    fn edit(&mut self) -> Option<Value> {
        if self.status != Some("completed") {
            return None;
        }
        let mut files = Vec::new();
        let mut snippets = Map::new();
        let mut changes = std::mem::take(&mut self.changes);
        if changes.is_empty() && self.told.is_empty() {
            changes.extend(self.written.take());
        }
        for change in changes {
            if !self.told.insert(change.path.clone()) {
                continue;
            }
            if let Some(snippet) = change.snippet {
                snippets.insert(change.path.clone(), snippet);
            }
            files.push(change.path);
        }
        if files.is_empty() {
            return None;
        }
        let mut edit = json!({"kind": "edit", "files": files});
        if !snippets.is_empty() {
            edit["snippets"] = Value::Object(snippets);
        }
        Some(edit)
    }
}

fn fingerprint(row: &Value) -> u64 {
    let mut hasher = DefaultHasher::new();
    row.to_string().hash(&mut hasher);
    hasher.finish()
}

/// Un fichier qu'un outil change, avec son avant et son après s'ils sont connus.
struct FileChange {
    path: String,
    snippet: Option<Value>,
}

impl FileChange {
    /// Ce que l'agent dit du fichier après l'avoir écrit : son vrai chemin, et
    /// s'il existait. L'avant et l'après pareils veulent dire que l'écriture a
    /// devancé la lecture.
    fn confirm(&mut self, told: &Value) {
        if let Some(path) = first_text(told, &["/filepath", "/filePath"]) {
            self.path = path.to_string();
        }
        let after = self.snippet.as_ref().and_then(|snippet| snippet["newText"].as_str());
        if told["exists"] == false {
            self.snippet = Some(after.map_or(json!({"change": "add"}), created));
        } else if after.is_some() && self.snippet.as_ref().is_some_and(|told| told["oldText"] == told["newText"]) {
            self.snippet = None;
        }
    }
}

/// Le fichier qu'un outil va écrire en entier. Un chemin relatif ne se lit pas
/// depuis le dossier du serveur.
fn written_file(input: &Value) -> Option<FileChange> {
    let path = first_text(input, &["/filePath", "/file_path", "/path"])?;
    let text = input["content"].as_str()?;
    let snippet = Path::new(path).is_absolute().then(|| written(path, text)).flatten();
    Some(FileChange { path: path.to_string(), snippet })
}

/// Les fichiers changés que dit un message. Plusieurs morceaux d'un fichier se
/// lisent à la suite, comme les sections d'un diff.
fn file_changes(items: &[Value]) -> Vec<FileChange> {
    let mut paths: Vec<&str> = Vec::new();
    let diffs: Vec<&Value> = items.iter().filter(|item| item["type"] == "diff").collect();
    for path in diffs.iter().filter_map(|item| first_text(item, &["/path"])) {
        if !paths.contains(&path) {
            paths.push(path);
        }
    }
    let change = |path: &str| {
        let pieces: Vec<&&Value> = diffs.iter().filter(|item| item["path"] == path).collect();
        let side = |key: &str| {
            let parts: Vec<&str> = pieces.iter().map(|item| item[key].as_str().unwrap_or("")).collect();
            if parts.iter().all(|part| part.is_empty()) {
                String::new()
            } else {
                parts.join(&format!("\n{GAP}\n"))
            }
        };
        let (old, new) = (side("oldText"), side("newText"));
        // `snippet` : l'agent a donné le diff tout prêt.
        let ready = pieces.iter().find_map(|item| item.get("snippet")).cloned();
        let snippet = ready.or_else(|| replaced(&old, &new).filter(|_| old != new));
        FileChange { path: path.to_string(), snippet }
    };
    paths.into_iter().map(change).collect()
}

/// Nom natif d'un outil, quand l'agent le donne à part du titre : champ `name`
/// du protocole, ou celui du `toolCall` d'une permission.
pub(crate) fn native_name(update: &Value) -> Option<&str> {
    first_text(update, &["/name", "/toolCall/name"])
}

/// Arguments d'un outil : `rawInput`, sinon `args` (Antigravity).
pub(crate) fn tool_input(update: &Value) -> Option<&Value> {
    ["rawInput", "args"].iter().find_map(|key| update.get(key).filter(|input| !input.is_null()))
}

/// Le nom d'outil par lequel un titre commence : « bash », « Shell: ls -la ».
/// Une phrase, un chemin ou une adresse n'en sont pas un.
fn leading_name(title: &str) -> Option<&str> {
    let word = title.split_once(": ").map_or(title, |(word, _)| word);
    let named = word.starts_with(|c: char| c.is_ascii_alphabetic())
        && word.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    named.then_some(word)
}

/// L'état d'un outil dans les mots de l'interface.
fn status_of(said: &str) -> &'static str {
    const WORDS: &[(&str, &[&str])] = &[
        (DRAFT, &[DRAFT]),
        ("declined", &["denied", "declin", "reject"]),
        ("cancelled", &["cancel", "interrupt", "stopped", "abort"]),
        // avant « completed » : « incomplete » le contient
        ("failed", &["fail", "error", "timeout", "timed", "incomplet"]),
        ("completed", &["complet", "done", "success", "succeed", "finish"]),
    ];
    let said = said.to_ascii_lowercase();
    WORDS
        .iter()
        .find(|(_, words)| words.iter().any(|word| said.contains(word)))
        .map_or("running", |(status, _)| status)
}

/// Ce qu'une personne peut lire du contenu d'un outil. Un diff n'en est pas :
/// il part avec la modification du fichier.
fn content_text(items: &[Value]) -> String {
    let readable = |item: &Value| {
        let paths = ["/content/text", "/text", "/content/resource/text", "/content/resource/uri", "/content/uri"];
        first_text(item, &paths).map(str::to_string)
    };
    items.iter().filter_map(readable).collect::<Vec<_>>().join("\n\n")
}

/// Ce qu'une personne peut lire d'une sortie brute : jamais son JSON, qui peut
/// porter des octets par milliers.
fn raw_text(raw: &Value) -> String {
    if let Some(text) = raw.as_str().or_else(|| first_text(raw, &["/output"])) {
        return text.to_string();
    }
    let [stdout, stderr] = ["stdout", "stderr"].map(|key| raw[key].as_str().unwrap_or(""));
    if !stdout.is_empty() || !stderr.is_empty() {
        let own_line = stdout.is_empty() || stderr.is_empty() || stdout.ends_with('\n');
        return format!("{stdout}{}{stderr}", if own_line { "" } else { "\n" });
    }
    if let Some(items) = raw.as_array().or_else(|| raw["content"].as_array()) {
        return content_text(items);
    }
    first_text(raw, &["/error", "/error/message", "/message", "/text", "/result"])
        .unwrap_or("")
        .to_string()
}

fn exit_code(raw: &Value) -> Option<i64> {
    ["/exit_code", "/exitCode", "/metadata/exit", "/metadata/exitCode", "/metadata/exit_code"]
        .iter()
        .find_map(|path| raw.pointer(path)?.as_i64())
}

/// Premier texte non vide parmi ces chemins (JSON Pointer).
fn first_text<'a>(value: &'a Value, paths: &[&str]) -> Option<&'a str> {
    paths.iter().find_map(|path| value.pointer(path)?.as_str().filter(|text| !text.is_empty()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acp_map::{map_session_update, TurnCtx};
    use crate::acp_session::{replay_to_history, UpdateMapper};
    use crate::antigravity_map::map_agy_session_update;
    use crate::kimi_map::map_kimi_session_update;
    use crate::turn_idle::TurnActivity;

    /// Les agents ACP partagent les mêmes règles.
    const AGENTS: [(&str, UpdateMapper); 3] = [
        ("opencode", map_session_update),
        ("kimi", map_kimi_session_update),
        ("antigravity", map_agy_session_update),
    ];

    fn text(s: &str) -> Value {
        json!([{"type":"content","content":{"type":"text","text":s}}])
    }

    fn diff(new: &str) -> Value {
        json!([{"type":"diff","path":"/p/a.txt","oldText":"vieux","newText":new}])
    }

    /// Rejoue les messages d'un même outil et rend ce que chacun a produit.
    fn play(map: UpdateMapper, ctx: &mut TurnCtx, updates: &[Value]) -> Vec<Vec<Value>> {
        updates
            .iter()
            .enumerate()
            .map(|(rang, u)| {
                let mut u = u.clone();
                u["toolCallId"] = json!("t1");
                u["sessionUpdate"] = json!(if rang == 0 { "tool_call" } else { "tool_call_update" });
                map(&u, ctx)
            })
            .collect()
    }

    fn row(events: &[Value]) -> &Value {
        events.iter().find(|e| e["kind"] == "tool_update").expect("une rangée d'outil")
    }

    fn last_row(steps: &[Vec<Value>]) -> &Value {
        steps.iter().flatten().rev().find(|e| e["kind"] == "tool_update").expect("une rangée d'outil")
    }

    fn edits(steps: &[Vec<Value>]) -> Vec<Value> {
        steps.iter().flatten().filter(|e| e["kind"] == "edit").cloned().collect()
    }

    #[test]
    fn un_message_sans_contenu_garde_la_sortie() {
        for (agent, map) in AGENTS {
            let mut ctx = TurnCtx::default();
            let steps = play(map, &mut ctx, &[
                json!({"title":"bash","kind":"execute","status":"in_progress","rawInput":{"command":"python fit.py"}}),
                json!({"status":"in_progress","content":text("époque 1\n")}),
                json!({"status":"in_progress","content":null}),
                json!({"status":"in_progress","content":[]}),
                json!({"status":"completed"}),
            ]);
            // rien de neuf à dire : la même rangée ne repart pas
            assert_eq!((steps[2].len(), steps[3].len()), (0, 0), "{agent}");
            assert_eq!(row(&steps[4])["output"], "époque 1\n", "{agent} : la sortie s'efface");
            assert_eq!(row(&steps[4])["status"], "completed", "{agent}");
            assert_eq!(row(&steps[4])["input"]["command"], "python fit.py", "{agent}");
        }
    }

    /// Le titre change en route (la commande, puis sa description, puis un
    /// chemin) ; les arguments, eux, disent toujours la même chose.
    #[test]
    fn le_detail_dit_ce_que_vise_l_outil() {
        for (agent, map) in AGENTS {
            for (kind, input, detail) in [
                ("search", json!({"pattern":"albédo","path":"/p/src"}), "albédo"),
                ("read", json!({"filePath":"/p/src/main.rs"}), "/p/src/main.rs"),
                ("execute", json!({"command":"python fit.py","description":"Ajuster le modèle"}), "Ajuster le modèle"),
                ("execute", json!({"command":"cd /p\npython fit.py"}), "cd /p"),
                ("fetch", json!({"url":"https://exemple.org/a","format":"text"}), "https://exemple.org/a"),
            ] {
                let mut ctx = TurnCtx::default();
                let steps = play(map, &mut ctx, &[
                    json!({"title":"outil","kind":kind,"status":"pending"}),
                    json!({"title":"/p/src","status":"in_progress","rawInput":input}),
                    json!({"title":"3 résultats","status":"completed","content":text("a")}),
                ]);
                for step in &steps[1..] {
                    assert_eq!(row(step)["detail"], detail, "{agent} : {input}");
                }
            }
        }
    }

    #[test]
    fn un_diff_n_est_pas_la_sortie_de_l_outil() {
        for (agent, map) in AGENTS {
            let mut ctx = TurnCtx::default();
            let mut content = diff("neuf");
            content.as_array_mut().unwrap().extend(text("Fichier modifié.").as_array().unwrap().clone());
            let steps = play(map, &mut ctx, &[json!({"title":"edit","kind":"edit","status":"completed","content":content})]);
            assert_eq!(row(&steps[0])["output"], "Fichier modifié.", "{agent}");
            assert_eq!(edits(&steps).len(), 1, "{agent}");
        }
    }

    /// Un agent qui n'en donne pas le diff : le fichier écrit se compare à
    /// celui du disque, lu avant que l'outil n'écrive.
    #[test]
    fn un_fichier_ecrit_sans_diff_reste_une_modification() {
        for (agent, map) in AGENTS {
            let folder = tempfile::tempdir().unwrap();
            let path = folder.path().join("note.md").to_str().unwrap().to_string();
            std::fs::write(&path, "vieux\n").unwrap();
            let mut ctx = TurnCtx::default();
            let input = json!({"path":path,"content":"neuf\n"});
            let mut steps = play(map, &mut ctx, &[
                json!({"title":"write","kind":"edit","status":"in_progress","rawInput":input}),
            ]);
            std::fs::write(&path, "neuf\n").unwrap();
            steps.push(map(
                &json!({"sessionUpdate":"tool_call_update","toolCallId":"t1","status":"completed","rawInput":input}),
                &mut ctx,
            ));
            assert_eq!(edits(&steps), vec![json!({"kind":"edit","files":[path],
                "snippets":{path.clone():{"oldText":"vieux\n","newText":"neuf\n"}}})], "{agent}");
        }
    }

    #[test]
    fn une_sortie_partielle_ne_finit_pas_l_outil() {
        for (agent, map) in AGENTS {
            let mut ctx = TurnCtx::default();
            let steps = play(map, &mut ctx, &[
                json!({"title":"bash","kind":"execute","status":"in_progress"}),
                json!({"content":text("époque 1\n")}),
                json!({"content":text("époque 1\népoque 2\n"),"status":"completed"}),
                json!({"title":"Ajustement"}),
            ]);
            assert_eq!(row(&steps[1])["status"], "running", "{agent} : dit fini trop tôt");
            assert_eq!(row(&steps[2])["status"], "completed", "{agent}");
            assert_eq!(row(&steps[3])["status"], "completed", "{agent} : un outil fini ne repart pas");
        }
    }

    #[test]
    fn le_nom_reste_celui_de_l_annonce() {
        for (agent, map) in AGENTS {
            let mut ctx = TurnCtx::default();
            let steps = play(map, &mut ctx, &[
                json!({"title":"bash","kind":"execute"}),
                json!({"title":"bash","status":"in_progress"}),
                json!({"title":"Liste les données","status":"completed"}),
            ]);
            assert!(row(&steps[0]).get("detail").is_none(), "{agent} : « execute » n'est pas un détail");
            assert_eq!(row(&steps[2])["name"], "bash", "{agent} : la rangée change d'icône et de verbe");
            assert_eq!(row(&steps[2])["detail"], "Liste les données", "{agent}");
        }
    }

    /// La spécification fait du titre une phrase pour la personne. L'icône et
    /// le verbe de la rangée viennent alors de la nature de l'outil.
    #[test]
    fn un_titre_en_phrase_devient_le_detail() {
        for (agent, map) in AGENTS {
            for (title, kind, name, detail) in [
                ("python fit.py", "execute", "execute", "python fit.py"),
                ("Lire src/main.rs", "read", "read", "Lire src/main.rs"),
                ("Shell: ls -la", "execute", "Shell", "ls -la"),
                ("note.md", "edit", "edit", "note.md"),
            ] {
                let mut ctx = TurnCtx::default();
                let steps = play(map, &mut ctx, &[json!({"title":title,"kind":kind})]);
                assert_eq!(row(&steps[0])["name"], name, "{agent} : {title}");
                assert_eq!(row(&steps[0])["detail"], detail, "{agent} : {title}");
            }
            // sans nature connue, la phrase reste le nom
            let mut ctx = TurnCtx::default();
            let steps = play(map, &mut ctx, &[json!({"title":"Réfléchir au plan","kind":"other"})]);
            assert_eq!(row(&steps[0])["name"], "Réfléchir au plan", "{agent}");
            assert!(row(&steps[0]).get("detail").is_none(), "{agent}");
        }
    }

    #[test]
    fn une_modification_refusee_ou_ratee_ne_modifie_rien() {
        for (agent, map) in AGENTS {
            let mut ctx = TurnCtx::default();
            let steps = play(map, &mut ctx, &[
                json!({"title":"edit","kind":"edit","status":"pending","content":diff("neuf")}),
                json!({"status":"pending","content":diff("neuf")}),
                json!({"status":"failed"}),
            ]);
            assert_eq!(edits(&steps), Vec::<Value>::new(), "{agent} : rien n'a été écrit");
            assert_eq!(row(&steps[2])["status"], "failed", "{agent}");
        }
    }

    #[test]
    fn une_modification_se_dit_une_fois_faite_avec_son_dernier_texte() {
        for (agent, map) in AGENTS {
            let mut ctx = TurnCtx::default();
            let steps = play(map, &mut ctx, &[
                json!({"title":"edit","kind":"edit","status":"pending","content":diff("br")}),
                json!({"status":"in_progress","content":diff("brouillon complet")}),
                json!({"status":"completed"}),
                json!({"status":"completed","content":diff("brouillon complet")}),
            ]);
            assert!(edits(&steps[..2]).is_empty(), "{agent} : annoncée avant d'être faite");
            assert_eq!(edits(&steps), vec![json!({"kind":"edit","files":["/p/a.txt"],
                "snippets":{"/p/a.txt":{"oldText":"vieux","newText":"brouillon complet"}}})], "{agent}");
        }
    }

    #[test]
    fn la_sortie_brute_et_le_code_de_sortie() {
        for (agent, map) in AGENTS {
            for (raw, output, code) in [
                (json!({"output":"boom\n","metadata":{"exit":2}}), "boom\n", json!(2)),
                (json!({"output":"a\n","exit_code":0}), "a\n", json!(0)),
                (json!({"stdout":"a\n","stderr":"b\n","exitCode":1}), "a\nb\n", json!(1)),
                (json!({"error":"introuvable"}), "introuvable", Value::Null),
                (json!("texte seul"), "texte seul", Value::Null),
                (json!({"autre":{"a":1}}), "", Value::Null),
            ] {
                let mut ctx = TurnCtx::default();
                let steps = play(map, &mut ctx, &[
                    json!({"title":"bash","kind":"execute","status":"in_progress"}),
                    json!({"status":"completed","rawOutput":raw}),
                ]);
                assert_eq!(row(&steps[1])["output"], output, "{agent} : {raw}");
                assert_eq!(row(&steps[1])["exitCode"], code, "{agent} : {raw}");
            }
            // une commande qui tourne encore n'a pas de code de sortie
            let raw = json!({"output":"a\n","metadata":{"exit":0}});
            let update = json!({"title":"bash","kind":"execute","status":"in_progress","rawOutput":raw});
            let steps = play(map, &mut TurnCtx::default(), &[update]);
            assert_eq!(row(&steps[0]).get("exitCode"), None, "{agent}");
        }
    }

    #[test]
    fn un_outil_annule_ou_refuse_ne_tourne_plus() {
        for (agent, map) in AGENTS {
            for (said, status) in [
                ("cancelled", "cancelled"), ("interrupted", "cancelled"), ("denied", "declined"),
                ("timed_out", "failed"), ("aborted", "cancelled"), ("incomplete", "failed"),
                ("rejected", "declined"), ("succeeded", "completed"), ("queued", "running"),
            ] {
                let mut ctx = TurnCtx::default();
                let steps = play(map, &mut ctx, &[json!({"title":"bash"}), json!({"status":said})]);
                assert_eq!(last_row(&steps)["status"], status, "{agent} : {said}");
            }
        }
    }

    #[test]
    fn une_longue_sortie_garde_son_debut_et_sa_fin() {
        let lines: String = (1..=40_000).map(|n| format!("ligne {n} de la sortie\n")).collect();
        for (agent, map) in AGENTS {
            let mut ctx = TurnCtx::default();
            let steps = play(map, &mut ctx, &[
                json!({"title":"bash","kind":"execute","status":"in_progress"}),
                json!({"status":"completed","content":text(&lines)}),
            ]);
            let done = row(&steps[1]);
            let output = done["output"].as_str().unwrap();
            assert!(output.len() <= 64 * 1024, "{agent} : {} octets", output.len());
            assert!(output.starts_with("ligne 1 de"), "{agent}");
            assert!(output.ends_with("ligne 40000 de la sortie\n"), "{agent}");
            assert_eq!(done["truncated"], true, "{agent}");
            assert_eq!(done["outputLength"], lines.len(), "{agent}");
            assert_eq!(done["outputLines"], 40_000, "{agent}");
        }
    }

    /// Une conversation importée garde une rangée par outil : son dernier état.
    #[test]
    fn l_historique_importe_ne_garde_que_le_dernier_etat() {
        for (agent, map) in AGENTS {
            let call = |update: &str, mut u: Value| {
                u["sessionUpdate"] = json!(update);
                u["toolCallId"] = json!("t1");
                u
            };
            let history = replay_to_history(&[
                call("tool_call", json!({"title":"bash","kind":"execute","status":"pending"})),
                call("tool_call_update", json!({"status":"in_progress","content":text("a\n")})),
                call("tool_call_update", json!({"status":"completed"})),
            ], map);
            assert_eq!(history.len(), 1, "{agent} : {history:#?}");
            assert_eq!(history[0]["output"], "a\n", "{agent}");
            assert_eq!(history[0]["status"], "completed", "{agent}");
        }
    }

    #[test]
    fn plusieurs_morceaux_d_un_fichier_tiennent_en_une_modification() {
        for (agent, map) in AGENTS {
            let mut ctx = TurnCtx::default();
            let piece = |old: &str, new: &str| json!({"type":"diff","path":"/p/a.py","oldText":old,"newText":new});
            let steps = play(map, &mut ctx, &[
                json!({"title":"edit","kind":"edit","status":"in_progress"}),
                json!({"status":"completed","content":[piece("a = 1", "a = 2"), piece("b = 1", "")]}),
            ]);
            assert_eq!(edits(&steps), vec![json!({"kind":"edit","files":["/p/a.py"],
                "snippets":{"/p/a.py":{"oldText":"a = 1\n[…]\nb = 1","newText":"a = 2\n[…]\n"}}})], "{agent}");
        }
    }

    /// Le protocole a un champ pour le nom : le titre n'a plus qu'à décrire.
    #[test]
    fn le_nom_donne_a_part_passe_devant_le_titre() {
        for (agent, map) in AGENTS {
            let mut ctx = TurnCtx::default();
            let steps = play(map, &mut ctx, &[
                json!({"name":"read_file","title":"Lire la configuration","kind":"read"}),
                json!({"status":"completed"}),
            ]);
            for step in &steps {
                assert_eq!(row(step)["name"], "read_file", "{agent}");
                assert_eq!(row(step)["detail"], "Lire la configuration", "{agent}");
            }
        }
    }

    #[test]
    fn deux_outils_sans_identifiant_ne_se_melangent_pas() {
        for (agent, map) in AGENTS {
            let mut ctx = TurnCtx::default();
            map(&json!({"sessionUpdate":"tool_call","title":"bash","rawInput":{"command":"ls"}}), &mut ctx);
            let events = map(&json!({"sessionUpdate":"tool_call","title":"read"}), &mut ctx);
            assert_eq!(row(&events)["name"], "read", "{agent}");
            assert_eq!(row(&events)["input"], Value::Null, "{agent}");
        }
    }

    /// Une commande qui écrit puis se tait des heures n'est pas un agent figé.
    #[test]
    fn un_outil_en_cours_n_est_pas_un_silence() {
        for (agent, map) in AGENTS {
            let (mut ctx, activity) = (TurnCtx::default(), TurnActivity::new());
            for (update, open) in [
                (json!({"title":"bash","status":"pending"}), true),
                (json!({"status":"in_progress"}), true),
                (json!({"content":text("époque 1\n")}), true),
                (json!({"status":"completed"}), false),
            ] {
                play(map, &mut ctx, std::slice::from_ref(&update));
                activity.follow_tools(ctx.tools.open());
                assert_eq!(activity.silence_expected(), open, "{agent} : {update}");
            }
        }
    }
}
