//! Le serveur local qu'OpenCode ouvre à côté d'ACP (vérifié avec la CLI
//! 1.19.6). Il dit ce qu'ACP tait : le modèle a refusé ou coupé sa réponse, et
//! OpenCode le rappelle, sans limite d'essais.
//!
//! OpenCode l'ouvre toujours, pour cet ordinateur seulement. Atelier en choisit
//! le port, faute de quoi OpenCode en prend un au hasard sans le dire.

use crate::acp_map::{TurnCtx, RESTART};
use crate::failure_text::plain;
use crate::opencode_session::Message;
use crate::retry_note::{retry_note, status_cause, CUT};
use crate::sse::data_lines;
use crate::tool_detail::first_line;
use futures_util::StreamExt;
use reqwest::{Client, Method, RequestBuilder, Response};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio::time::{sleep_until, Instant};

/// Ce qu'on laisse au serveur pour relire ou copier une longue session.
const ANSWER: Duration = Duration::from_secs(20);

/// Ce qu'une réponse attend l'ouverture de l'écoute.
const OPENING: Duration = Duration::from_millis(500);

/// Le temps que la fin d'un essai abandonné arrive encore par ACP.
const TAIL: Duration = Duration::from_millis(500);

/// Les seules nouvelles lues. Le flux recopie aussi la réponse et les sorties
/// d'outil, parfois énormes.
const NEWS: [&str; 5] = [
    r#""type":"session.status""#,
    r#""type":"session.compacted""#,
    r#""type":"session.created""#,
    r#""type":"session.updated""#,
    r#""type":"message.updated""#,
];

/// Un port libre à cet instant.
pub(crate) fn free_port() -> Option<u16> {
    let probe = std::net::TcpListener::bind(("127.0.0.1", 0)).ok()?;
    Some(probe.local_addr().ok()?.port())
}

pub(crate) struct LocalServer {
    http: Client,
    address: String,
}

impl LocalServer {
    pub fn at(port: &str) -> Option<Self> {
        // Un proxy ne mène pas à cet ordinateur.
        let http = Client::builder().no_proxy().connect_timeout(Duration::from_secs(2)).build().ok()?;
        Some(Self { http, address: format!("http://127.0.0.1:{port}") })
    }

    /// Une personne peut avoir mis un mot de passe à son serveur OpenCode :
    /// l'agent et Atelier le lisent dans le même environnement.
    fn request(&self, method: Method, path: &str) -> RequestBuilder {
        let request = self.http.request(method, format!("{}{path}", self.address));
        let set = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
        match set("OPENCODE_SERVER_PASSWORD") {
            Some(password) => {
                let user = set("OPENCODE_SERVER_USERNAME").unwrap_or_else(|| "opencode".into());
                request.basic_auth(user, Some(password))
            }
            None => request,
        }
    }

    /// Les messages d'une session, du plus ancien au plus récent.
    pub async fn messages(&self, sid: &str) -> reqwest::Result<Vec<Message>> {
        ask(self.request(Method::GET, &format!("/session/{sid}/message"))).await
    }

    /// Copie une session, jusqu'à un de ses messages exclu ou entière, et rend
    /// l'identifiant de la copie. L'originale reste intacte.
    pub async fn copy(&self, sid: &str, before: Option<&str>) -> reqwest::Result<String> {
        #[derive(Deserialize)]
        struct Session {
            id: String,
            directory: String,
        }
        // Une copie appartient au dossier qu'on nomme, pas à celui de l'originale.
        let Session { directory, .. } = ask(self.request(Method::GET, &format!("/session/{sid}"))).await?;
        let request = self.request(Method::POST, &format!("/session/{sid}/fork")).query(&[("directory", directory)]);
        let body = before.map_or(json!({}), |message| json!({"messageID": message}));
        ask::<Session>(request.json(&body)).await.map(|copy| copy.id)
    }

    /// Les commandes d'un dossier : celles du projet, de la personne et
    /// d'OpenCode, compétences comprises.
    pub async fn commands(&self, directory: &str) -> reqwest::Result<Vec<Command>> {
        ask(self.request(Method::GET, "/command").query(&[("directory", directory)])).await
    }

