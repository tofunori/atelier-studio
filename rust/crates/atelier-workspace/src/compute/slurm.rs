//! Adaptateur Slurm : délègue la collecte à `narval::snapshot` et ne fait que
//! projeter `SlurmJob → Run`.

use super::types::{
    format_rfc3339, last_lines, normalize_datetime, parse_datetime, Host, HostError, LogChunk, Run,
    RunDetail, RunState, Source, StopCause,
};
use crate::narval::{self, NarvalSnapshot, SlurmJob};
use std::time::{Duration, SystemTime};

pub fn normalize_slurm_state(raw: &str) -> RunState {
    match raw.trim().to_ascii_uppercase().as_str() {
        "RUNNING" | "COMPLETING" | "SUSPENDED" => RunState::Running,
        "PENDING" | "CONFIGURING" | "REQUEUED" | "RESIZING" => RunState::Queued,
        "COMPLETED" => RunState::Completed,
        "FAILED" | "CANCELLED" | "TIMEOUT" | "OUT_OF_MEMORY" | "NODE_FAIL" | "BOOT_FAIL"
        | "DEADLINE" | "PREEMPTED" | "REVOKED" => RunState::Failed,
        _ => RunState::Unknown,
    }
}

fn known(value: &str) -> Option<&str> {
    let value = value.trim();
    (!value.is_empty()
        && !value.eq_ignore_ascii_case("unknown")
        && !value.eq_ignore_ascii_case("none"))
    .then_some(value)
}

fn cause(state: &str) -> Option<StopCause> {
    match state.trim().to_ascii_uppercase().as_str() {
        "OUT_OF_MEMORY" => Some(StopCause::Memory),
        "TIMEOUT" | "DEADLINE" => Some(StopCause::Time),
        "CANCELLED" | "REVOKED" => Some(StopCause::Cancelled),
        "NODE_FAIL" | "BOOT_FAIL" | "PREEMPTED" => Some(StopCause::Machine),
        _ => None,
    }
}

/// Durée écrite par Slurm : `5:12`, `01:43:18`, `2-03:04:05`.
fn elapsed(raw: &str) -> Option<Duration> {
    let (days, clock) = match raw.trim().split_once('-') {
        Some((days, clock)) => (days.parse::<u64>().ok()?, clock),
        None => (0, raw.trim()),
    };
    let parts = clock
        .split(':')
        .map(|part| part.parse::<u64>().ok())
        .collect::<Option<Vec<_>>>()?;
    if !(2..=3).contains(&parts.len()) {
        return None;
    }
    let seconds = parts.iter().fold(0, |total, part| total * 60 + part);
    Some(Duration::from_secs(days * 86_400 + seconds))
}

fn run_from_job(profile: &str, job: &SlurmJob, zone: Option<&str>, observed: SystemTime) -> Run {
    let state = normalize_slurm_state(&job.state);
    let now = format_rfc3339(observed);
    // Les dates de Slurm sont à l'heure de la grappe : son décalage les rend
    // justes. Sans lui, on les renormalise telles quelles (UTC supposé).
    let date = |raw: &str| {
        known(raw).map(|raw| {
            zone.and_then(|zone| parse_datetime(&format!("{} {zone}", raw.replacen('T', " ", 1))))
                .map(format_rfc3339)
                .unwrap_or_else(|| normalize_datetime(raw))
        })
    };
    // squeue ne dit pas le début, mais la durée écoulée.
    let known_start = date(&job.started_at).or_else(|| {
        (state == RunState::Running)
            .then(|| elapsed(&job.elapsed))
            .flatten()
            .and_then(|spent| observed.checked_sub(spent))
            .map(format_rfc3339)
    });
    let started_at = known_start.clone().unwrap_or_else(|| now.clone());
    let ended_at = date(&job.ended_at);
    // Une rangée vivante ne bouge pas d'un sondage à l'autre : ancrée sur le
    // début quand il est connu ; `observed` seulement à défaut (squeue).
    let last_activity_at = if state.is_live() {
        known_start.unwrap_or(now)
    } else {
        ended_at.clone().unwrap_or_else(|| started_at.clone())
    };
    let mut command = job.partition.clone();
    if job.cpus > 0 {
        command = format!("{} · {} cpus", command, job.cpus);
    }
    if let Some(reason) = known(&job.reason) {
        command = format!("{command} · {reason}");
    }
    Run {
        id: format!("slurm:{}", job.id),
        source: Source::Slurm,
        host: Host::Narval,
        label: if job.name.trim().is_empty() {
            job.id.clone()
        } else {
            job.name.clone()
        },
        command: command.trim_matches([' ', '·']).to_string(),
        work_dir: job.work_dir.clone(),
        state,
        started_at,
        ended_at,
        last_activity_at,
        cause: cause(&job.state),
        progress: None,
        log_path: None,
        log_tail: Vec::new(),
        remote_tasks: Vec::new(),
        detail: RunDetail::Slurm {
            job_id: job.id.clone(),
            profile: profile.to_string(),
            cpus: job.cpus,
        },
    }
}

