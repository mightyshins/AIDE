use crate::config::Config;
use crate::filesystem::{shared_dir, tab_dir, write_with_backup};
use crate::models::Notification;
use crate::services::job_metadata::{epoch_secs, utc_label, COUNTER};
use crate::storage::{data_dir, find_config};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::time::UNIX_EPOCH;

// --- Notifications store (data dir JSON, capped, seed-on-first-run) ---

fn notifications_path() -> PathBuf {
    data_dir().join("notifications.json")
}

pub fn load_notifications() -> Vec<Notification> {
    std::fs::read_to_string(notifications_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}
fn save_notifications(list: &[Notification]) {
    let dir = data_dir();
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(text) = serde_json::to_string_pretty(list) {
        let tmp = dir.join("notifications.json.tmp");
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, notifications_path());
        }
    }
}
static NOTIFICATION_WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn dismiss_notification(id: &str) -> Result<Vec<Notification>, String> {
    let _guard = NOTIFICATION_WRITES
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut list = load_notifications();
    let Some(index) = list.iter().position(|n| n.id == id) else {
        return Ok(list);
    };
    list.remove(index);
    let text = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
    write_with_backup(&notifications_path(), &text)?;
    Ok(list)
}

pub fn clear_notifications() -> Result<(), String> {
    let _guard = NOTIFICATION_WRITES
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let path = notifications_path();
    if !path.exists() {
        return Ok(());
    }
    write_with_backup(&path, "[]")
}

pub fn push_notification(kind: &str, title: &str, body: &str) {
    let _guard = NOTIFICATION_WRITES
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut list = load_notifications();
    let id = format!(
        "n{}-{}",
        epoch_secs(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    list.insert(
        0,
        Notification {
            id,
            kind: kind.into(),
            title: title.into(),
            body: body.into(),
            read: false,
            created_label: utc_label(epoch_secs()),
        },
    );
    list.truncate(100);
    save_notifications(&list);
}
pub fn mark_all_read() -> Vec<Notification> {
    let _guard = NOTIFICATION_WRITES
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut list = load_notifications();
    for n in &mut list {
        n.read = true;
    }
    save_notifications(&list);
    list
}

/// Snapshot watched tabs (watch=true) + shared/incoming, top level.
/// First run seeds silently; later polls notify on new/changed files.
pub fn poll_notifications(cfg: &Config) -> Vec<Notification> {
    static POLL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _poll = POLL.lock().unwrap_or_else(|e| e.into_inner());
    let state_path = data_dir().join("watch-state.json");
    let prev: Option<BTreeMap<String, String>> = std::fs::read_to_string(&state_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok());
    // Keep other projects' snapshot entries; replace only this project's.
    let prefix = format!("{}|", cfg.project.slug);
    let mut snap: BTreeMap<String, String> = prev
        .clone()
        .unwrap_or_default()
        .into_iter()
        .filter(|(k, _)| !k.starts_with(&prefix))
        .collect();
    // An empty folder is still a completed baseline.
    snap.insert(prefix.clone(), String::new());
    let mut labels: BTreeMap<String, String> = BTreeMap::new();
    let scan = |label: &str,
                dir: PathBuf,
                snap: &mut BTreeMap<String, String>,
                labels: &mut BTreeMap<String, String>| {
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for e in rd.flatten() {
                if let Ok(meta) = e.metadata() {
                    if meta.is_file() {
                        let name = e.file_name().to_string_lossy().to_string();
                        let mtime = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| format!("{}.{:09}", d.as_secs(), d.subsec_nanos()))
                            .unwrap_or_default();
                        let key = format!("{}|{label}|{name}", cfg.project.slug);
                        snap.insert(key.clone(), format!("{}:{mtime}", meta.len()));
                        labels.insert(key, format!("{label}: {name}"));
                    }
                }
            }
        }
    };
    for t in cfg.tabs.iter().filter(|t| t.watch) {
        if let Ok(dir) = tab_dir(cfg, t) {
            scan(&t.name, dir, &mut snap, &mut labels);
        }
    }
    {
        if let Ok(dir) = shared_dir(cfg, "incoming") {
            scan("Shared incoming", dir, &mut snap, &mut labels);
        }
    }
    let _ = std::fs::create_dir_all(data_dir());
    if let Ok(text) = serde_json::to_string(&snap) {
        let _ = std::fs::write(&state_path, text);
    }
    // Seed silently on first sight of this project (no flood).
    if let Some(prev) = prev.filter(|p| p.keys().any(|k| k.starts_with(&prefix))) {
        let mut fresh: Vec<String> = Vec::new();
        for (key, val) in &snap {
            // Only this project's keys notify here; other projects keep
            // their snapshot entries untouched by prefix filtering.
            if !labels.contains_key(key) {
                continue;
            }
            match prev.get(key) {
                None => fresh.push(format!(
                    "New in {}",
                    labels.get(key).cloned().unwrap_or_default()
                )),
                // Upgrade second-resolution snapshots without replaying every file.
                Some(old) if old != val && val.split_once('.').map(|v| v.0) != Some(old.as_str()) => fresh.push(format!(
                    "Changed in {}",
                    labels.get(key).cloned().unwrap_or_default()
                )),
                _ => {}
            }
        }
        if fresh.len() > 20 {
            let extra = fresh.len() - 19;
            fresh.truncate(19);
            fresh.push(format!("…and {extra} more file changes"));
        }
        for title in fresh {
            push_notification("file", &title, &cfg.project.name);
        }
    }
    load_notifications()
}

pub(crate) fn notifications_list() -> Vec<Notification> {
    load_notifications()
}
pub(crate) fn notifications_poll(slug: String) -> Result<Vec<Notification>, String> {
    Ok(poll_notifications(&find_config(&slug)?))
}
pub(crate) fn notifications_dismiss(id: String) -> Result<Vec<Notification>, String> {
    dismiss_notification(&id)
}

pub(crate) fn notifications_clear() -> Result<(), String> {
    clear_notifications()
}

pub(crate) fn notifications_mark_read() -> Vec<Notification> {
    mark_all_read()
}
