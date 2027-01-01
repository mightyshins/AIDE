use crate::config::Config;
use crate::filesystem::{
    bucket_dir, checked_folder, ensure_inside, exchange_root, move_path, plain_filename,
    resolve_file, resolve_file_sub, shared_dir, subdir_path, tab_dir, write_with_backup,
};
use crate::models::{FileEntry, Preview, StoredInfo};
use crate::services::handoff;
use crate::storage::find_config;
use std::path::Path;

fn list_dir(dir: &Path) -> Result<Vec<FileEntry>, String> {
    let rd = std::fs::read_dir(dir).map_err(|e| format!("Cannot list {}: {e}", dir.display()))?;
    let mut out: Vec<FileEntry> = Vec::new();
    for e in rd.flatten() {
        let meta = e.metadata().ok();
        out.push(FileEntry {
            modified: meta.as_ref().and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| crate::services::job_metadata::utc_label(d.as_secs())),
            name: e.file_name().to_string_lossy().into(),
            is_dir: meta.as_ref().map(|m| m.is_dir()).unwrap_or(false),
            size: meta.as_ref().map(|m| m.len()).unwrap_or(0),
        });
        if out.len() >= 500 {
            break;
        }
    }
    out.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

pub(crate) fn image_mime(name: &str) -> Option<&'static str> {
    match name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_lowercase()
        .as_str()
    {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}
