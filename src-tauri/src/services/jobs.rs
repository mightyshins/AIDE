//! M5: actions (argv-only jobs with human log names), deploy
//! (dry-run-first, newer-only, verified SSH staging), housekeeping
//! move_glob with undo, and notifications (watched tabs + job finish,
//! seed-on-first-run). No shell anywhere; no credential handling —
//! ssh use the key path from config with BatchMode, so a missing
//! key/alias fails fast in the log instead of prompting.

use crate::config::{is_shell_program, Config};
use crate::filesystem::{ensure_inside, managed, plain_filename};
use crate::models::{HousekeepingResult, JobInfo};
use crate::notifications::push_notification;
use crate::services::job_metadata::{epoch_secs, utc_label};
use crate::storage::data_dir;
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

static JOBS: Mutex<Vec<JobInfo>> = Mutex::new(Vec::new());
use super::deploy_plan;
fn undo_moves() -> &'static Mutex<HashMap<String, Vec<(PathBuf, managed::CopyStamp, uuid::Uuid)>>> {
    static U: OnceLock<Mutex<HashMap<String, Vec<(PathBuf, managed::CopyStamp, uuid::Uuid)>>>> = OnceLock::new();
    U.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Frontend passes local "YYYY-MM-DD-HHMM" for human log names.
fn valid_stamp(s: &str) -> bool {
    s.len() == 15
        && s.chars().enumerate().all(|(i, c)| {
            if [4, 7, 10].contains(&i) {
                c == '-'
            } else {
                c.is_ascii_digit()
            }
        })
}
fn stamp_or_utc(stamp: Option<String>) -> String {
    match stamp {
        Some(s) if valid_stamp(&s) => s,
        _ => utc_label(epoch_secs())
            .replace(' ', "-")
            .replace(':', "")
            .trim_end_matches("-UTC")
            .to_string(),
    }
}

pub fn slugify(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() {
        "job".into()
    } else {
        out
    }
}

fn log_path(slug: &str, label: &str, stamp: &str) -> Result<(PathBuf, String), String> {
    plain_filename(slug)?;
    let dir = data_dir().join("logs").join(slug);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create log dir: {e}"))?;
    let base = format!("run-{}-{stamp}", slugify(label));
    let mut name = format!("{base}.log");
    let mut n = 2;
    while dir.join(&name).exists() {
        name = format!("{base}-{n}.log");
        n += 1;
    }
    Ok((dir.join(&name), name))
}

fn append_log(path: &Path, text: &str) {
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = writeln!(f, "{text}");
    }
}

// --- Jobs ---

pub fn list_jobs(slug: &str) -> Vec<JobInfo> {
    JOBS.lock()
        .map(|j| j.iter().rev().filter(|x| x.slug == slug).cloned().collect())
        .unwrap_or_default()
}

pub fn job_log(slug: &str, log_name: &str) -> Result<String, String> {
    plain_filename(slug)?;
    plain_filename(log_name)?;
    let root = data_dir();
    let path = crate::filesystem::checked_read_path(
        &root, &root.join("logs").join(slug).join(log_name),
        crate::filesystem::RootClass::AideData, crate::filesystem::LeafState::File,
    )?;
    let text = std::fs::read(&path).map_err(|e| format!("Cannot read log: {e}"))?;
    let s = String::from_utf8_lossy(&text).to_string();
    let chars: Vec<char> = s.chars().collect();
    if chars.len() > 20000 {
        Ok(format!(
            "…(log tail)\n{}",
            chars[chars.len() - 20000..].iter().collect::<String>()
        ))
    } else {
        Ok(s)
    }
}

fn spawn_job<F>(
    slug: &str, label: &str, stamp: Option<String>, notify_done: bool, work: F,
) -> Result<JobInfo, String>
where F: FnOnce(&Path) -> (bool, String) + Send + 'static {
    admit_job(slug, label, stamp, notify_done, |_| Ok(work))
}

