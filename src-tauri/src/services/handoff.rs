use crate::config::Config;
use crate::filesystem::{
    checked_folder, ensure_inside, exchange_root, plain_filename, shared_dir, subdir_path, tab_dir,
    write_with_backup,
};
use crate::models::Preview;
use crate::services::files::preview_path;
use crate::storage::find_config;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex,
};
use std::time::{Duration, Instant};
use tauri::Emitter;

// A renderer may reference only files selected through the picker or dropped on this window.
static DROPS: std::sync::LazyLock<Mutex<HashMap<u64, (Instant, PathBuf)>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));
static NEXT_DROP: AtomicU64 = AtomicU64::new(1);

fn register_attachments(paths: &[PathBuf]) -> Vec<(u64, String)> {
    let mut files = Vec::new();
    let mut pending = DROPS.lock().unwrap_or_else(|e| e.into_inner());
    pending.retain(|_, (time, _)| time.elapsed() < Duration::from_secs(7200));
    for path in paths {
        let id = NEXT_DROP.fetch_add(1, Ordering::Relaxed);
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        pending.insert(id, (Instant::now(), path.clone()));
        files.push((id, name));
    }
    drop(pending);

    files
}

pub(crate) async fn choose_attachments() -> Result<Vec<(u64, String)>, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(|| {
            crate::platform::browse_attachments().map(|paths| register_attachments(&paths))
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        Err("Use the browser file input.".into())
    }
}

pub fn window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != "main" {
        return;
    }
    let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop {
        paths, position, ..
    }) = event
    else {
        return;
    };
    let files = register_attachments(paths);
    let _ = window.emit("handoff-drop", (position.x, position.y, files));
}

