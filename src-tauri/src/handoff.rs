use super::*;
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::sync::{Mutex, atomic::{AtomicU64, Ordering}};
use std::time::{Duration, Instant};
use tauri::Emitter;

// A renderer may reference only files selected through the picker or dropped on this window.
static DROPS: std::sync::LazyLock<Mutex<HashMap<u64, (Instant, PathBuf)>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));
static NEXT_DROP: AtomicU64 = AtomicU64::new(1);

fn register_attachments(paths: &[PathBuf]) -> Vec<(u64,String)> {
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

    files
}

#[cfg(windows)]
fn browse_attachments() -> Result<Vec<(u64,String)>,String> {
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree,
        CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{FileOpenDialog, IFileOpenDialog, FOS_ALLOWMULTISELECT,
        FOS_FORCEFILESYSTEM, FOS_FILEMUSTEXIST, SIGDN_FILESYSPATH};
    use windows::Win32::Foundation::HWND;
    use std::os::windows::ffi::OsStringExt;
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().map_err(|e| e.to_string())?;
        let result = (|| -> windows::core::Result<Vec<PathBuf>> {
            let picker: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            picker.SetOptions(picker.GetOptions()? | FOS_ALLOWMULTISELECT | FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST)?;
            if let Err(e) = picker.Show(Some(HWND::default())) {
                if e.code().0 as u32 == 0x800704c7 { return Ok(Vec::new()); }
                return Err(e);
            }
            let selected = picker.GetResults()?;
            let mut paths = Vec::new();
            for index in 0..selected.GetCount()? {
                let path = selected.GetItemAt(index)?.GetDisplayName(SIGDN_FILESYSPATH)?;
                paths.push(PathBuf::from(std::ffi::OsString::from_wide(path.as_wide())));
                CoTaskMemFree(Some(path.0.cast()));
            }
            Ok(paths)
        })();
        CoUninitialize();
        result.map(|paths| register_attachments(&paths)).map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub async fn choose_attachments() -> Result<Vec<(u64,String)>,String> {
    #[cfg(windows)]
    { tauri::async_runtime::spawn_blocking(browse_attachments).await.map_err(|e| e.to_string())? }
    #[cfg(not(windows))]
    { Err("Use the browser file input.".into()) }
}

pub fn window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != "main" { return; }
    let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position, .. }) = event else { return };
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
pub struct Brief { title: String, body: String, filename: String, reply_to: Option<String> }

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
            if let Some(source) = &b.reply_to {
                plain_filename(source)?;
                if source.chars().any(char::is_control) || source.contains(':') { return Err("Invalid source name.".into()); }
                let mut found = false;
                for mailbox in ["incoming", "incoming/read"] {
                    let original = shared_dir(&cfg, mailbox)?.join(source);
                    ensure_inside(&cfg, &original)?;
                    if original.symlink_metadata().is_ok_and(|m| m.is_file()) { found = true; break; }
                }
                if !found { return Err("Original missing from Incoming and Read. Your draft has been kept.".into()); }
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
                    if let Some(original) = &b.reply_to {
                        text = format!("# {}\n\nIn reply to: {}\n\n{}\n", b.title.trim(), original, b.body.trim_end());
                    }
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
#[derive(Serialize)]
pub struct MailSummary {
    incoming: usize,
    replies: HashMap<String, Vec<(String, String)>>,
}

// Read only the header. The original is a reference, never an attachment.
#[tauri::command]
pub async fn mail_summary(slug: String) -> Result<MailSummary, String> {
    use std::io::Read;
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = find_config(&slug)?;
        let mut result = MailSummary { incoming: 0, replies: HashMap::new() };
        for folder in ["incoming", "outgoing", "outgoing/read", "approved", "archive"] {
            let dir = shared_dir(&cfg, folder)?;
            if !dir.is_dir() { continue; }
            for entry in fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
                if !entry.file_type().is_ok_and(|ty| ty.is_file()) { continue; }
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.ends_with(".bak") || name.ends_with(".tmp") { continue; }
                if folder == "incoming" { result.incoming += 1; continue; }
                if markdown_file(&name).is_err() || ensure_inside(&cfg, &entry.path()).is_err() { continue; }
                let mut header = Vec::new();
                let Ok(file) = File::open(entry.path()) else { continue };
                if file.take(4096).read_to_end(&mut header).is_err() { continue; }
                let text = String::from_utf8_lossy(&header);
                if let Some(source) = text.lines().nth(2).and_then(|line| line.strip_prefix("In reply to: ")) {
                    if plain_filename(source).is_ok() {
                        result.replies.entry(source.into()).or_default().push((folder.into(), name));
                    }
                }
            }
        }
        for links in result.replies.values_mut() { links.sort_by(|a,b| b.1.cmp(&a.1)); }
        Ok(result)
    }).await.map_err(|e| e.to_string())?
}