fn admit_job<F>(
    slug: &str,
    label: &str,
    stamp: Option<String>,
    notify_done: bool,
    admit: impl FnOnce(&str) -> Result<F, String>,
) -> Result<JobInfo, String>
where
    F: FnOnce(&Path) -> (bool, String) + Send + 'static,
{
    let stamp = stamp_or_utc(stamp);
    let mut active = JOBS.lock().map_err(|_| "Job registry unavailable")?;
    if active.iter().any(|j| {
        j.slug == slug
            && j.status == "running"
            && j.label.trim_end_matches(" (dry-run)") == label.trim_end_matches(" (dry-run)")
    }) {
        return Err(format!("{label} is already running."));
    }
    let (path, log_name) = log_path(slug, label, &stamp)?;
    let admitted_id = uuid::Uuid::new_v4().to_string();
    let work = admit(&admitted_id)?;
    append_log(
        &path,
        &format!("{label} · started {}", utc_label(epoch_secs())),
    );
    let job = JobInfo {
        id: admitted_id,
        slug: slug.into(),
        label: label.into(),
        status: "running".into(),
        log_name: log_name.clone(),
        started_label: stamp,
        detail: String::new(),
    };
    active.push(job.clone());
    drop(active);
    let id = job.id.clone();
    let (slug2, label2) = (slug.to_string(), label.to_string());
    std::thread::spawn(move || {
        let (ok, detail) = work(&path);
        append_log(
            &path,
            &format!(
                "— {} · {} · {}",
                if ok { "done" } else { "failed" },
                detail,
                utc_label(epoch_secs())
            ),
        );
        if let Ok(mut jobs) = JOBS.lock() {
            if let Some(j) = jobs.iter_mut().find(|j| j.id == id) {
                j.status = if ok { "done".into() } else { "failed".into() };
                j.detail = detail.clone();
            }
        }
        if notify_done {
            push_notification(
                "job",
                &format!("{label2}: {}", if ok { "done" } else { "failed" }),
                &format!("{slug2} · log {log_name}"),
            );
        }
    });
    Ok(job)
}

/// Run an argv command, stdout+stderr to the job log. No shell, ever.
fn run_argv(argv: &[String], cwd: &Path, log: &Path, timeout: Option<Duration>) -> (bool, String) {
    append_log(log, &format!("$ {}", argv.join(" ")));
    let out_file = match std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log)
    {
        Ok(f) => f,
        Err(e) => return (false, format!("log open failed: {e}")),
    };
    let err_file = match out_file.try_clone() {
        Ok(f) => f,
        Err(e) => return (false, format!("log clone failed: {e}")),
    };
    let mut child = match Command::new(&argv[0])
        .args(&argv[1..])
        .current_dir(cwd)
        .stdout(Stdio::from(out_file))
        .stderr(Stdio::from(err_file))
        .spawn()
    {
        Ok(c) => c,
        Err(e) => return (false, format!("spawn failed ({}): {e}", argv[0])),
    };
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return (
                    status.success(),
                    format!(
                        "exit {}",
                        status
                            .code()
                            .map(|c| c.to_string())
                            .unwrap_or_else(|| "?".into())
                    ),
                )
            }
            Ok(None) => {
                if let Some(t) = timeout {
                    if started.elapsed() > t {
                        let _ = child.kill();
                        let _ = child.wait();
                        return (
                            false,
                            format!("timed out after {} min, killed", t.as_secs() / 60),
                        );
                    }
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            Err(e) => return (false, format!("wait failed: {e}")),
        }
    }
}