pub(crate) fn base64_encode(bytes: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for c in bytes.chunks(3) {
        let b = [c[0], *c.get(1).unwrap_or(&0), *c.get(2).unwrap_or(&0)];
        out.push(T[(b[0] >> 2) as usize] as char);
        out.push(T[(((b[0] & 3) << 4) | (b[1] >> 4)) as usize] as char);
        out.push(if c.len() > 1 {
            T[(((b[1] & 15) << 2) | (b[2] >> 6)) as usize] as char
        } else {
            '='
        });
        out.push(if c.len() > 2 {
            T[(b[2] & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}
pub(crate) fn preview_path(cfg: &Config, path: &Path, readonly: bool) -> Result<Preview, String> {
    ensure_inside(cfg, path)?;
    let title: String = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into();
    let full = path.display().to_string();
    let meta = std::fs::metadata(path).map_err(|e| format!("Cannot read {title}: {e}"))?;
    if meta.is_dir() {
        return Ok(Preview {
            title,
            text: String::new(),
            path: full,
            editable: false,
            note: "Folder — click to open.".into(),
            image: None,
        });
    }
    if let Some(mime) = image_mime(&title) {
        if meta.len() > 8_000_000 {
            return Ok(Preview {
                title,
                text: String::new(),
                path: full,
                editable: false,
                image: None,
                note: format!(
                    "Image too large to preview ({} bytes, cap 8 MB).",
                    meta.len()
                ),
            });
        }
        let bytes = std::fs::read(path).map_err(|e| format!("Cannot read {title}: {e}"))?;
        return Ok(Preview {
            title,
            text: String::new(),
            path: full,
            editable: false,
            note: String::new(),
            image: Some(format!("data:{mime};base64,{}", base64_encode(&bytes))),
        });
    }
    if meta.len() > 2_000_000 {
        return Ok(Preview {
            title,
            text: String::new(),
            path: full,
            editable: false,
            note: format!("Too large to preview ({} bytes).", meta.len()),
            image: None,
        });
    }
    let bytes = std::fs::read(path).map_err(|e| format!("Cannot read {title}: {e}"))?;
    match String::from_utf8(bytes) {
        Ok(s) => {
            let truncated = s.chars().count() > 20000;
            Ok(Preview {
                title,
                text: s.chars().take(20000).collect(),
                path: full,
                editable: !readonly && !truncated,
                note: if truncated {
                    "Preview truncated at 20,000 chars — edit disabled.".into()
                } else {
                    String::new()
                },
                image: None,
            })
        }
        Err(_) => Ok(Preview {
            title,
            text: String::new(),
            path: full,
            editable: false,
            note: "Binary file — no text preview.".into(),
            image: None,
        }),
    }
}

pub(crate) fn list_tab_files(
    slug: String,
    tab: String,
    subdir: Option<String>,
) -> Result<Vec<FileEntry>, String> {
    let cfg = find_config(&slug)?;
    let t = cfg
        .tabs
        .iter()
        .find(|t| t.name == tab)
        .ok_or_else(|| format!("No tab named {tab}"))?;
    let dir = subdir_path(&tab_dir(&cfg, t)?, subdir.as_deref().unwrap_or(""))?;
    ensure_inside(&cfg, &dir)?;
    list_dir(&dir)
}

pub(crate) fn preview_tab_file(
    slug: String,
    tab: String,
    name: String,
    subdir: Option<String>,
) -> Result<Preview, String> {
    plain_filename(&name)?;
    let cfg = find_config(&slug)?;
    let t = cfg
        .tabs
        .iter()
        .find(|t| t.name == tab)
        .ok_or_else(|| format!("No tab named {tab}"))?;
    let dir = subdir_path(&tab_dir(&cfg, t)?, subdir.as_deref().unwrap_or(""))?;
    preview_path(&cfg, &dir.join(&name), t.readonly)
}

pub(crate) fn list_shared(slug: String, folder: String) -> Result<Vec<FileEntry>, String> {
    let cfg = find_config(&slug)?;
    let dir = shared_dir(&cfg, &folder)?;
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut entries = list_dir(&dir)?;
    entries.retain(|e| !e.is_dir);
    Ok(entries)
}

pub(crate) fn preview_shared_file(
    slug: String,
    folder: String,
    name: String,
) -> Result<Preview, String> {
    plain_filename(&name)?;
    let cfg = find_config(&slug)?;
    preview_path(&cfg, &shared_dir(&cfg, &folder)?.join(&name), false)
}

/// Move within shared folders. UI confirms first; never overwrites.
pub(crate) fn move_shared(
    slug: String,
    folder: String,
    name: String,
    dest: String,
    attachments: Option<Vec<String>>,
) -> Result<Vec<FileEntry>, String> {
    static MAIL_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = MAIL_LOCK
        .lock()
        .map_err(|_| "Restart AIDE to move files.")?;
    if folder == dest {
        return Err("Already in that folder.".into());
    }
    let cfg = find_config(&slug)?;
    let source = shared_dir(&cfg, &folder)?;
    shared_dir(&cfg, &dest)?;
    let target = checked_folder(&cfg, Path::new(&exchange_root(&cfg)), &dest, true)?;
    let mut names = attachments.unwrap_or_default();
    if !names.is_empty() {
        let mailbox = folder.strip_suffix("/read").unwrap_or(&folder);
        if !matches!(mailbox, "incoming" | "outgoing")
            || !((folder == mailbox && dest == format!("{mailbox}/read"))
                || (dest == mailbox && folder == format!("{mailbox}/read")))
        {
            return Err("Attachments can only follow a brief to Read or back.".into());
        }
        let refs = handoff::handoff_references(slug.clone(), folder.clone(), name.clone())?;
        if names.iter().any(|file| !refs.contains(file)) {
            return Err("The attachment list changed. Reopen the brief.".into());
        }
    }
    names.push(name);
    let mut moves = Vec::new();
    for entry in names {
        plain_filename(&entry)?;
        let src = source.join(&entry);
        let dst = target.join(&entry);
        ensure_inside(&cfg, &src)?;
        ensure_inside(&cfg, &dst)?;
        if !src
            .symlink_metadata()
            .map_err(|e| format!("{entry}: {e}"))?
            .is_file()
        {
            return Err(format!("{entry} is not a regular file."));
        }
        if dst.symlink_metadata().is_ok() {
            return Err(format!("{entry} already exists in {dest}."));
        }
        moves.push((src, dst));
    }
    for (i, (src, dst)) in moves.iter().enumerate() {
        if let Err(error) = std::fs::rename(src, dst) {
            let mut message = format!("Move failed: {error}");
            for (old, new) in moves[..i].iter().rev() {
                if old.symlink_metadata().is_ok() || std::fs::rename(new, old).is_err() {
                    message.push_str(&format!(" Check {}.", new.display()));
                }
            }
            return Err(message);
        }
    }
    let dir = shared_dir(&cfg, &folder)?;
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut entries = list_dir(&dir)?;
    entries.retain(|e| !e.is_dir);
    Ok(entries)
}

pub(crate) fn move_tab_file(
    slug: String,
    tab: String,
    name: String,
    dest_tab: String,
    subdir: Option<String>,
    dest_subdir: Option<String>,
) -> Result<Vec<FileEntry>, String> {
    if tab == dest_tab {
        return Err("Already in that tab.".into());
    }
    let cfg = find_config(&slug)?;
    let (src, ro, dir) = resolve_file_sub(&cfg, "tab", &tab, &name, subdir.as_deref().unwrap_or(""))?;
    if ro {
        return Err(format!("{tab} is read-only."));
    }
    let dest = cfg
        .tabs
        .iter()
        .find(|t| t.name == dest_tab)
        .ok_or_else(|| format!("No tab named {dest_tab}"))?;
    if dest.readonly {
        return Err(format!("{dest_tab} is read-only."));
    }
    let target = subdir_path(&tab_dir(&cfg, dest)?, dest_subdir.as_deref().unwrap_or(""))?;
    ensure_inside(&cfg, &target)?;
    if !target.is_dir() { return Err("Destination folder is missing.".into()); }
    let dst = target.join(&name);
    ensure_inside(&cfg, &dst)?;
    if !src.exists() {
        return Err(format!("{name} no longer in {tab}."));
    }
    move_path(&src, &dst)?;
    list_dir(&dir)
}

pub(crate) fn rename_file(
    slug: String,
    kind: String,
    location: String,
    name: String,
    new_name: String,
) -> Result<Vec<FileEntry>, String> {
    plain_filename(&new_name)?;
    let cfg = find_config(&slug)?;
    let (src, ro, dir) = resolve_file(&cfg, &kind, &location, &name)?;
    if ro {
        return Err("Read-only location.".into());
    }
    if !src.exists() {
        return Err(format!("{name} no longer there."));
    }
    let dst = dir.join(&new_name);
    ensure_inside(&cfg, &dst)?;
    move_path(&src, &dst)?;
    list_dir(&dir)
}

pub(crate) fn save_file(
    slug: String,
    kind: String,
    location: String,
    name: String,
    text: String,
    subdir: Option<String>,
) -> Result<Preview, String> {
    let cfg = find_config(&slug)?;
    let (path, ro, _) = resolve_file_sub(
        &cfg,
        &kind,
        &location,
        &name,
        subdir.as_deref().unwrap_or(""),
    )?;
    if ro {
        return Err("Read-only location.".into());
    }
    if !path.is_file() {
        return Err(format!("{name} is not a file."));
    }
    write_with_backup(&path, &text)?;
    preview_path(&cfg, &path, ro)
}

pub(crate) fn file_path(
    slug: String,
    kind: String,
    location: String,
    name: String,
    subdir: Option<String>,
) -> Result<String, String> {
    let cfg = find_config(&slug)?;
    Ok(resolve_file_sub(
        &cfg,
        &kind,
        &location,
        &name,
        subdir.as_deref().unwrap_or(""),
    )?
    .0
    .display()
    .to_string())
}

pub(crate) fn file_contents(
    slug: String,
    kind: String,
    location: String,
    name: String,
    subdir: Option<String>,
) -> Result<String, String> {
    let cfg = find_config(&slug)?;
    let (path, _, _) = resolve_file_sub(
        &cfg,
        &kind,
        &location,
        &name,
        subdir.as_deref().unwrap_or(""),
    )?;
    let meta = std::fs::metadata(&path).map_err(|e| format!("Cannot read {name}: {e}"))?;
    if meta.len() > 1_000_000 {
        return Err("Too large to copy (over 1 MB).".into());
    }
    std::fs::read_to_string(&path).map_err(|_| format!("{name} is not text."))
}

/// Move to recoverable archive/trash under the AIDE data dir.
/// Stored name is timestamp-prefixed so undo can find it; never overwrites.
pub(crate) fn archive_file(
    slug: String,
    kind: String,
    location: String,
    name: String,
    bucket: String,
) -> Result<StoredInfo, String> {
    let cfg = find_config(&slug)?;
    let (src, ro, dir) = resolve_file(&cfg, &kind, &location, &name)?;
    if ro {
        return Err("Read-only location.".into());
    }
    if !src.exists() {
        return Err(format!("{name} no longer there."));
    }
    let bdir = bucket_dir(&slug, &bucket)?;
    std::fs::create_dir_all(&bdir).map_err(|e| format!("Cannot create {bucket}: {e}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut stored = format!("{stamp}-{name}");
    let mut n = 2;
    while bdir.join(&stored).exists() {
        stored = format!("{stamp}-{n}-{name}");
        n += 1;
    }
    move_path(&src, &bdir.join(&stored))?;
    Ok(StoredInfo {
        files: list_dir(&dir)?,
        stored_name: stored,
        bucket,
    })
}

pub(crate) fn restore_file(
    slug: String,
    kind: String,
    location: String,
    name: String,
    bucket: String,
    stored_name: String,
) -> Result<Vec<FileEntry>, String> {
    plain_filename(&stored_name)?;
    let cfg = find_config(&slug)?;
    let (dst, ro, dir) = resolve_file(&cfg, &kind, &location, &name)?;
    if ro {
        return Err("Read-only location.".into());
    }
    let src = bucket_dir(&slug, &bucket)?.join(&stored_name);
    if !src.exists() {
        return Err("Stored copy no longer there.".into());
    }
    move_path(&src, &dst)?;
    list_dir(&dir)
}
