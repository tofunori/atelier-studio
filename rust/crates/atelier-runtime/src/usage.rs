//! Rate-limits / usage des CLIs pour le popover Usage (getUsage).
//!
//! Port Rust du sidecar Node (claude.mjs `rateLimitsAsync`, codex.mjs
//! `rateLimits`) étendu à grok (crédits du log unifié) et kimi (tokens du
//! jour). opencode n'expose aucun quota : couvert par le ledger `models`.
//!
//! Toutes les fonctions fichier prennent leurs chemins en paramètre
//! (testabilité — jamais de mutation d'env dans les tests).

use chrono::{DateTime, Local, TimeZone};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

fn home() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// `ts` (ISO 8601) tombe-t-il le même jour que `now`, sur l'horloge de
/// l'utilisateur ? Le jour UTC vidait la liste du jour à 19 h à Montréal.
pub fn same_day<Tz: TimeZone>(ts: &str, now: &DateTime<Tz>) -> bool {
    DateTime::parse_from_rfc3339(ts)
        .is_ok_and(|at| at.with_timezone(&now.timezone()).date_naive() == now.date_naive())
}

// ---------------------------------------------------------------- claude ---

/// Node : utilization > 1.5 ⇒ déjà en %, sinon fraction 0-1.
fn pct(u: f64) -> f64 {
    if u > 1.5 {
        u
    } else {
        u * 100.0
    }
}

/// `resets_at` arrive parfois en epoch s, parfois en ISO 8601 — le front
/// attend des secondes epoch.
fn to_epoch_s(v: Option<&Value>) -> Value {
    match v {
        Some(Value::Number(n)) => json!(n),
        Some(Value::String(s)) => DateTime::parse_from_rfc3339(s)
            .map(|d| json!(d.timestamp()))
            .unwrap_or(Value::Null),
        _ => Value::Null,
    }
}

fn pick_limit(o: Option<&Value>) -> Value {
    match o {
        Some(o) if o.is_object() => json!({
            "used_percent": o.get("utilization").and_then(Value::as_f64).map(pct),
            "resets_at": to_epoch_s(o.get("resets_at").or_else(|| o.get("resetsAt"))),
        }),
        _ => Value::Null,
    }
}

/// Mappe la réponse de `GET /api/oauth/usage` vers `{primary, secondary}`.
pub fn map_claude_oauth(oauth: &Value) -> Option<Value> {
    let five = oauth
        .get("five_hour")
        .or_else(|| oauth.get("fiveHour"))
        .or_else(|| oauth.get("session"));
    let week = oauth
        .get("seven_day")
        .or_else(|| oauth.get("sevenDay"))
        .or_else(|| oauth.get("weekly"))
        .or_else(|| oauth.get("seven_day_sonnet"));
    if five.is_none() && week.is_none() {
        return None;
    }
    Some(json!({"primary": pick_limit(five), "secondary": pick_limit(week)}))
}

fn claude_token_from_file(path: &Path) -> Option<String> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str::<Value>(&raw)
        .ok()?
        .pointer("/claudeAiOauth/accessToken")?
        .as_str()
        .map(str::to_string)
}