pub fn run_action(cfg: &Config, name: &str, stamp: Option<String>) -> Result<JobInfo, String> {
    let action = cfg
        .actions
        .iter()
        .find(|a| a.name == name)
        .ok_or_else(|| format!("No action named {name}"))?;
    if action.command.is_empty() {
        return Err("Action command is empty.".into());
    }
    if is_shell_program(&action.command[0]) {
        return Err(format!(
            "Shell interpreter not allowed (argv only): {}",
            action.command[0]
        ));
    }
    let root = PathBuf::from(&cfg.project.root);
    let cwd = match &action.cwd {
        Some(c) => {
            let p = Path::new(c);
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                root.join(p)
            }
        }
        None => root,
    };
    ensure_inside(cfg, &cwd)?;
    let argv = action.command.clone();
    let timeout = action.timeout_minutes.map(|m| Duration::from_secs(m * 60));
    if action.detached {
        return spawn_job(&cfg.project.slug, name, stamp, false, move |log| {
            append_log(log, &format!("$ {} (detached)", argv.join(" ")));
            match Command::new(&argv[0])
                .args(&argv[1..])
                .current_dir(&cwd)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                Ok(_) => (true, "launched".into()),
                Err(e) => (false, format!("spawn failed ({}): {e}", argv[0])),
            }
        });
    }
    spawn_job(&cfg.project.slug, name, stamp, true, move |log| {
        run_argv(&argv, &cwd, log, timeout)
    })
}

// --- Deploy: typed SSH preview -> confirm -> verified publication ---

pub(super) fn ssh_opts(key: &Option<String>) -> Vec<String> {
    let mut v = vec![
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        "ConnectTimeout=15".into(),
        "-o".into(),
        "StrictHostKeyChecking=accept-new".into(),
    ];
    if let Some(k) = key {
        v.push("-i".into());
        v.push(k.clone());
        v.push("-o".into());
        v.push("IdentitiesOnly=yes".into());
    }
    v
}

/// Simple * / ? glob match (deploy excludes, housekeeping pattern).
pub fn glob_match(pattern: &str, name: &str) -> bool {
    let (p, n): (Vec<char>, Vec<char>) = (pattern.chars().collect(), name.chars().collect());
    fn go(p: &[char], n: &[char]) -> bool {
        if p.is_empty() {
            return n.is_empty();
        }
        match p[0] {
            '*' => (0..=n.len()).any(|i| go(&p[1..], &n[i..])),
            '?' => !n.is_empty() && go(&p[1..], &n[1..]),
            c => !n.is_empty() && n[0] == c && go(&p[1..], &n[1..]),
        }
    }
    go(&p, &n)
}