#[derive(Deserialize)]
pub struct Attachment {
    name: String,
    token: Option<u64>,
    bytes: Option<Vec<u8>>,
    tab: Option<String>,
    source: Option<String>,
    subdir: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Brief {
    title: String,
    body: String,
    filename: String,
    reply_to: Option<String>,
}

fn destination(dir: &Path, name: &str, cfg: &Config) -> Result<PathBuf, String> {
    plain_filename(name)?;
    if name.contains(']')
        || name.trim().is_empty()
        || name.ends_with('.')
        || name.ends_with(' ')
        || name.contains(':')
        || name.chars().any(char::is_control)
    {
        return Err(format!("Invalid filename: {name}"));
    }
    let path = dir.join(name);
    ensure_inside(cfg, &path)?;
    if path.try_exists().map_err(|e| e.to_string())? {
        return Err(format!("{name} already exists. Choose another name."));
    }
    Ok(path)
}

fn source_file(item: &Attachment, cfg: &Config) -> Result<File, String> {
    let path = if let Some(id) = item.token {
        let pending = DROPS.lock().map_err(|e| e.to_string())?;
        pending
            .get(&id)
            .filter(|(t, _)| t.elapsed() < Duration::from_secs(7200))
            .ok_or("Drop expired. Please drop the file again.")?
            .1
            .clone()
    } else {
        let tab = cfg
            .tabs
            .iter()
            .find(|t| Some(&t.name) == item.tab.as_ref())
            .ok_or("Unknown tab.")?;
        let name = item.source.as_deref().ok_or("Missing file name.")?;
        plain_filename(name)?;
        let base = tab_dir(cfg, tab)?;
        let path = subdir_path(&base, item.subdir.as_deref().unwrap_or(""))?.join(name);
        ensure_inside(cfg, &path)?;
        path
    };
    if !fs::symlink_metadata(&path)
        .map_err(|e| e.to_string())?
        .is_file()
    {
        return Err("Drop regular files only. Folders and shortcuts are unsupported.".into());
    }
    File::open(path).map_err(|e| e.to_string())
}

// Only the last successful Files drop is undoable. Keep paths in Rust.
struct CopyReceipt {
    slug: String,
    tab: String,
    subdir: String,
    id: u64,
    files: Vec<(PathBuf, u64, std::time::SystemTime)>,
}
static LAST_COPY: Mutex<Option<CopyReceipt>> = Mutex::new(None);

fn writable_folder(cfg: &Config, tab: &str, subdir: &str) -> Result<PathBuf, String> {
    let t = cfg.tabs.iter().find(|t| t.name == tab).ok_or("Unknown folder.")?;
    if t.readonly { return Err(format!("{tab} is read-only.")); }
    let dir = subdir_path(&tab_dir(cfg, t)?, subdir)?;
    ensure_inside(cfg, &dir)?;
    if !dir.is_dir() { return Err("Destination folder is missing.".into()); }
    Ok(dir)
}

pub(crate) fn undo_tab_copy(slug: String, id: u64) -> Result<(), String> {
    let cfg = find_config(&slug)?;
    let mut last = LAST_COPY.lock().map_err(|_| "Copy busy")?;
    let receipt = last.as_mut().filter(|r| r.slug == slug && r.id == id).ok_or("Copy Undo expired.")?;
    let dir = writable_folder(&cfg, &receipt.tab, &receipt.subdir)?;
    let trash = crate::filesystem::bucket_dir(&slug, "trash")?;
    fs::create_dir_all(&trash).map_err(|e| e.to_string())?;
    for (path, len, time) in &receipt.files {
        ensure_inside(&cfg, path)?;
        let meta = path.symlink_metadata().map_err(|e| e.to_string())?;
        if path.parent() != Some(dir.as_path()) || !meta.is_file() || meta.len() != *len
            || meta.modified().ok() != Some(*time) {
            return Err("A copied file changed. Undo stopped.".into());
        }
    }
    while let Some((path, _, _)) = receipt.files.last() {
        ensure_inside(&cfg, path)?;
        let name = path.file_name().ok_or("Missing filename")?.to_string_lossy();
        let stored = trash.join(format!("{}-{id}-{name}", crate::services::job_metadata::epoch_secs()));
        crate::filesystem::move_path(path, &stored)?;
        receipt.files.pop();
    }
    *last = None;
    Ok(())
}

pub(crate) async fn create_outgoing(
    slug: String, brief: Option<Brief>, attachments: Vec<Attachment>,
) -> Result<(), String> {
    copy_batch(slug, brief, attachments, None).await.map(|_| ())
}

pub(crate) async fn copy_to_tab(
    slug: String, tab: String, subdir: String, attachments: Vec<Attachment>,
) -> Result<u64, String> {
    if attachments.iter().any(|a| a.token.is_none() || a.bytes.is_some()) {
        return Err("Choose dropped files only.".into());
    }
    copy_batch(slug, None, attachments, Some((tab, subdir))).await
}

async fn copy_batch(
    slug: String,
    brief: Option<Brief>,
    attachments: Vec<Attachment>,
    folder: Option<(String, String)>,
) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = find_config(&slug)?;
        let dir = match &folder {
            Some((tab, subdir)) => writable_folder(&cfg, tab, subdir)?,
            None => checked_folder(&cfg, Path::new(&exchange_root(&cfg)), "outgoing", true)?,
        };
        let mut verified = Vec::new();
        let mut outputs = Vec::new();
        for item in &attachments {
            outputs.push(destination(&dir, &item.name, &cfg)?);
        }
        if let Some(b) = &brief {
            if b.title.trim().is_empty() || b.body.trim().is_empty() || !b.filename.ends_with(".md")
            {
                return Err("Enter a title and Markdown.".to_string());
            }
            if let Some(source) = &b.reply_to {
                plain_filename(source)?;
                if source.chars().any(char::is_control) || source.contains(':') {
                    return Err("Invalid source name.".into());
                }
                let mut found = false;
                for mailbox in ["incoming", "incoming/read"] {
                    let original = shared_dir(&cfg, mailbox)?.join(source);
                    ensure_inside(&cfg, &original)?;
                    if original.symlink_metadata().is_ok_and(|m| m.is_file()) {
                        found = true;
                        break;
                    }
                }
                if !found {
                    return Err(
                        "Original missing from Incoming and Read. Your draft has been kept.".into(),
                    );
                }
            }
            outputs.push(destination(&dir, &b.filename, &cfg)?);
        }
        if outputs.is_empty() {
            return Err("Choose files to copy.".into());
        }
        let mut created = Vec::new();
        let result = (|| -> Result<(), String> {
            for (index, path) in outputs.iter().enumerate() {
                ensure_inside(&cfg, path)?;
                let mut out = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(path)
                    .map_err(|e| format!("Cannot create {}: {e}", path.display()))?;
                created.push(path.clone());
                if let Some(item) = attachments.get(index) {
                    if let Some(data) = &item.bytes {
                        out.write_all(data).map_err(|e| e.to_string())?;
                    } else {
                        let mut file = source_file(item, &cfg)?;
                        let expected = file.metadata().map_err(|e| e.to_string())?.len();
                        let copied = std::io::copy(&mut file, &mut out).map_err(|e| e.to_string())?;
                        if copied != expected {
                            return Err(format!("{} changed during copy. Try again.", item.name));
                        }
                    }
                } else if let Some(b) = &brief {
                    let mut text = format!("# {}\n\n{}\n", b.title.trim(), b.body.trim_end());
                    if let Some(original) = &b.reply_to {
                        text = format!(
                            "# {}\n\nIn reply to: {}\n\n{}\n",
                            b.title.trim(),
                            original,
                            b.body.trim_end()
                        );
                    }
                    if !attachments.is_empty() {
                        text.push_str("\n## Attachments\n");
                        for item in &attachments {
                            text.push_str(&format!("SEE:[{}]\n", item.name));
                        }
                    }
                    out.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
                }
                out.sync_all().map_err(|e| e.to_string())?;
                if folder.is_some() {
                    ensure_inside(&cfg, path)?;
                    let length = out.metadata().map_err(|e| e.to_string())?.len();
                    drop(out); // Windows finalizes modification time on close.
                    let meta = path.symlink_metadata().map_err(|e| e.to_string())?;
                    if !meta.is_file() || meta.len() != length {
                        return Err("Copy verification failed.".into());
                    }
                    verified.push((path.clone(), meta.len(), meta.modified().map_err(|e| e.to_string())?));
                }
            }
            Ok(())
        })();
        if let Err(error) = result {
            let mut remaining = Vec::new();
            for path in created {
                if ensure_inside(&cfg, &path).is_err() || fs::remove_file(&path).is_err() {
                    remaining.push(path.display().to_string());
                }
            }
            if !remaining.is_empty() {
                return Err(format!(
                    "{error}. Check partial copies: {}",
                    remaining.join(", ")
                ));
            }
            return Err(error);
        }
        let mut pending = DROPS.lock().unwrap_or_else(|e| e.into_inner());
        for item in attachments {
            if let Some(id) = item.token {
                pending.remove(&id);
            }
        }
        drop(pending);
        if let Some((tab, subdir)) = folder {
            let id = NEXT_DROP.fetch_add(1, Ordering::Relaxed);
            *LAST_COPY.lock().unwrap_or_else(|e| e.into_inner()) =
                Some(CopyReceipt { slug, tab, subdir, id, files: verified });
            Ok(id)
        } else {
            Ok(0)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
fn markdown_file(name: &str) -> Result<(), String> {
    plain_filename(name)?;
    let lower = name.to_ascii_lowercase();
    if !lower.ends_with(".md") && !lower.ends_with(".markdown") {
        return Err("Select a Markdown brief.".into());
    }
    Ok(())
}

pub(crate) fn attach_outgoing(
    slug: String,
    name: String,
    expected: String,
    attachments: Vec<Attachment>,
) -> Result<Preview, String> {
    let cfg = find_config(&slug)?;
    markdown_file(&name)?;
    let dir = shared_dir(&cfg, "outgoing")?;
    let path = dir.join(&name);
    ensure_inside(&cfg, &path)?;
    if !path
        .symlink_metadata()
        .map_err(|e| e.to_string())?
        .is_file()
        || attachments.is_empty()
    {
        return Err("Choose a regular Markdown file and attachments.".into());
    }
    let current = preview_path(&cfg, &path, false)?;
    if !current.editable
        || current.text != expected
        || fs::read_to_string(&path).map_err(|e| e.to_string())? != expected
    {
        return Err("Reopen the saved Markdown before attaching files.".into());
    }
    let mut text = expected.clone();
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    if !text.ends_with('\n') {
        text.push_str(newline);
    }
    let mut created = Vec::new();
    let result = (|| -> Result<(), String> {
        for item in attachments {
            let dest = destination(&dir, &item.name, &cfg)?;
            let data = item.bytes.ok_or("Choose files with the file picker.")?;
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&dest)
                .map_err(|e| format!("Cannot copy {}: {e}", item.name))?;
            created.push(dest);
            file.write_all(&data)
                .and_then(|_| file.sync_all())
                .map_err(|e| e.to_string())?;
            text.push_str(&format!("SEE:[{}]{newline}", item.name));
        }
        if fs::read_to_string(&path).map_err(|e| e.to_string())? != expected {
            return Err("Brief changed. Reopen it and try again.".into());
        }
        write_with_backup(&path, &text)
    })();
    if let Err(e) = result {
        for dest in created {
            if ensure_inside(&cfg, &dest).is_ok() {
                let _ = fs::remove_file(dest);
            }
        }
        return Err(e);
    }
    preview_path(&cfg, &path, false)
}

pub(crate) fn handoff_references(
    slug: String,
    folder: String,
    name: String,
) -> Result<Vec<String>, String> {
    let cfg = find_config(&slug)?;
    markdown_file(&name)?;
    let dir = shared_dir(&cfg, &folder)?;
    let brief = dir.join(&name);
    ensure_inside(&cfg, &brief)?;
    let text = fs::read_to_string(brief).map_err(|e| e.to_string())?;
    let mut names = Vec::new();
    let mut fenced = false;
    let mut legacy = false;
    for line in text.lines() {
        if line.starts_with("```") {
            fenced = !fenced;
            continue;
        }
        if fenced {
            continue;
        }
        if line.starts_with('#') {
            legacy = line.trim() == "## Attachments";
        }
        let target = line
            .trim()
            .strip_prefix("SEE:[")
            .and_then(|s| s.strip_suffix(']'))
            .or_else(|| {
                if legacy {
                    line.strip_prefix("- ")
                } else {
                    None
                }
            });
        if let Some(file) = target {
            plain_filename(file)?;
            if file.eq_ignore_ascii_case(&name)
                || file.contains(':')
                || file.chars().any(char::is_control)
            {
                return Err(format!("Invalid attachment reference: {file}"));
            }
            if !names.iter().any(|n: &String| n.eq_ignore_ascii_case(file)) {
                names.push(file.to_owned());
            }
        }
    }
    Ok(names)
}
#[derive(Serialize)]
pub struct MailSummary {
    incoming: usize,
    replies: HashMap<String, Vec<(String, String)>>,
}

// Read only the header. The original is a reference, never an attachment.
pub(crate) async fn mail_summary(slug: String) -> Result<MailSummary, String> {
    use std::io::Read;
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = find_config(&slug)?;
        let mut result = MailSummary {
            incoming: 0,
            replies: HashMap::new(),
        };
        for folder in [
            "incoming",
            "outgoing",
            "outgoing/read",
            "approved",
            "archive",
        ] {
            let dir = shared_dir(&cfg, folder)?;
            if !dir.is_dir() {
                continue;
            }
            for entry in fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
                if !entry.file_type().is_ok_and(|ty| ty.is_file()) {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.ends_with(".bak") || name.ends_with(".tmp") {
                    continue;
                }
                if folder == "incoming" {
                    result.incoming += 1;
                    continue;
                }
                if markdown_file(&name).is_err() || ensure_inside(&cfg, &entry.path()).is_err() {
                    continue;
                }
                let mut header = Vec::new();
                let Ok(file) = File::open(entry.path()) else {
                    continue;
                };
                if file.take(4096).read_to_end(&mut header).is_err() {
                    continue;
                }
                let text = String::from_utf8_lossy(&header);
                if let Some(source) = text
                    .lines()
                    .nth(2)
                    .and_then(|line| line.strip_prefix("In reply to: "))
                {
                    if plain_filename(source).is_ok() {
                        result
                            .replies
                            .entry(source.into())
                            .or_default()
                            .push((folder.into(), name));
                    }
                }
            }
        }
        for links in result.replies.values_mut() {
            links.sort_by(|a, b| b.1.cmp(&a.1));
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}