/// Claude Code range son OAuth dans le Keychain macOS quand le fichier
/// `.credentials.json` n'existe pas (cas courant depuis 2025).
fn claude_token_from_keychain() -> Option<String> {
    let out = std::process::Command::new("security")
        .args([
            "find-generic-password",
            "-s",
            "Claude Code-credentials",
            "-w",
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&out.stdout);
    serde_json::from_str::<Value>(raw.trim())
        .ok()?
        .pointer("/claudeAiOauth/accessToken")?
        .as_str()
        .map(str::to_string)
}

/// Cache 60 s — les échecs aussi (`None`), pour ne pas retenter l'appel
/// HTTPS (timeout 8 s) à chaque poll du popover quand le token est mort.
static CLAUDE_CACHE: Mutex<Option<(Instant, Option<Value>)>> = Mutex::new(None);

/// Usage OAuth Anthropic (les vrais %), cache 60 s. `None` si pas de token,
/// token expiré (401), rate-limit (429) ou réseau coupé.
pub async fn claude_usage() -> Option<Value> {
    if let Some((at, v)) = CLAUDE_CACHE.lock().ok()?.clone() {
        if at.elapsed() < Duration::from_secs(60) {
            return v;
        }
    }
    let out = claude_usage_uncached().await;
    if let Ok(mut c) = CLAUDE_CACHE.lock() {
        *c = Some((Instant::now(), out.clone()));
    }
    out
}

async fn claude_usage_uncached() -> Option<Value> {
    let token = tokio::task::spawn_blocking(|| {
        claude_token_from_file(&home().join(".claude/.credentials.json"))
            .or_else(claude_token_from_keychain)
    })
    .await
    .ok()??;
    let resp = reqwest::Client::new()
        .get("https://api.anthropic.com/api/oauth/usage")
        .bearer_auth(token)
        .header("anthropic-beta", "oauth-2025-04-20")
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let oauth: Value = resp.json().await.ok()?;
    let data = map_claude_oauth(&oauth)?;
    Some(json!({"ts": now_ms(), "data": data}))
}

// ----------------------------------------------------------------- codex ---

fn all_jsonl(dir: &Path, depth: u8, out: &mut Vec<(PathBuf, u64)>) {
    if depth > 4 {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        let Ok(meta) = e.metadata() else { continue };
        if meta.is_dir() {
            all_jsonl(&p, depth + 1, out);
        } else if p.extension().is_some_and(|x| x == "jsonl") {
            let mt = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            out.push((p, mt));
        }
    }
}

/// Complète `resets_at` (epoch s) depuis `resets_in_seconds` quand absent.
fn codex_fill_resets(limit: &mut Value, ref_s: u64) {
    let Some(o) = limit.as_object_mut() else {
        return;
    };
    if !o.contains_key("resets_at") {
        if let Some(s) = o.get("resets_in_seconds").and_then(Value::as_u64) {
            o.insert("resets_at".into(), json!(ref_s + s));
        }
    }
}

/// Rate limits OpenAI des rollouts récents (`~/.codex/sessions`).
///
/// Un rollout fraîchement démarré porte souvent un `rate_limits` aux
/// `primary`/`secondary` nuls — on remonte alors aux fichiers précédents
/// (10 max, du plus récent au plus vieux) jusqu'à trouver de vraies limites.
pub fn codex_rate_limits(base: &Path) -> Option<Value> {
    let mut files = Vec::new();
    all_jsonl(base, 0, &mut files);
    files.sort_by(|a, b| b.1.cmp(&a.1));
    for (path, mtime_ms) in files.into_iter().take(10) {
        let Ok(lines) = atelier_store::ReverseLines::open(&path) else { continue; };
        for line in lines.filter_map(Result::ok) {
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let Some(pl) = v.get("payload") else { continue };
            if pl.get("type").and_then(Value::as_str) != Some("token_count") {
                continue;
            }
            let Some(rl) = pl.get("rate_limits") else {
                continue;
            };
            if !rl.get("primary").is_some_and(Value::is_object)
                && !rl.get("secondary").is_some_and(Value::is_object)
            {
                continue;
            }
            let mut data = rl.clone();
            if let Some(o) = data.as_object_mut() {
                for k in ["primary", "secondary"] {
                    if let Some(l) = o.get_mut(k) {
                        codex_fill_resets(l, mtime_ms / 1000);
                    }
                }
            }
            return Some(json!({"ts": mtime_ms, "data": data}));
        }
    }
    None
}

// ------------------------------------------------------------------ grok ---

/// Crédits grok depuis `~/.grok/logs/unified.jsonl` — dernière ligne
/// `billing: fetched credits config`, écrite à chaque démarrage du TUI grok
/// (d'où `stale_s` pour afficher la fraîcheur).
pub fn grok_credits(log_path: &Path, now_epoch_s: u64) -> Option<Value> {
    let lines = atelier_store::ReverseLines::open(log_path).ok()?;
    for line in lines.filter_map(Result::ok) {
        if !line.contains("billing: fetched credits config") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let cfg = v.pointer("/ctx/config")?;
        let used = cfg.get("creditUsagePercent").and_then(Value::as_f64)?;
        let resets_at = cfg
            .pointer("/currentPeriod/end")
            .and_then(Value::as_str)
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|d| d.timestamp());
        let line_ts = v
            .get("ts")
            .and_then(Value::as_str)
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|d| d.timestamp())
            .unwrap_or(0);
        return Some(json!({
            "ts": (line_ts.max(0) as u64) * 1000,
            "stale_s": now_epoch_s.saturating_sub(line_ts.max(0) as u64),
            "label": v.pointer("/ctx/subscriptionTier").and_then(Value::as_str),
            "data": {
                "primary": {"used_percent": used, "resets_at": resets_at, "window_minutes": 10080},
                "secondary": Value::Null,
            },
        }));
    }
    None
}