pub fn runs_from_snapshot(
    profile: &str,
    snapshot: &NarvalSnapshot,
    observed: SystemTime,
) -> Vec<Run> {
    snapshot
        .active
        .iter()
        .chain(snapshot.recent.iter())
        .map(|job| run_from_job(profile, job, snapshot.zone.as_deref(), observed))
        .collect()
}

#[derive(Debug, Clone)]
pub struct SlurmAdapter {
    pub profile: String,
}

impl SlurmAdapter {
    pub fn collect(&self, days: u32, observed: SystemTime) -> Result<Vec<Run>, HostError> {
        let snapshot = narval::snapshot(&self.profile, days)
            .map_err(|error| HostError::new(Host::Narval.as_str(), &error.code, error.message))?;
        Ok(runs_from_snapshot(&self.profile, &snapshot, observed))
    }

    pub fn read_log(&self, job: &str, tail_lines: u32) -> Result<LogChunk, HostError> {
        let log = narval::job_log(&self.profile, job, tail_lines)
            .map_err(|error| HostError::new(Host::Narval.as_str(), &error.code, error.message))?;
        Ok(LogChunk {
            lines: last_lines(&log.content, tail_lines as usize),
            truncated: log.truncated,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compute::types::parse_datetime;

    #[test]
    fn slurm_jobs_are_projected_to_runs() {
        let snapshot = narval::parse_snapshot(
            "narval",
            "65659188|M42a-full|PENDING|0:00|16|cpubase|Priority|/home/u/m42a\n\
             65659021|M42l-fit|RUNNING|1:43:18|32|cpubase|None|/home/u/m42l\n\
             __ATELIER_RECENT__\n\
             65648210|M40-final|COMPLETED|04:18:02|16|cpubase|2026-07-14T22:17|2026-07-15T02:35|/home/u/m40\n\
             65658211|M41-newer|OUT_OF_MEMORY|00:18:02|16|cpubase|2026-07-15T07:17|2026-07-15T07:35|/home/u/m41\n\
             65658212|M41-odd|WEIRD|00:18:02|16|cpubase|2026-07-15T07:17|Unknown|/home/u/m41\n\
             65658213|M43-live|RUNNING|00:18:02|16|cpubase|2026-07-15T11:17|Unknown|/home/u/m43\n",
        );
        let observed = parse_datetime("2026-07-15T12:00:00Z").unwrap();
        let runs = runs_from_snapshot("narval", &snapshot, observed);
        assert_eq!(runs.len(), 6);
        let live = runs.iter().find(|r| r.id == "slurm:65658213").unwrap();
        assert_eq!(live.state, RunState::Running);
        assert_eq!(
            live.last_activity_at, "2026-07-15T11:17:00Z",
            "vivant avec début connu : ancré sur le début, pas sur observed"
        );
        // deux sondages à des instants différents → mêmes rangées vivantes
        // (sauf celles dont le début est inconnu, ancrées sur observed)
        let later = runs_from_snapshot(
            "narval",
            &snapshot,
            parse_datetime("2026-07-15T13:00:00Z").unwrap(),
        );
        let live_known = |runs: &[Run]| -> Vec<Run> {
            runs.iter()
                .filter(|r| r.state.is_live() && r.id == "slurm:65658213")
                .cloned()
                .collect()
        };
        assert_eq!(live_known(&runs), live_known(&later));
        let queued = &runs[0];
        assert_eq!(queued.id, "slurm:65659188");
        assert_eq!(queued.state, RunState::Queued);
        assert_eq!(queued.host, Host::Narval);
        assert_eq!(queued.source, Source::Slurm);
        assert_eq!(
            queued.started_at, "2026-07-15T12:00:00Z",
            "squeue ne donne pas de début"
        );
        assert_eq!(queued.last_activity_at, "2026-07-15T12:00:00Z");
        assert_eq!(queued.command, "cpubase · 16 cpus · Priority");
        assert_eq!(
            queued.detail,
            RunDetail::Slurm {
                job_id: "65659188".into(),
                profile: "narval".into(),
                cpus: 16
            }
        );
        assert_eq!(runs[1].state, RunState::Running);
        assert_eq!(runs[1].command, "cpubase · 32 cpus", "reason None omis");
        assert_eq!(runs[1].started_at, "2026-07-15T10:16:42Z", "squeue dit la durée, pas le début");
        assert_eq!(runs[1].last_activity_at, runs[1].started_at);
        let by_id = |id: &str| runs.iter().find(|r| r.id == id).unwrap();
        let oom = by_id("slurm:65658211");
        assert_eq!(oom.state, RunState::Failed);
        assert_eq!(oom.cause, Some(StopCause::Memory));
        assert_eq!(oom.ended_at.as_deref(), Some("2026-07-15T07:35:00Z"));
        assert_eq!(oom.last_activity_at, "2026-07-15T07:35:00Z");
        let done = by_id("slurm:65648210");
        assert_eq!(done.state, RunState::Completed);
        assert_eq!(done.started_at, "2026-07-14T22:17:00Z");
        assert_eq!(done.work_dir, "/home/u/m40");
        let odd = by_id("slurm:65658212");
        assert_eq!(odd.state, RunState::Unknown);
        assert!(odd.ended_at.is_none(), "Unknown n'est pas une date");
        assert_eq!(odd.last_activity_at, odd.started_at);
    }

    #[test]
    fn dates_follow_the_clock_of_the_cluster() {
        let output = "__ATELIER_RECENT__\n__ATELIER_ZONE__-0400\n\
             65658211|M41|TIMEOUT|00:18:02|16|cpubase|2026-07-15T07:17:00|2026-07-15T07:35:02|/home/u/m41\n";
        let snapshot = narval::parse_snapshot("narval", output);
        assert_eq!(snapshot.zone.as_deref(), Some("-0400"));
        let runs = runs_from_snapshot("narval", &snapshot, parse_datetime("2026-07-15T12:00:00Z").unwrap());
        assert_eq!(runs.len(), 1, "la ligne du fuseau n'est pas un job");
        assert_eq!(runs[0].started_at, "2026-07-15T11:17:00Z");
        assert_eq!(runs[0].ended_at.as_deref(), Some("2026-07-15T11:35:02Z"));
        assert_eq!(runs[0].cause, Some(StopCause::Time));
    }

    #[test]
    fn elapsed_times_of_slurm() {
        let seconds = |raw| elapsed(raw).map(|spent| spent.as_secs());
        assert_eq!(seconds("5:12"), Some(312));
        assert_eq!(seconds("01:43:18"), Some(6_198));
        assert_eq!(seconds("2-03:04:05"), Some(183_845));
        assert_eq!(seconds("INVALID"), None);
        assert_eq!(seconds(""), None);
    }

    #[test]
    fn state_normalization_table() {
        assert_eq!(normalize_slurm_state("running"), RunState::Running);
        assert_eq!(normalize_slurm_state("CONFIGURING"), RunState::Queued);
        assert_eq!(normalize_slurm_state("CANCELLED"), RunState::Failed);
        assert_eq!(normalize_slurm_state("TIMEOUT"), RunState::Failed);
        assert_eq!(normalize_slurm_state("NODE_FAIL"), RunState::Failed);
        assert_eq!(normalize_slurm_state("COMPLETED"), RunState::Completed);
        assert_eq!(normalize_slurm_state(""), RunState::Unknown);
    }

    #[test]
    fn unknown_profile_becomes_a_host_error() {
        let err = SlurmAdapter {
            profile: "other".into(),
        }
        .collect(7, SystemTime::now())
        .unwrap_err();
        assert_eq!(err.host, "narval");
        assert_eq!(err.code, "invalid_profile");
    }
}
