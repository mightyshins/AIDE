//! M5: actions (argv-only jobs with human log names), deploy
//! (dry-run-first, newer-only, scp via system ssh key), housekeeping
//! move_glob with undo, and notifications (watched tabs + job finish,
//! seed-on-first-run). No shell anywhere; no credential handling —
//! ssh/scp use the key path from config with BatchMode, so a missing
//! key/alias fails fast in the log instead of prompting.

use crate::config::{is_shell_program, parse_deploy_target, Config};
use crate::filesystem::{ensure_inside, managed, plain_filename};
use crate::models::{HousekeepingResult, JobInfo};
use crate::notifications::push_notification;
use crate::services::job_metadata::{epoch_secs, utc_label, COUNTER};
use crate::storage::data_dir;
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, UNIX_EPOCH};

static JOBS: Mutex<Vec<JobInfo>> = Mutex::new(Vec::new());
use super::deploy_plan::{self, Binding, Entry};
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
    slug: &str,
    label: &str,
    stamp: Option<String>,
    notify_done: bool,
    work: F,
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
    append_log(
        &path,
        &format!("{label} · started {}", utc_label(epoch_secs())),
    );
    let job = JobInfo {
        id: format!("j{}", COUNTER.fetch_add(1, Ordering::Relaxed)),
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

// --- Deploy: dry-run plan (ssh find listing) -> confirm -> scp newer ---

fn ssh_opts(key: &Option<String>) -> Vec<String> {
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

fn capture(argv: &[String]) -> (bool, String, String) {
    match Command::new(&argv[0]).args(&argv[1..]).output() {
        Ok(o) => (
            o.status.success(),
            String::from_utf8_lossy(&o.stdout).to_string(),
            String::from_utf8_lossy(&o.stderr).to_string(),
        ),
        Err(e) => (
            false,
            String::new(),
            format!("spawn failed ({}): {e}", argv[0]),
        ),
    }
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

fn walk_source(dir: &Path, exclude: &[String]) -> Result<Vec<(String, PathBuf, f64)>, String> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let rd = std::fs::read_dir(&d).map_err(|e| format!("Cannot list {}: {e}", d.display()))?;
        for e in rd.flatten() {
            let path = e.path();
            let ft = match e.file_type() {
                Ok(f) => f,
                Err(_) => continue,
            };
            if ft.is_symlink() {
                continue;
            }
            let rel = path
                .strip_prefix(dir)
                .unwrap_or(&path)
                .to_string_lossy()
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
            let mtime = e
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs_f64())
                .unwrap_or(0.0);
            out.push((rel, path, mtime));
            if out.len() > 10000 {
                return Err("Source over 10,000 files — refusing.".into());
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

fn deploy_source(cfg: &Config, source: &str) -> Result<PathBuf, String> {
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
    let deploy = cfg
        .deploy
        .iter()
        .find(|d| d.name == name)
        .ok_or_else(|| format!("No deploy named {name}"))?
        .clone();
    let (host, remote) = parse_deploy_target(&deploy.target)?;
    let source = deploy_source(cfg, &deploy.source)?;
    let slot = deploy_plan::begin((cfg.project.slug.clone(), name.to_owned()))?;
    let binding = Binding::new(&source, &deploy)?;
    let config = cfg.clone();
    spawn_job(
        &cfg.project.slug,
        &format!("{name} (dry-run)"),
        stamp,
        true,
        move |log| {
            let local = match walk_source(&source, &deploy.exclude) {
                Ok(v) => v,
                Err(e) => return (false, e),
            };
            append_log(
                log,
                &format!(
                    "source {} · {} local files (excludes {:?})",
                    source.display(),
                    local.len(),
                    deploy.exclude
                ),
            );
            let mut argv = vec!["ssh".to_string()];
            argv.extend(ssh_opts(&deploy.ssh_key));
            argv.push(host.clone());
            argv.push(format!(
                "find '{remote}' -type f -printf '%P\\t%T@\\t%s\\n'"
            ));
            append_log(log, &format!("$ ssh {host} find {remote} …"));
            let (ok, stdout, stderr) = capture(&argv);
            let mut remote_files: HashMap<String, f64> = HashMap::new();
            if ok {
                for line in stdout.lines() {
                    let parts: Vec<&str> = line.split('\t').collect();
                    if parts.len() >= 2 {
                        if let Ok(m) = parts[1].parse::<f64>() {
                            remote_files.insert(parts[0].to_string(), m);
                        }
                    }
                }
            } else if stderr.contains("No such file") {
                append_log(log, "remote dir does not exist yet — everything is new.");
            } else {
                append_log(log, &format!("ssh failed: {}", stderr.trim()));
                return (
                    false,
                    "ssh listing failed — check alias/key in config".into(),
                );
            }
            append_log(log, &format!("remote {} files", remote_files.len()));
            let mut plan = Vec::new();
            for (rel, path, mtime) in &local {
                let newer = match remote_files.get(rel) {
                    None => true,
                    Some(r) => *mtime > r + 1.0,
                };
                if newer {
                    match Entry::capture(&config, rel.clone(), path.clone()) {
                        Ok(entry) => plan.push(entry),
                        Err(e) => return (false, e),
                    }
                }
            }
            for entry in &plan {
                append_log(log, &format!("  newer: {}", entry.rel));
            }
            append_log(
                log,
                &format!(
                    "plan: {} of {} files newer — nothing sent (dry-run)",
                    plan.len(),
                    local.len()
                ),
            );
            let count = plan.len();
            if let Err(e) = slot.publish(binding, plan) {
                return (false, e);
            }
            (true, format!("{count} files newer"))
        },
    )
}

pub fn deploy_run(cfg: &Config, name: &str, stamp: Option<String>) -> Result<JobInfo, String> {
    let deploy = cfg
        .deploy
        .iter()
        .find(|d| d.name == name)
        .ok_or_else(|| format!("No deploy named {name}"))?
        .clone();
    let (host, remote) = parse_deploy_target(&deploy.target)?;
    let source = deploy_source(cfg, &deploy.source)?;
    let key = (cfg.project.slug.clone(), name.to_owned());
    let plan = deploy_plan::take(&key, Binding::new(&source, &deploy)?)?;
    let config = cfg.clone();
    spawn_job(&cfg.project.slug, name, stamp, true, move |log| {
        if plan.is_empty() {
            append_log(log, "plan empty — remote already up to date.");
            return (true, "0 files sent (up to date)".into());
        }
        // Create remote dirs first (single-quoted, ' escaped).
        let mut dirs: Vec<String> = vec![remote.clone()];
        for entry in &plan {
            if let Err(e) = entry.verify(&config) {
                return (false, e);
            }
            let rel = &entry.rel;
            if let Some((dir, _)) = rel.rsplit_once('/') {
                let d = format!("{remote}/{dir}");
                if !dirs.contains(&d) {
                    dirs.push(d);
                }
            }
        }
        let quoted: Vec<String> = dirs
            .iter()
            .map(|d| format!("'{}'", d.replace('\'', "'\\''")))
            .collect();
        let mut argv = vec!["ssh".to_string()];
        argv.extend(ssh_opts(&deploy.ssh_key));
        argv.push(host.clone());
        argv.push(format!("mkdir -p {}", quoted.join(" ")));
        let (ok, _o, stderr) = capture(&argv);
        if !ok {
            append_log(log, &format!("remote mkdir failed: {}", stderr.trim()));
            return (false, "remote mkdir failed".into());
        }
        let (mut sent, mut failed) = (0usize, 0usize);
        for entry in &plan {
            let rel = &entry.rel;
            if rel.contains(['\'', '\n']) {
                append_log(log, &format!("skip (unsafe name): {rel}"));
                failed += 1;
                continue;
            }
            if let Err(e) = entry.verify(&config) {
                return (false, format!("{sent} sent, {failed} failed. {e}"));
            }
            let local = &entry.path;
            let mut argv = vec!["scp".to_string(), "-p".into()];
            argv.extend(ssh_opts(&deploy.ssh_key));
            argv.push(local.display().to_string());
            argv.push(format!("{host}:{remote}/{rel}"));
            let (ok, _o, stderr) = capture(&argv);
            if ok {
                sent += 1;
                append_log(log, &format!("sent {rel}"));
            } else {
                failed += 1;
                append_log(log, &format!("FAILED {rel}: {}", stderr.trim()));
            }
        }
        (failed == 0, format!("{sent} sent, {failed} failed"))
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