// ------------------------------------------------------------------ kimi ---

/// Tokens kimi du jour, sommés depuis les `usage.record` des `wire.jsonl`
/// (kimi n'expose aucun quota — cf. mémoire kimi ACP : jamais d'usage dans
/// la réponse `session/prompt`). `None` si `~/.kimi-code/sessions` absent.
#[derive(Default)]
struct KimiCursor {
    offset: u64,
    length: u64,
    modified: Option<SystemTime>,
    inode: u64,
    midnight: u64,
    fingerprint: Option<u64>,
    totals: [u64; 3],
    observed: [u64; 3],
}

// Check both ends of the consumed prefix. This catches copy-truncate logs
// which regrow past the old cursor between polls without changing the inode.
fn kimi_prefix_fingerprint(file: &mut fs::File, offset: u64) -> std::io::Result<u64> {
    use std::hash::{Hash, Hasher};
    use std::io::{Read, Seek, SeekFrom};
    let count = offset.min(1024) as usize;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    for position in [0, offset.saturating_sub(count as u64)] {
        file.seek(SeekFrom::Start(position))?;
        let mut bytes = vec![0; count]; file.read_exact(&mut bytes)?;
        bytes.hash(&mut hasher);
    }
    Ok(hasher.finish())
}

fn kimi_file_totals(path: &Path, midnight: u64) -> Option<[u64; 3]> {
    use std::io::{BufRead, Seek, SeekFrom};
    static CURSORS: OnceLock<Mutex<std::collections::HashMap<PathBuf, KimiCursor>>> = OnceLock::new();
    let mut file = fs::File::open(path).ok()?;
    let metadata = file.metadata().ok()?;
    #[cfg(unix)] let inode = { use std::os::unix::fs::MetadataExt; metadata.ino() };
    #[cfg(not(unix))] let inode = 0;
    let mut cursors = CURSORS.get_or_init(Default::default).lock().ok()?;
    if cursors.len() >= 512 && !cursors.contains_key(path) { cursors.clear(); }
    let cursor = cursors.entry(path.to_path_buf()).or_default();
    let modified = metadata.modified().ok();
    let rewritten = cursor.offset > 0 && metadata.len() >= cursor.offset
        && cursor.fingerprint != Some(kimi_prefix_fingerprint(&mut file, cursor.offset).ok()?);
    if rewritten || cursor.inode != inode || cursor.midnight != midnight || metadata.len() < cursor.length
        || (metadata.len() == cursor.length && modified != cursor.modified) {
        *cursor = KimiCursor { inode, midnight, ..Default::default() };
    }
    if metadata.len() == cursor.length && modified == cursor.modified { return Some(cursor.observed); }
    file.seek(SeekFrom::Start(cursor.offset)).ok()?;
    let mut reader = std::io::BufReader::new(file);
    let mut line = Vec::new();
    let mut provisional = [0; 3];
    loop {
        line.clear();
        let read = reader.read_until(b'\n', &mut line).ok()?;
        if read == 0 { break; }
        let counts = serde_json::from_slice::<Value>(&line).ok().filter(|v|
            v["type"] == "usage.record" && v["usageScope"] == "turn" && v["time"].as_u64().unwrap_or(0) >= midnight)
            .map(|v| { let u = &v["usage"]; let g = |key: &str| u[key].as_u64().unwrap_or(0);
                [g("inputOther") + g("inputCacheRead") + g("inputCacheCreation"), g("output"), 1] }).unwrap_or([0; 3]);
        if line.last() != Some(&b'\n') {
            // Do not commit an unterminated line: the next append may finish it.
            provisional = counts; break;
        }
        cursor.offset += read as u64;
        for (total, count) in cursor.totals.iter_mut().zip(counts) { *total += count; }
    }
    cursor.fingerprint = Some(kimi_prefix_fingerprint(reader.get_mut(), cursor.offset).ok()?);
    cursor.length = metadata.len(); cursor.modified = modified;
    cursor.observed = std::array::from_fn(|i| cursor.totals[i] + provisional[i]);
    Some(cursor.observed)
}