    /// Ajoute à une session un texte que le modèle lira avec le message suivant,
    /// sans y répondre.
    pub async fn add(&self, sid: &str, directory: &str, text: &str) -> reqwest::Result<()> {
        let request = self.request(Method::POST, &format!("/session/{sid}/message")).query(&[("directory", directory)]);
        let message = json!({"noReply": true, "parts": [{"type": "text", "text": text}]});
        ask::<Value>(request.json(&message)).await.map(drop)
    }

    /// Écoute ce qui arrive à la session `sid` et à ses sous-agents, jusqu'à ce
    /// que l'écoute soit lâchée. Un serveur absent ne retient pas la réponse.
    pub async fn listen(&self, directory: &str, sid: &str, heard: impl Fn(Heard) + Send + 'static) -> Listening {
        let (ready, opened) = oneshot::channel();
        let request = self.request(Method::GET, "/event").query(&[("directory", directory)]);
        let family = Family::of(sid);
        let task = tokio::spawn(async move {
            if let Some(reply) = request.send().await.ok().filter(|reply| reply.status().is_success()) {
                let _ = ready.send(());
                follow(reply, family, heard).await;
            }
        });
        let _ = tokio::time::timeout(OPENING, opened).await;
        Listening(task)
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct Command {
    pub name: String,
    pub description: Option<String>,
}

async fn ask<T: DeserializeOwned>(request: RequestBuilder) -> reqwest::Result<T> {
    request.timeout(ANSWER).send().await?.error_for_status()?.json().await
}

/// Une écoute en cours, qui cesse quand on la lâche.
pub(crate) struct Listening(JoinHandle<()>);

impl Drop for Listening {
    fn drop(&mut self) {
        self.0.abort();
    }
}

async fn follow(reply: Response, mut family: Family, heard: impl Fn(Heard)) {
    let mut stream = reply.bytes_stream();
    let mut rest = Vec::new();
    // L'essai raté de la session, et quand le dire : la fin de ce qu'il
    // écrivait, encore en route par ACP, effacerait la note.
    let mut failed: Option<(Instant, Heard)> = None;
    loop {
        let due = failed.as_ref().map(|(due, _)| *due);
        let piece = tokio::select! {
            biased;
            () = sleep_until(due.unwrap_or_else(Instant::now)), if due.is_some() => {
                heard(family.restart());
                failed.take().into_iter().for_each(|(_, retry)| heard(retry));
                continue;
            }
            piece = stream.next() => piece,
        };
        let Some(Ok(piece)) = piece else { break };
        for data in data_lines(&mut rest, &piece).iter().filter(|data| NEWS.iter().any(|kind| data.contains(kind))) {
            let news = serde_json::from_str(data).ok().and_then(|event| family.hear(&event, now_ms()));
            if !family.own_waits() && failed.take().is_some() {
                heard(family.restart());
            }
            match news {
                Some(Heard::Retry { own: true, cause, wait }) => {
                    let tail = TAIL.min(wait / 2);
                    failed = Some((Instant::now() + tail, Heard::Retry { own: true, cause, wait: wait - tail }));
                }
                news => news.into_iter().for_each(&heard),
            }
        }
    }
    if failed.is_some() {
        heard(family.restart());
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |now| now.as_millis() as u64)
}

#[derive(Debug, PartialEq)]
pub(crate) enum Heard {
    /// Le modèle n'a pas servi une requête, qu'OpenCode refera après `wait`.
    /// `own` : une requête de la session, pas d'un sous-agent.
    Retry { own: bool, cause: String, wait: Duration },
    /// Ce que la session écrivait à l'essai raté est abandonné. `message` :
    /// celui qui se réécrit du début.
    Restart { message: Option<String> },
    /// Plus aucune requête n'attend d'être refaite.
    Resumed,
    /// La session se résume, dans ce message, pour libérer du contexte.
    Compacting { message: String },
    /// Le résumé a pris la place de la conversation.
    Compacted,
}

impl Heard {
    /// Ce que le chat en montre.
    pub fn tell(self, ctx: &mut TurnCtx) -> Value {
        match self {
            Self::Retry { own, cause, wait } => {
                let note = retry_note(&cause, None, Some(wait.as_millis() as u64));
                if own {
                    ctx.trouble = Some(cause);
                }
                note
            }
            Self::Restart { message } => {
                ctx.tools.drop_drafts();
                // Le modèle a pu se taire avant le premier mot : le texte à
                // l'écran est alors celui de la requête précédente, entier.
                let earlier = message.zip(ctx.message.as_ref()).is_some_and(|(failed, shown)| failed != *shown);
                json!({"kind": RESTART, "keepText": earlier})
            }
            Self::Resumed => json!({"kind": "heartbeat", "note": ""}),
            Self::Compacting { message } => {
                ctx.summary = Some(message);
                ctx.compacting = true;
                json!({"kind": "heartbeat", "note": "Compacte le contexte"})
            }
            Self::Compacted => {
                ctx.compacting = false;
                json!({"kind": "tool", "name": "__compacted"})
            }
        }
    }
}

/// Une session et ses sous-agents, chacun dans la sienne.
struct Family {
    own: String,
    members: HashSet<String>,
    /// Celles dont une requête attend d'être refaite.
    waiting: HashSet<String>,
    /// Le dernier message que la session a commencé, un par requête.
    message: Option<String>,
    /// Le dernier où elle s'est résumée.
    summary: Option<String>,
}

impl Family {
    fn of(own: &str) -> Self {
        let own = own.to_string();
        Self { members: HashSet::from([own.clone()]), own, waiting: HashSet::new(), message: None, summary: None }
    }

    fn own_waits(&self) -> bool {
        self.waiting.contains(&self.own)
    }

    fn restart(&self) -> Heard {
        Heard::Restart { message: self.message.clone() }
    }

    fn hear(&mut self, event: &Value, now_ms: u64) -> Option<Heard> {
        let told = &event["properties"];
        match event["type"].as_str()? {
            "session.created" | "session.updated" => {
                let (id, parent) = (told["info"]["id"].as_str()?, told["info"]["parentID"].as_str()?);
                if self.members.contains(parent) {
                    self.members.insert(id.to_string());
                }
                None
            }
            "message.updated" => {
                let info = &told["info"];
                if info["role"] != "assistant" || info["sessionID"] != self.own.as_str() {
                    return None;
                }
                // Un message plus ancien se redit parfois ; les identifiants montent.
                let id = info["id"].as_str()?.to_string();
                self.message = self.message.take().max(Some(id.clone()));
                let begins = info["summary"] == true && info["time"]["completed"].is_null();
                (begins && self.summary.as_ref() != Some(&id)).then(|| {
                    self.summary = Some(id.clone());
                    Heard::Compacting { message: id }
                })
            }
            "session.compacted" => (told["sessionID"] == self.own.as_str()).then_some(Heard::Compacted),
            "session.status" => {
                let session = told["sessionID"].as_str().filter(|id| self.members.contains(*id))?;
                let status = &told["status"];
                if status["type"] == "retry" {
                    self.waiting.insert(session.to_string());
                    let next = status["next"].as_u64().unwrap_or(0);
                    return Some(Heard::Retry {
                        own: session == self.own,
                        cause: cause(status["message"].as_str().unwrap_or("")),
                        wait: Duration::from_millis(next.saturating_sub(now_ms)),
                    });
                }
                (self.waiting.remove(session) && self.waiting.is_empty()).then_some(Heard::Resumed)
            }
            _ => None,
        }
    }
}

/// Pourquoi le modèle n'a pas répondu, d'après la phrase d'OpenCode ou du
/// service : les mots communs à tous les agents quand elle est connue, sinon la
/// phrase elle-même.
fn cause(message: &str) -> String {
    let known = [
        (status_cause(Some(529)), &["overloaded", "unavailable", "bad gateway"][..]),
        (status_cause(Some(429)), &["rate limit", "rate_limit", "too many requests"]),
        (CUT, &["reset", "socket", "hang up", "terminated", "connection closed"]),
        (status_cause(None), &["unable to connect", "fetch failed", "refused", "enotfound", "timeout", "timed out"]),
    ];
    let said = message.to_ascii_lowercase();
    let known = known.iter().find(|(_, words)| words.iter().any(|word| said.contains(word)));
    let other = || {
        let error = status_cause(Some(500));
        match first_line(plain(message).trim()) {
            reason if reason.is_empty() => error.to_string(),
            reason => format!("{error} : {reason}"),
        }
    };
    known.map_or_else(other, |(cause, _)| cause.to_string())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::acp_map::{map_session_update, TurnEmitter};
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    const NOW: u64 = 1_766_549_000_000;

    fn status(session: &str, status: Value) -> Value {
        json!({"id":"evt_1","type":"session.status","properties":{"sessionID":session,"status":status}})
    }

    fn retry(session: &str, message: &str, next: u64) -> Value {
        status(session, json!({"type":"retry","attempt":1,"message":message,"next":next}))
    }

    fn busy(session: &str) -> Value {
        status(session, json!({"type":"busy"}))
    }

    #[test]
    fn un_essai_rate_se_dit_puis_s_efface() {
        let mut family = Family::of("ses_a");
        assert_eq!(family.hear(&busy("ses_a"), NOW), None);
        let waits = Heard::Retry { own: true, cause: "Modèle surchargé".into(), wait: Duration::from_secs(2) };
        assert_eq!(family.hear(&retry("ses_a", "Provider is overloaded", NOW + 2_000), NOW), Some(waits));
        assert!(family.own_waits());
        assert_eq!(family.hear(&busy("ses_a"), NOW), Some(Heard::Resumed));
        // plusieurs « busy » de suite sont normaux
        assert_eq!(family.hear(&busy("ses_a"), NOW), None);
        // un Stop pendant l'attente
        family.hear(&retry("ses_a", "x", NOW), NOW);
        assert_eq!(family.hear(&status("ses_a", json!({"type":"idle"})), NOW), Some(Heard::Resumed));
    }

    fn message(session: &str, id: &str, extra: Value) -> Value {
        let mut info = json!({"id": id, "sessionID": session, "role": "assistant", "time": {"created": NOW}});
        info.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        json!({"type": "message.updated", "properties": {"sessionID": session, "info": info}})
    }

    #[test]
    fn une_compaction_s_annonce_une_fois_puis_se_termine() {
        let mut family = Family::of("ses_a");
        let begins = message("ses_a", "msg_2", json!({"summary": true, "mode": "compaction"}));
        let done = message("ses_a", "msg_2", json!({"summary": true, "time": {"created": NOW, "completed": NOW + 9}}));
        // Un ancien résumé se redit, et un message de la personne porte un
        // `summary` d'une autre sorte.
        let older = message("ses_a", "msg_1", json!({"summary": true, "time": {"created": NOW, "completed": NOW + 1}}));
        let asked = message("ses_a", "msg_0", json!({"role": "user", "summary": {"diffs": []}}));
        let answer = message("ses_a", "msg_3", json!({}));
        let stranger = message("ses_b", "msg_9", json!({"summary": true}));
        for news in [&older, &asked, &answer, &stranger] {
            assert_eq!(family.hear(news, NOW), None, "{news}");
        }
        assert_eq!(family.hear(&begins, NOW), Some(Heard::Compacting { message: "msg_2".into() }));
        for news in [&begins, &done] {
            assert_eq!(family.hear(news, NOW), None, "{news}");
        }
        let compacted = |session: &str| json!({"type": "session.compacted", "properties": {"sessionID": session}});
        assert_eq!(family.hear(&compacted("ses_b"), NOW), None);
        assert_eq!(family.hear(&compacted("ses_a"), NOW), Some(Heard::Compacted));
    }

    /// OpenCode envoie le résumé comme une réponse, avec ce que le modèle pensait
    /// en l'écrivant : ni l'un ni l'autre ne s'adresse à la personne.
    #[test]
    fn le_resume_d_une_compaction_ne_passe_pas_pour_une_reponse() {
        let mut ctx = TurnCtx::default();
        let says = |kind: &str, message: &str, text: &str, ctx: &mut TurnCtx| {
            let update = json!({"sessionUpdate": kind, "messageId": message, "content": {"type": "text", "text": text}});
            map_session_update(&update, ctx).into_iter().filter_map(|event| event["text"].as_str().map(str::to_string)).collect::<Vec<_>>()
        };
        assert_eq!(says("agent_message_chunk", "msg_1", "Avant.", &mut ctx), ["Avant."]);
        let note = Heard::Compacting { message: "msg_2".into() }.tell(&mut ctx);
        assert_eq!(note, json!({"kind": "heartbeat", "note": "Compacte le contexte"}));
        assert!(says("agent_thought_chunk", "prt_1", "Je résume.", &mut ctx).is_empty());
        assert!(says("agent_message_chunk", "msg_2", "## Résumé", &mut ctx).is_empty());
        assert_eq!(Heard::Compacted.tell(&mut ctx), json!({"kind": "tool", "name": "__compacted"}));
        // Un dernier morceau du résumé peut arriver après sa fin.
        assert!(says("agent_message_chunk", "msg_2", " (fin)", &mut ctx).is_empty());
        assert_eq!(says("agent_thought_chunk", "prt_2", "Reprenons.", &mut ctx), ["Reprenons."]);
        assert_eq!(says("agent_message_chunk", "msg_3", "Après.", &mut ctx), ["Après."]);
    }

    #[test]
    fn les_sous_agents_comptent_les_autres_chats_non() {
        let mut family = Family::of("ses_a");
        let born = |id: &str, parent: Value| {
            json!({"type":"session.created","properties":{"info":{"id":id,"parentID":parent,"title":"Chercher"}}})
        };
        family.hear(&born("ses_enfant", json!("ses_a")), NOW);
        family.hear(&born("ses_petit", json!("ses_enfant")), NOW);
        family.hear(&born("ses_autre", Value::Null), NOW);
        family.hear(&born("ses_cousin", json!("ses_autre")), NOW);
        for stranger in ["ses_autre", "ses_cousin", "ses_inconnu"] {
            assert_eq!(family.hear(&retry(stranger, "x", NOW), NOW), None, "{stranger}");
        }
        for child in ["ses_enfant", "ses_petit"] {
            let news = family.hear(&retry(child, "Too Many Requests", NOW), NOW);
            assert!(matches!(news, Some(Heard::Retry { own: false, .. })), "{child} : {news:?}");
        }
        assert!(!family.own_waits());
        assert_eq!(family.hear(&busy("ses_enfant"), NOW), None, "l'autre attend encore");
        assert_eq!(family.hear(&busy("ses_petit"), NOW), Some(Heard::Resumed));
    }

    #[test]
    fn la_cause_se_dit_dans_les_mots_des_autres_agents() {
        for (message, expected) in [
            ("Provider is overloaded", "Modèle surchargé"),
            ("Service Unavailable", "Modèle surchargé"),
            ("Too Many Requests", "Limite de débit atteinte"),
            ("Rate Limited", "Limite de débit atteinte"),
            ("Connection reset by server", "Connexion au modèle coupée"),
            ("The socket connection was closed unexpectedly.", "Connexion au modèle coupée"),
            ("Unable to connect. Is the computer able to access the url?", "Modèle injoignable"),
            ("raison du refus", "Erreur du modèle : raison du refus"),
            (r#"{"type":"error","error":{"message":"Crédits épuisés"}}"#, "Erreur du modèle : Crédits épuisés"),
            ("", "Erreur du modèle"),
        ] {
            assert_eq!(cause(message), expected);
        }
    }

    /// Un serveur qui reçoit un visiteur à la fois et dit ce qu'on lui dicte.
    pub(crate) struct Station(TcpListener);

    impl Station {
        pub(crate) async fn open() -> (Self, String) {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port().to_string();
            (Self(listener), port)
        }

        /// La demande du visiteur, et de quoi lui parler.
        async fn visitor(&self, status: &str) -> (String, TcpStream) {
            let (mut stream, _) = self.0.accept().await.unwrap();
            let mut request = vec![0; 4096];
            let size = stream.read(&mut request).await.unwrap();
            let head = format!("HTTP/1.1 {status}\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n");
            stream.write_all(head.as_bytes()).await.unwrap();
            (String::from_utf8_lossy(&request[..size]).into_owned(), stream)
        }

        pub(crate) async fn answers(&self, body: &Value) -> String {
            let (request, mut stream) = self.visitor("200 OK").await;
            stream.write_all(body.to_string().as_bytes()).await.unwrap();
            request
        }

        pub(crate) async fn refuses(&self) {
            drop(self.visitor("404 Not Found").await);
        }
    }

    #[tokio::test]
    async fn une_copie_reste_dans_le_dossier_de_l_originale() {
        let (station, port) = Station::open().await;
        let server = LocalServer::at(&port).unwrap();
        let session = |id: &str| json!({"id": id, "directory": "/p/névé & Cie", "title": "Albédo"});
        let copied = async { (station.answers(&session("ses_a")).await, station.answers(&session("ses_b")).await) };
        let (copy, (read, copied)) = tokio::join!(server.copy("ses_a", Some("msg_3")), copied);
        assert_eq!(copy.unwrap(), "ses_b");
        assert!(read.starts_with("GET /session/ses_a "), "{read}");
        assert!(copied.starts_with("POST /session/ses_a/fork?directory=%2Fp%2Fn%C3%A9v%C3%A9+%26+Cie "), "{copied}");
        assert!(copied.ends_with(r#"{"messageID":"msg_3"}"#), "{copied}");
    }

    #[tokio::test]
    async fn une_session_que_le_serveur_n_a_plus_ne_se_copie_pas() {
        let (station, port) = Station::open().await;
        let server = LocalServer::at(&port).unwrap();
        let lost = async { drop(station.visitor("404 Not Found").await) };
        assert!(tokio::join!(server.copy("ses_a", None), lost).0.is_err());
        let lost = async { drop(station.visitor("404 Not Found").await) };
        assert!(tokio::join!(server.messages("ses_a"), lost).0.is_err());
    }

    async fn say(stream: &mut TcpStream, event: &Value) {
        stream.write_all(format!("data: {event}\n\n").as_bytes()).await.unwrap();
    }

    /// Un tour, ce que le chat en voit, et l'écoute qui le complète.
    struct Turn {
        state: Arc<Mutex<(TurnCtx, TurnEmitter)>>,
        seen: Arc<Mutex<Vec<Value>>>,
    }

    impl Turn {
        fn new() -> Self {
            let seen: Arc<Mutex<Vec<Value>>> = Arc::default();
            let sink = Arc::clone(&seen);
            let emitter = TurnEmitter::new(Arc::new(move |event| sink.lock().unwrap().push(event)));
            Self { state: Arc::new(Mutex::new((TurnCtx::default(), emitter))), seen }
        }

        fn hears(&self) -> impl Fn(Heard) + Send + 'static {
            let state = Arc::clone(&self.state);
            move |heard| {
                let (ctx, emitter) = &mut *state.lock().unwrap();
                emitter.emit(heard.tell(ctx));
            }
        }

        fn acp(&self, update: Value) {
            let (ctx, emitter) = &mut *self.state.lock().unwrap();
            map_session_update(&update, ctx).into_iter().for_each(|event| emitter.emit(event));
        }

        async fn sees(&self, wanted: impl Fn(&Value) -> bool) {
            let shown = async {
                while !self.seen.lock().unwrap().iter().any(&wanted) {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            };
            let shown = tokio::time::timeout(Duration::from_secs(5), shown).await;
            assert!(shown.is_ok(), "jamais vu : {:?}", self.seen.lock().unwrap());
        }
    }

    fn piece(message: &str, text: &str) -> Value {
        json!({"sessionUpdate":"agent_message_chunk","messageId":message,"content":{"type":"text","text":text}})
    }

    /// La session ouvre un message, un par requête au modèle.
    fn opens(message: &str) -> Value {
        json!({"type":"message.updated","properties":{"sessionID":"ses_a",
            "info":{"id":message,"role":"assistant","sessionID":"ses_a","parentID":"msg_0"}}})
    }

    /// Le flux du modèle se coupe pendant qu'il écrit un appel d'outil :
    /// OpenCode garde le début et le recolle à l'essai suivant.
    #[tokio::test]
    async fn le_debut_d_un_essai_abandonne_laisse_la_place_au_suivant() {
        let (station, port) = Station::open().await;
        let turn = Turn::new();
        let server = LocalServer::at(&port).unwrap();
        let (listening, (request, mut voice)) =
            tokio::join!(server.listen("/p/névé & Cie", "ses_a", turn.hears()), station.visitor("200 OK"));
        assert!(request.starts_with("GET /event?directory=%2Fp%2Fn%C3%A9v%C3%A9+%26+Cie "), "{request}");

        turn.acp(piece("msg_1", "Je com"));
        turn.acp(json!({"sessionUpdate":"tool_call","toolCallId":"c1","title":"bash","kind":"execute",
            "status":"pending","rawInput":{"cwd":"/p"}}));
        say(&mut voice, &json!({"type":"server.connected","properties":{}})).await;
        say(&mut voice, &opens("msg_1")).await;
        say(&mut voice, &retry("ses_a", "Connection reset by server", now_ms() + 300)).await;
        // la fin de l'essai raté arrive encore, puis le suivant commence
        turn.acp(piece("msg_1", "pte."));
        turn.sees(|event| event["note"].as_str().is_some_and(|note| note.starts_with("Connexion au modèle coupée"))).await;
        say(&mut voice, &busy("ses_a")).await;
        turn.sees(|event| event["note"] == "").await;
        turn.acp(piece("msg_1", "Je recommence."));
        turn.acp(json!({"sessionUpdate":"tool_call_update","toolCallId":"c1","status":"failed",
            "content":[{"type":"content","content":{"type":"text","text":"Tool execution aborted"}}],
            "rawOutput":{"error":"Tool execution aborted","metadata":{"interrupted":true}}}));
        drop(listening);
        turn.state.lock().unwrap().1.flush();

        let seen = turn.seen.lock().unwrap();
        let kinds: Vec<&str> = seen.iter().map(|event| event["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["delta", "drafting", "delta", "heartbeat", "heartbeat", "stream_set", "text"], "{seen:?}");
        assert_eq!(seen[1]["tool"], "bash");
        assert_eq!((&seen[5]["text"], &seen[6]["text"]), (&json!("Je recommence."), &json!("Je recommence.")));
    }

    /// Sans suite, la fin de l'attente suffit : le début est abandonné même si
    /// « busy » tarde.
    #[tokio::test]
    async fn le_debut_est_abandonne_avant_la_fin_de_l_attente() {
        let (station, port) = Station::open().await;
        let turn = Turn::new();
        let server = LocalServer::at(&port).unwrap();
        let (_listening, (_, mut voice)) = tokio::join!(server.listen("/p", "ses_a", turn.hears()), station.visitor("200 OK"));
        turn.acp(piece("msg_1", "Début"));
        say(&mut voice, &retry("ses_a", "x", now_ms() + 60)).await;
        turn.sees(|event| event["note"].is_string()).await;
        turn.acp(piece("msg_1", "Suite"));
        turn.sees(|event| *event == json!({"kind":"stream_set","text":"Suite"})).await;
    }

    /// Le résumé d'une compaction est entier quand la requête suivante échoue
    /// avant son premier mot.
    #[tokio::test]
    async fn le_texte_de_la_requete_precedente_reste() {
        let (station, port) = Station::open().await;
        let turn = Turn::new();
        let server = LocalServer::at(&port).unwrap();
        let (_listening, (_, mut voice)) = tokio::join!(server.listen("/p", "ses_a", turn.hears()), station.visitor("200 OK"));
        turn.acp(piece("msg_1", "Résumé."));
        for event in [opens("msg_1"), opens("msg_2"), opens("msg_1"), retry("ses_a", "x", now_ms() + 60), busy("ses_a")] {
            say(&mut voice, &event).await;
        }
        turn.sees(|event| event["note"] == "").await;
        turn.acp(piece("msg_2", "La suite."));
        turn.state.lock().unwrap().1.flush();
        let seen = turn.seen.lock().unwrap();
        let texts: Vec<String> = seen
            .iter()
            .filter(|event| event["text"].is_string())
            .map(|event| format!("{} {}", event["kind"].as_str().unwrap(), event["text"].as_str().unwrap()))
            .collect();
        assert_eq!(texts, ["delta Résumé.", "text Résumé.", "delta La suite.", "text La suite."]);
    }

    #[tokio::test]
    async fn un_serveur_absent_ou_ferme_ne_retient_pas_la_reponse() {
        let turn = Turn::new();
        let started = Instant::now();
        let port = free_port().unwrap().to_string();
        let _absent = LocalServer::at(&port).unwrap().listen("/p", "ses_a", turn.hears()).await;
        let (station, port) = Station::open().await;
        let server = LocalServer::at(&port).unwrap();
        let (_refused, (_, mut voice)) =
            tokio::join!(server.listen("/p", "ses_a", turn.hears()), station.visitor("401 Unauthorized"));
        let _ = voice.write_all(format!("data: {}\n\n", retry("ses_a", "x", 0)).as_bytes()).await;
        assert!(started.elapsed() < Duration::from_secs(2));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(turn.seen.lock().unwrap().is_empty());
    }
}
