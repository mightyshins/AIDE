use super::*;
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::sync::{Mutex, atomic::{AtomicU64, Ordering}};
use std::time::{Duration, Instant};
use tauri::Emitter;

// A renderer may reference only files actually dropped on this window.
static DROPS: std::sync::LazyLock<Mutex<HashMap<u64, (Instant, PathBuf)>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));
static NEXT_DROP: AtomicU64 = AtomicU64::new(1);

pub fn window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != "main" { return; }
    let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position, .. }) = event else { return };
    let mut files = Vec::new();
    let mut pending = DROPS.lock().unwrap_or_else(|e| e.into_inner());
    pending.retain(|_, (time, _)| time.elapsed() < Duration::from_secs(7200));
    for path in paths {
        let id = NEXT_DROP.fetch_add(1, Ordering::Relaxed);
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        pending.insert(id, (Instant::now(), path.clone()));
        files.push((id, name));
    }
    drop(pending);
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
pub struct Brief { title: String, body: String, filename: String }

fn destination(dir: &Path, name: &str, cfg: &Config) -> Result<PathBuf, String> {
    plain_filename(name)?;
    if name.contains(']') || name.trim().is_empty() || name.ends_with('.') || name.ends_with(' ') || name.contains(':') || name.chars().any(char::is_control) {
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
        pending.get(&id).filter(|(t, _)| t.elapsed() < Duration::from_secs(7200))
            .ok_or("Drop expired. Please drop the file again.")?.1.clone()
    } else {
        let tab = cfg.tabs.iter().find(|t| Some(&t.name) == item.tab.as_ref()).ok_or("Unknown tab.")?;
        let name = item.source.as_deref().ok_or("Missing file name.")?;
        plain_filename(name)?;
        let base = tab_dir(cfg, tab)?;
        let path = subdir_path(&base, item.subdir.as_deref().unwrap_or(""))?.join(name);
        ensure_inside(cfg, &path)?;
        path
    };
    if !fs::symlink_metadata(&path).map_err(|e| e.to_string())?.is_file() {
        return Err("Drop regular files only. Folders and shortcuts are unsupported.".into());
    }
    File::open(path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_outgoing(slug: String, brief: Option<Brief>, attachments: Vec<Attachment>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = find_config(&slug)?;
        let dir = checked_folder(&cfg, Path::new(&exchange_root(&cfg)), "outgoing", true)?;
        let mut outputs = Vec::new();
        for item in &attachments {
            outputs.push(destination(&dir, &item.name, &cfg)?);
        }
        if let Some(b) = &brief {
            if b.title.trim().is_empty() || b.body.trim().is_empty() || !b.filename.ends_with(".md") {
                return Err("Enter a title and Markdown.".to_string());
            }
            outputs.push(destination(&dir, &b.filename, &cfg)?);
        }
        if outputs.is_empty() { return Err("Choose files to copy.".into()); }
        let mut created = Vec::new();
        let result = (|| -> Result<(), String> {
            for (index, path) in outputs.iter().enumerate() {
                ensure_inside(&cfg, path)?;
                let mut out = OpenOptions::new().write(true).create_new(true).open(path)
                    .map_err(|e| format!("Cannot create {}: {e}", path.display()))?;
                created.push(path.clone());
                if let Some(item) = attachments.get(index) {
                    if let Some(data) = &item.bytes {
                        out.write_all(data).map_err(|e| e.to_string())?;
                    } else {
                        let mut file = source_file(item, &cfg)?;
                        std::io::copy(&mut file, &mut out).map_err(|e| e.to_string())?;
                    }
                } else if let Some(b) = &brief {
                    let mut text = format!("# {}\n\n{}\n", b.title.trim(), b.body.trim_end());
                    if !attachments.is_empty() {
                        text.push_str("\n## Attachments\n");
                        for item in &attachments { text.push_str(&format!("SEE:[{}]\n", item.name)); }
                    }
                    out.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
                }
                out.sync_all().map_err(|e| e.to_string())?;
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
            if !remaining.is_empty() { return Err(format!("{error}. Check partial copies: {}", remaining.join(", "))); }
            return Err(error);
        }
        let mut pending = DROPS.lock().unwrap_or_else(|e| e.into_inner());
        for item in attachments { if let Some(id) = item.token { pending.remove(&id); } }
        Ok(())
    }).await.map_err(|e| e.to_string())?
}
fn markdown_file(name: &str) -> Result<(), String> {
    plain_filename(name)?;
    let lower = name.to_ascii_lowercase();
    if !lower.ends_with(".md") && !lower.ends_with(".markdown") {
        return Err("Select a Markdown brief.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn attach_outgoing(slug: String, name: String, expected: String, attachments: Vec<Attachment>)
    -> Result<Preview, String> {
    let cfg = find_config(&slug)?;
    markdown_file(&name)?;
    let dir = shared_dir(&cfg, "outgoing")?;
    let path = dir.join(&name);
    ensure_inside(&cfg, &path)?;
    if !path.symlink_metadata().map_err(|e| e.to_string())?.is_file() || attachments.is_empty() {
        return Err("Choose a regular Markdown file and attachments.".into());
    }
    let current = preview_path(&cfg, &path, false)?;
    if !current.editable || current.text != expected || fs::read_to_string(&path).map_err(|e| e.to_string())? != expected {
        return Err("Reopen the saved Markdown before attaching files.".into());
    }
    let mut text = expected.clone();
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    if !text.ends_with('\n') { text.push_str(newline); }
    let mut created = Vec::new();
    let result = (|| -> Result<(), String> {
        for item in attachments {
            let dest = destination(&dir, &item.name, &cfg)?;
            let data = item.bytes.ok_or("Choose files with the file picker.")?;
            let mut file = OpenOptions::new().write(true).create_new(true).open(&dest)
                .map_err(|e| format!("Cannot copy {}: {e}", item.name))?;
            created.push(dest);
            file.write_all(&data).and_then(|_| file.sync_all()).map_err(|e| e.to_string())?;
            text.push_str(&format!("SEE:[{}]{newline}", item.name));
        }
        if fs::read_to_string(&path).map_err(|e| e.to_string())? != expected {
            return Err("Brief changed. Reopen it and try again.".into());
        }
        write_with_backup(&path, &text)
    })();
    if let Err(e) = result {
        for dest in created {
            if ensure_inside(&cfg, &dest).is_ok() { let _ = fs::remove_file(dest); }
        }
        return Err(e);
    }
    preview_path(&cfg, &path, false)
}

#[tauri::command]
pub fn handoff_references(slug: String, folder: String, name: String) -> Result<Vec<String>, String> {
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
        if line.starts_with("```") { fenced = !fenced; continue; }
        if fenced { continue; }
        if line.starts_with('#') { legacy = line.trim() == "## Attachments"; }
        let target = line.trim().strip_prefix("SEE:[").and_then(|s| s.strip_suffix(']'))
            .or_else(|| if legacy { line.strip_prefix("- ") } else { None });
        if let Some(file) = target {
            plain_filename(file)?;
            if file.eq_ignore_ascii_case(&name) || file.contains(':') || file.chars().any(char::is_control) {
                return Err(format!("Invalid attachment reference: {file}"));
            }
            if !names.iter().any(|n: &String| n.eq_ignore_ascii_case(file)) { names.push(file.to_owned()); }
        }
    }
    Ok(names)
}