pub fn kimi_today(base: &Path, midnight_ms: u64) -> Option<Value> {
    if !base.is_dir() {
        return None;
    }
    let (mut input, mut output, mut turns) = (0u64, 0u64, 0u64);
    for wd in fs::read_dir(base).ok()? {
        let Ok(wd) = wd else { continue };
        let Ok(sessions) = fs::read_dir(wd.path()) else {
            continue;
        };
        for s in sessions.flatten() {
            let wire = s.path().join("agents/main/wire.jsonl");
            let fresh = fs::metadata(&wire)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .is_some_and(|d| d.as_millis() as u64 >= midnight_ms);
            if !fresh {
                continue;
            }
            if let Some([file_input, file_output, file_turns]) = kimi_file_totals(&wire, midnight_ms) {
                input += file_input; output += file_output; turns += file_turns;
            }
        }
    }
    Some(json!({"input": input, "output": output, "turns": turns}))
}

/// Minuit local du jour courant, en ms epoch.
pub fn local_midnight_ms() -> u64 {
    let midnight = Local::now()
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .and_then(|n| n.and_local_timezone(Local).single());
    midnight
        .map(|d| d.timestamp_millis().max(0) as u64)
        .unwrap_or(0)
}

fn opencode_db_path(home: &Path) -> PathBuf {
    std::env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".local/share"))
        .join("opencode/opencode.db")
}