fn walk_source(dir: &Path, exclude: &[String]) -> Result<Vec<(String, PathBuf)>, String> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        crate::filesystem::reject_link_components(&d)?;
        let rd = std::fs::read_dir(&d).map_err(|e| format!("Cannot list {}: {e}", d.display()))?;
        for item in rd {
            let e = item.map_err(|e| e.to_string())?;
            let path = e.path();
            let ft = match e.file_type() {
                Ok(f) => f,
                Err(e) => return Err(e.to_string()),
            };
            if ft.is_symlink() {
                continue;
            }
            let rel = path
                .strip_prefix(dir)
                .unwrap_or(&path)
                .to_str().ok_or("Invalid source filename")?
                .replace('\\', "/");
            if rel.split('/').any(|c| c == ".git") {
                continue;
            }
            if ft.is_dir() {
                stack.push(path);
                continue;
            }
            if !ft.is_file() {
                continue;
            }
            let base = rel.rsplit('/').next().unwrap_or(&rel);
            if exclude
                .iter()
                .any(|p| glob_match(p, &rel) || glob_match(p, base))
            {
                continue;
            }
            out.push((rel, path));
            if out.len() > 10000 {
                return Err("Source over 10,000 files — refusing.".into());
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

pub(super) fn deploy_source(cfg: &Config, source: &str) -> Result<PathBuf, String> {
    let p = Path::new(source);
    let resolved = if p.is_absolute() {
        p.to_path_buf()
    } else {
        PathBuf::from(&cfg.project.root).join(p)
    };
    ensure_inside(cfg, &resolved)?;
    if !resolved.is_dir() {
        return Err(format!("Deploy source missing: {}", resolved.display()));
    }
    Ok(resolved)
}

pub fn deploy_dry_run(cfg: &Config, name: &str, stamp: Option<String>) -> Result<JobInfo, String> {
    let (binding, remote) = deploy_plan::resolve(cfg, name)?;
    let key = (cfg.project.slug.clone(), name.to_owned());
    let config = cfg.clone();
    admit_job(&cfg.project.slug, &format!("{name} (dry-run)"), stamp, true, move |id| {
        let id = id.to_owned();
        deploy_plan::invalidate(&key)?;
        Ok(move |log: &Path| {
            let result = walk_source(&binding.root, &binding.exclude)
                .and_then(|local| deploy_plan::preview(&config, &remote, local))
                .and_then(|entries| {
                    for entry in &entries {
                        append_log(log, &format!("  newer: {}", entry.rel));
                    }
                    let count = entries.len();
                    deploy_plan::publish(key, id, binding, entries)?;
                    Ok(format!("{count} files newer"))
                });
            match result {
                Ok(detail) => (true, detail),
                Err(e) => (false, e),
            }
        })
    })
}

pub fn deploy_run(cfg: &Config, name: &str, dry_run_id: String, stamp: Option<String>) -> Result<JobInfo, String> {
    let (binding, remote) = deploy_plan::resolve(cfg, name)?;
    let key = (cfg.project.slug.clone(), name.to_owned());
    let config = cfg.clone();
    admit_job(&cfg.project.slug, name, stamp, true, move |_| {
        let entries = deploy_plan::take(&key, binding, &dry_run_id)?;
        Ok(move |log: &Path| {
            let mut sent = 0;
            let result = deploy_plan::execute(&config, &remote, entries, &dry_run_id, |rel, id| {
                sent += 1;
                append_log(log, &format!("Verified {rel} · recovery {id}"));
            });
            match result {
                Ok(()) => (true, format!("{sent} verified")),
                Err(e) => (false, format!("{sent} verified before stopping. {e}")),
            }
        })
    })
}

// --- Housekeeping move_glob (confirm in UI, never overwrite, undo) ---

pub fn housekeeping_plan(cfg: &Config, name: &str) -> Result<(PathBuf, PathBuf, Vec<String>), String> {
    let h = cfg
        .housekeeping
        .iter()
        .find(|x| x.name == name)
        .ok_or_else(|| format!("No housekeeping named {name}"))?;
    if h.kind != "move_glob" {
        return Err(format!("Bad housekeeping kind: {}", h.kind));
    }
    let (dir_s, pattern) = h
        .source_glob
        .rsplit_once(['/', '\\'])
        .ok_or("source_glob must be dir/pattern")?;
    let root = PathBuf::from(&cfg.project.root);
    let resolve = |s: &str| {
        let p = Path::new(s);
        if p.is_absolute() {
            p.to_path_buf()
        } else {
            root.join(p)
        }
    };
    let (src_dir, dest_dir) = (resolve(dir_s), resolve(&h.dest));
    ensure_inside(cfg, &src_dir)?;
    ensure_inside(cfg, &dest_dir)?;
    let rd = std::fs::read_dir(&src_dir)
        .map_err(|e| format!("Cannot list {}: {e}", src_dir.display()))?;
    let mut matches = Vec::new();
    for entry in rd {
        let e = entry.map_err(|e| e.to_string())?;
        let fname = e.file_name().to_string_lossy().to_string();
        if !glob_match(pattern, &fname) {
            continue;
        }
        if e.file_type().map_err(|e| e.to_string())?.is_file() {
            ensure_inside(cfg, &e.path())?;
            matches.push(e.file_name().into_string().map_err(|_| "Invalid filename")?);
        }
    }
    matches.sort();
    Ok((src_dir, dest_dir, matches))
}

pub fn run_housekeeping(cfg: &Config, name: &str, expected: Vec<String>) -> Result<HousekeepingResult, String> {
    let mut history = undo_moves().lock().map_err(|_| "Housekeeping history unavailable.")?;
    let (src_dir, dest_dir, matches) = housekeeping_plan(cfg, name)?;
    if matches != expected {
        return Err("Matching files changed. Review housekeeping again.".into());
    }
    let h = cfg.housekeeping.iter().find(|x| x.name == name).ok_or("Rule missing")?;
    let key = format!("{}|{name}", cfg.project.slug);
    let (mut moved, mut skipped, mut plan) = (Vec::new(), Vec::new(), Vec::new());
    for fname in matches {
        plain_filename(&fname)?;
        let src = src_dir.join(&fname);
        let dst = dest_dir.join(&fname);
        ensure_inside(cfg, &src)?;
        ensure_inside(cfg, &dst)?;
        if dst.try_exists().map_err(|e| e.to_string())? {
            skipped.push(format!("{fname} (already in dest)"));
            continue;
        }
        plan.push((src, dst));
        moved.push(fname);
    }
    let ids = if !plan.is_empty() {
        let files = managed::routed::Files::open(cfg)?;
        files.move_items(&plan, None, true, || {
            files.ensure_directory(&dest_dir)?;
            let (_, _, current) = housekeeping_plan(cfg, name)?;
            if current != expected {
                return Err("Matching files changed. Review housekeeping again.".into());
            }
            Ok(())
        })?
    } else { Vec::new() };
    let can_undo = h.undo && !plan.is_empty();
    if !plan.is_empty() {
        history.remove(&key);
    }
    if can_undo {
        let mut undo = Vec::new();
        for ((src, dst), id) in plan.into_iter().zip(ids) {
            let stamp = managed::CopyStamp::inspect(cfg, &dst).map_err(|e| format!(
                "Moved {} to {}. Cannot prepare Undo for {}: {e}",
                moved.join(", "), dest_dir.display(), dst.display()
            ))?;
            undo.push((src, stamp, id));
        }
        history.insert(key, undo);
    }
    drop(history);
    push_notification(
        "housekeeping",
        &format!("{name}: {} moved", moved.len()),
        &cfg.project.name,
    );
    Ok(HousekeepingResult {
        moved,
        skipped,
        can_undo,
    })
}

pub fn undo_housekeeping(cfg: &Config, name: &str) -> Result<HousekeepingResult, String> {
    let key = format!("{}|{name}", cfg.project.slug);
    let mut history = undo_moves().lock().map_err(|_| "Housekeeping history unavailable.")?;
    let moves = history.get(&key).ok_or("Nothing to undo for that housekeeping.")?;
    let mut reverse = Vec::new();
    let mut moved = Vec::new();
    let mut ids = Vec::new();
    for (original, stamp, id) in moves.iter().rev() {
        ids.push(*id);
        stamp.verify(cfg).map_err(|e| format!("Cannot undo {}: {e}", stamp.path.display()))?;
        ensure_inside(cfg, original)?;
        if original.try_exists().map_err(|e| e.to_string())? {
            return Err(format!("{} already exists. Nothing restored. Undo retained.", original.display()));
        }
        reverse.push((stamp.path.clone(), original.clone()));
        moved.push(original.file_name().ok_or("Missing filename.")?.to_string_lossy().into_owned());
    }
    if let Err(error) = managed::routed::Files::open(cfg)?.move_items(&reverse, Some(ids), true, || Ok(())) {
        if error.starts_with("Check move state.") { history.remove(&key); }
        return Err(error);
    }
    history.remove(&key);
    Ok(HousekeepingResult {
        moved,
        skipped: Vec::new(),
        can_undo: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn slugify_and_stamp() {
        assert_eq!(slugify("LoreCodex → dagon"), "lorecodex-dagon");
        assert_eq!(slugify("Git status"), "git-status");
        assert_eq!(slugify("!!!"), "job");
        assert!(valid_stamp("2026-12-29-1122"));
        assert!(!valid_stamp("2026/12/29 1122"));
        assert!(!valid_stamp("x"));
    }
    #[test]
    fn glob_excludes() {
        assert!(glob_match("*.bak-*", "index.md.bak-20261229"));
        assert!(glob_match("*.md", "a.md"));
        assert!(!glob_match("*.md", "a.md.bak"));
        assert!(glob_match("?.md", "a.md"));
    }
    #[test]
    fn utc_label_known_epoch() {
        assert_eq!(utc_label(0), "1970-01-01 00:00 UTC");
        assert_eq!(utc_label(1767000000), "2025-12-29 09:20 UTC");
    }
}