/// Lit les jetons, tours et coûts OpenCode directement dans `opencode.db`
/// (lecture seule, < 1 ms, sans spawner le CLI). Renvoie l'activité du jour,
/// ou à défaut celle des 7 derniers jours (`period: "7d"`).
pub fn opencode_usage(db_path: &Path, midnight_ms: u64) -> Option<Value> {
    if !db_path.is_file() {
        return None;
    }
    let flags =
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = rusqlite::Connection::open_with_flags(db_path, flags).ok()?;
    let seven_days_ms = midnight_ms.saturating_sub(6 * 86_400_000);
    let mut stmt = conn
        .prepare("SELECT time_created, data FROM message WHERE time_created >= ?1")
        .ok()?;
    let rows = stmt
        .query_map(rusqlite::params![seven_days_ms as i64], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })
        .ok()?;

    let mut today_in: u64 = 0;
    let mut today_out: u64 = 0;
    let mut today_turns: u64 = 0;
    let mut today_cost: f64 = 0.0;
    let mut today_models: std::collections::BTreeMap<String, (u64, u64)> =
        std::collections::BTreeMap::new();

    let mut week_in: u64 = 0;
    let mut week_out: u64 = 0;
    let mut week_turns: u64 = 0;
    let mut week_cost: f64 = 0.0;

    for row in rows.flatten() {
        let (ts_i64, raw) = row;
        let ts = ts_i64.max(0) as u64;
        let Ok(v) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        if v.get("role").and_then(Value::as_str) != Some("assistant") {
            continue;
        }
        let tok = &v["tokens"];
        let input = tok["input"].as_u64().unwrap_or(0)
            + tok["cache"]["read"].as_u64().unwrap_or(0)
            + tok["cache"]["write"].as_u64().unwrap_or(0);
        let output =
            tok["output"].as_u64().unwrap_or(0) + tok["reasoning"].as_u64().unwrap_or(0);
        if input == 0 && output == 0 {
            continue;
        }
        let cost = v["cost"].as_f64().unwrap_or(0.0);
        week_in += input;
        week_out += output;
        week_turns += 1;
        week_cost += cost;

        if ts >= midnight_ms {
            today_in += input;
            today_out += output;
            today_turns += 1;
            today_cost += cost;
            let provider_id = v["providerID"].as_str().unwrap_or("opencode");
            let model_id = v["modelID"].as_str().unwrap_or("");
            if !model_id.is_empty() {
                let key = if model_id.contains('/') {
                    model_id.to_string()
                } else {
                    format!("{provider_id}/{model_id}")
                };
                let entry = today_models.entry(key).or_insert((0, 0));
                entry.0 += 1;
                entry.1 += output;
            }
        }
    }

    if today_turns > 0 {
        let models_map: serde_json::Map<String, Value> = today_models
            .into_iter()
            .map(|(k, (t, o))| (k, json!({"turns": t, "output": o})))
            .collect();
        Some(json!({
            "input": today_in,
            "output": today_out,
            "turns": today_turns,
            "cost": (today_cost * 10000.0).round() / 10000.0,
            "period": "today",
            "models": Value::Object(models_map),
        }))
    } else if week_turns > 0 {
        Some(json!({
            "input": week_in,
            "output": week_out,
            "turns": week_turns,
            "cost": (week_cost * 10000.0).round() / 10000.0,
            "period": "7d",
            "models": {},
        }))
    } else {
        None
    }
}

// --------------------------------------------------------------- collect ---

// getUsage rescanne des arborescences entières de logs (codex/grok/kimi) :
// 30 s de fraîcheur suffisent largement à un compteur d'usage, et la rafale
// de 9 appels du popover (UsagePopover.tsx:163-168) devient gratuite.
//
// Verrou tokio (pas std::sync::Mutex comme CLAUDE_CACHE) car il reste tenu
// PENDANT le scan non-caché : les appels concurrents de la rafale attendent
// plutôt que de déclencher chacun leur propre rescan.
static USAGE_CACHE: OnceLock<tokio::sync::Mutex<Option<(Instant, Value)>>> = OnceLock::new();

/// Agrège les 5 providers pour le message `{type:"usage"}`, cache 30 s.
pub async fn collect_providers() -> Value {
    let cache = USAGE_CACHE.get_or_init(|| tokio::sync::Mutex::new(None));
    let mut guard = cache.lock().await;
    if let Some((at, value)) = guard.as_ref() {
        if at.elapsed() < Duration::from_secs(30) {
            return value.clone();
        }
    }
    let fresh = collect_providers_uncached().await;
    *guard = Some((Instant::now(), fresh.clone()));
    fresh
}

async fn collect_providers_uncached() -> Value {
    let h = home();
    let now_s = now_ms() / 1000;
    let midnight = local_midnight_ms();
    let (claude, rest) = tokio::join!(
        claude_usage(),
        tokio::task::spawn_blocking(move || {
            (
                codex_rate_limits(&h.join(".codex/sessions")),
                grok_credits(&h.join(".grok/logs/unified.jsonl"), now_s),
                kimi_today(&h.join(".kimi-code/sessions"), midnight),
                opencode_usage(&opencode_db_path(&h), midnight),
            )
        })
    );
    let (codex, grok, kimi, opencode) = rest.unwrap_or((None, None, None, None));
    let wrap_limits = |v: Option<Value>| match v {
        Some(mut v) => {
            if let Some(o) = v.as_object_mut() {
                o.insert("kind".into(), json!("limits"));
                // fraîcheur : âge de la donnée (ex. rollout codex ancien)
                if !o.contains_key("stale_s") {
                    if let Some(ts) = o.get("ts").and_then(Value::as_u64) {
                        o.insert("stale_s".into(), json!(now_s.saturating_sub(ts / 1000)));
                    }
                }
            }
            v
        }
        None => Value::Null,
    };
    json!({
        "claude": wrap_limits(claude),
        "codex": wrap_limits(codex),
        "grok": wrap_limits(grok),
        "kimi": match kimi {
            Some(d) => json!({"kind": "tokens", "ts": now_ms(), "data": d}),
            None => Value::Null,
        },
        "opencode": match opencode {
            Some(d) => json!({"kind": "tokens", "ts": now_ms(), "data": d}),
            None => json!({"kind": "ledger"}),
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn same_day_follows_the_local_clock() {
        let now = DateTime::parse_from_rfc3339("2026-12-22T21:30:00-05:00").unwrap();
        assert!(same_day("2026-12-22T13:00:00.000Z", &now), "8 h du matin");
        assert!(same_day("2026-12-23T02:00:00.000Z", &now), "21 h, déjà demain à Londres");
        assert!(!same_day("2026-12-22T03:00:00.000Z", &now), "22 h la veille");
        assert!(!same_day("", &now));
    }

    #[test]
    fn map_claude_oauth_five_and_week() {
        let oauth = json!({
            "five_hour": {"utilization": 0.42, "resets_at": 1766400000},
            "seven_day": {"utilization": 87.0, "resets_at": 1766900000},
        });
        let d = map_claude_oauth(&oauth).unwrap();
        assert_eq!(
            d.pointer("/primary/used_percent")
                .unwrap()
                .as_f64()
                .unwrap(),
            42.0
        );
        assert_eq!(
            d.pointer("/secondary/used_percent")
                .unwrap()
                .as_f64()
                .unwrap(),
            87.0
        );
        assert_eq!(
            d.pointer("/primary/resets_at").unwrap().as_i64().unwrap(),
            1766400000
        );
    }

    #[test]
    fn map_claude_oauth_iso_resets_at() {
        let oauth = json!({
            "five_hour": {"utilization": 6.0, "resets_at": "2026-08-22T20:19:59.680364+00:00"},
        });
        let d = map_claude_oauth(&oauth).unwrap();
        let ts = d.pointer("/primary/resets_at").unwrap().as_i64().unwrap();
        assert!(ts > 1_700_000_000, "resets_at epoch attendu, reçu {ts}");
    }

    #[test]
    fn codex_falls_back_to_older_file_when_limits_null() {
        let tmp = tempfile::tempdir().unwrap();
        let day = tmp.path().join("2026/08/22");
        fs::create_dir_all(&day).unwrap();
        fs::write(
            day.join("old.jsonl"),
            concat!(
                r#"{"payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":33.0,"resets_in_seconds":10},"secondary":{"used_percent":7.0}}}}"#,
                "\n",
            ),
        )
        .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(
            day.join("new.jsonl"),
            concat!(
                r#"{"payload":{"type":"token_count","rate_limits":{"primary":null,"secondary":null,"credits":null}}}"#,
                "\n",
            ),
        )
        .unwrap();
        let out = codex_rate_limits(tmp.path()).unwrap();
        assert_eq!(
            out.pointer("/data/primary/used_percent")
                .unwrap()
                .as_f64()
                .unwrap(),
            33.0
        );
    }

    #[test]
    fn map_claude_oauth_empty_is_none() {
        assert!(map_claude_oauth(&json!({"other": 1})).is_none());
    }

    #[test]
    fn codex_takes_last_token_count_of_newest_file() {
        let tmp = tempfile::tempdir().unwrap();
        let day = tmp.path().join("2026/08/22");
        fs::create_dir_all(&day).unwrap();
        fs::write(
            day.join("rollout.jsonl"),
            concat!(
                r#"{"payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":10.0,"resets_in_seconds":100}}}}"#,
                "\n",
                r#"{"payload":{"type":"other"}}"#,
                "\n",
                r#"{"payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":55.5,"resets_in_seconds":60},"secondary":{"used_percent":12.0}}}}"#,
                "\n",
            ),
        )
        .unwrap();
        let out = codex_rate_limits(tmp.path()).unwrap();
        assert_eq!(
            out.pointer("/data/primary/used_percent")
                .unwrap()
                .as_f64()
                .unwrap(),
            55.5
        );
        assert_eq!(
            out.pointer("/data/secondary/used_percent")
                .unwrap()
                .as_f64()
                .unwrap(),
            12.0
        );
        // resets_at complété depuis resets_in_seconds
        assert!(
            out.pointer("/data/primary/resets_at")
                .unwrap()
                .as_u64()
                .unwrap()
                > 0
        );
    }

    #[test]
    fn codex_none_when_empty() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(codex_rate_limits(tmp.path()).is_none());
    }

    #[test]
    fn grok_takes_last_billing_line() {
        let tmp = tempfile::tempdir().unwrap();
        let log = tmp.path().join("unified.jsonl");
        fs::write(&log, concat!(
            r#"{"ts":"2026-08-14T10:00:00.000Z","msg":"billing: fetched credits config","ctx":{"config":{"creditUsagePercent":27.0,"currentPeriod":{"end":"2026-08-16T00:00:00+00:00"}},"subscriptionTier":"SuperGrok"}}"#,
            "\n",
            r#"{"ts":"2026-08-22T01:43:40.989Z","msg":"noise"}"#,
            "\n",
            r#"{"ts":"2026-08-22T01:43:40.989Z","msg":"billing: fetched credits config","ctx":{"config":{"creditUsagePercent":8.0,"currentPeriod":{"end":"2026-08-23T00:34:14.857398+00:00"}},"subscriptionTier":"SuperGrok"}}"#,
            "\n",
        )).unwrap();
        let line_s = DateTime::parse_from_rfc3339("2026-08-22T01:43:40.989Z")
            .unwrap()
            .timestamp() as u64;
        let out = grok_credits(&log, line_s + 7200).unwrap();
        assert_eq!(
            out.pointer("/data/primary/used_percent")
                .unwrap()
                .as_f64()
                .unwrap(),
            8.0
        );
        assert_eq!(out.get("label").unwrap().as_str().unwrap(), "SuperGrok");
        assert_eq!(out.get("stale_s").unwrap().as_u64().unwrap(), 7200);
        assert!(
            out.pointer("/data/primary/resets_at")
                .unwrap()
                .as_i64()
                .unwrap()
                > 0
        );
    }

    #[test]
    fn grok_none_without_billing() {
        let tmp = tempfile::tempdir().unwrap();
        let log = tmp.path().join("unified.jsonl");
        fs::write(&log, "{\"msg\":\"boot\"}\n").unwrap();
        assert!(grok_credits(&log, 0).is_none());
    }

    #[test]
    fn kimi_sums_only_today() {
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("wd_x/session_a/agents/main");
        fs::create_dir_all(&main).unwrap();
        let midnight: u64 = 1_000_000;
        fs::write(
            main.join("wire.jsonl"),
            concat!(
                r#"{"type":"usage.record","usage":{"inputOther":100,"output":5,"inputCacheRead":50,"inputCacheCreation":0},"usageScope":"turn","time":999999}"#,
                "\n",
                r#"{"type":"usage.record","usage":{"inputOther":200,"output":10,"inputCacheRead":100,"inputCacheCreation":25},"usageScope":"turn","time":1000001}"#,
                "\n",
                r#"{"type":"context.append_loop_event","event":{}}"#,
                "\n",
            ),
        )
        .unwrap();
        let out = kimi_today(tmp.path(), midnight).unwrap();
        assert_eq!(out.get("input").unwrap().as_u64().unwrap(), 325);
        assert_eq!(out.get("output").unwrap().as_u64().unwrap(), 10);
        assert_eq!(out.get("turns").unwrap().as_u64().unwrap(), 1);
    }

    #[test]
    fn kimi_cursor_handles_append_partial_truncation_rotation_and_day_change() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("wire.jsonl");
        let row = json!({"type":"usage.record", "usageScope":"turn", "time":1001,
            "usage":{"inputOther":7,"output":3}}).to_string();
        fs::write(&path, &row).unwrap();
        assert_eq!(kimi_file_totals(&path, 1000), Some([7, 3, 1]));
        assert_eq!(kimi_file_totals(&path, 1000), Some([7, 3, 1]));
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        write!(file, "\n{row}\n{{").unwrap();
        assert_eq!(kimi_file_totals(&path, 1000), Some([14, 6, 2]));
        write!(file, "{}\n", &row[1..]).unwrap();
        assert_eq!(kimi_file_totals(&path, 1000), Some([21, 9, 3]));
        fs::write(&path, format!("{row}\n")).unwrap();
        assert_eq!(kimi_file_totals(&path, 1000), Some([7, 3, 1]));
        let replacement = dir.path().join("new");
        fs::write(&replacement, format!("{row}\n{row}\n")).unwrap();
        fs::rename(replacement, &path).unwrap();
        assert_eq!(kimi_file_totals(&path, 1000), Some([14, 6, 2]));
        assert_eq!(kimi_file_totals(&path, 1002), Some([0, 0, 0]));
        let big_row = json!({"type":"usage.record", "usageScope":"turn", "time":1001,
            "usage":{"inputOther":100,"output":30}}).to_string();
        fs::write(&path, format!("{row}\n")).unwrap();
        assert_eq!(kimi_file_totals(&path, 1000), Some([7, 3, 1]));
        fs::write(&path, format!("{big_row}\n{big_row}\n")).unwrap();
        assert_eq!(kimi_file_totals(&path, 1000), Some([200, 60, 2]));
    }

    #[test]
    fn kimi_none_without_dir() {
        assert!(kimi_today(Path::new("/nonexistent-kimi"), 0).is_none());
    }

    /// Deuxième appel dans la fenêtre de 30 s ⇒ même valeur (cache), pas un
    /// nouveau rescan des arborescences de logs.
    #[tokio::test]
    async fn collect_providers_second_call_hits_cache() {
        let first = collect_providers().await;
        let second = collect_providers().await;
        assert_eq!(first, second);
    }

    #[test]
    fn opencode_usage_sums_sqlite_assistant_messages() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("opencode.db");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute(
            "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)",
            [],
        )
        .unwrap();
        let msg = json!({
            "role": "assistant",
            "cost": 0.125,
            "providerID": "opencode-go",
            "modelID": "gpt-6-luna",
            "tokens": { "input": 1000, "output": 250, "reasoning": 50, "cache": { "read": 500, "write": 0 } }
        })
        .to_string();
        conn.execute(
            "INSERT INTO message VALUES ('m1', 's1', 2000, 2001, ?1)",
            rusqlite::params![msg],
        )
        .unwrap();
        drop(conn);

        let usage = opencode_usage(&db_path, 1500).expect("usage du jour");
        assert_eq!(usage["input"], json!(1500));
        assert_eq!(usage["output"], json!(300));
        assert_eq!(usage["turns"], json!(1));
        assert_eq!(usage["cost"], json!(0.125));
        assert_eq!(usage["period"], json!("today"));
        assert_eq!(usage["models"]["opencode-go/gpt-6-luna"]["turns"], json!(1));
        assert_eq!(usage["models"]["opencode-go/gpt-6-luna"]["output"], json!(300));
    }
}
