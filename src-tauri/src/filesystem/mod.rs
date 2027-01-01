use crate::config;
use crate::config::{is_inside_whitelist, whitelist_roots, Config};
use crate::storage::data_dir;
use std::path::{Path, PathBuf};

/// Whitelist check incl. symlink escape: canonicalize when the path exists.
pub(crate) fn ensure_inside(cfg: &Config, path: &Path) -> Result<(), String> {
    let roots = whitelist_roots(cfg);
    if !is_inside_whitelist(path, &roots) {
        return Err(format!("Path escapes whitelist: {}", path.display()));
    }
    if let Ok(canon) = std::fs::canonicalize(path) {
        let canon_roots: Vec<PathBuf> = roots
            .iter()
            .filter_map(|r| std::fs::canonicalize(r).ok())
            .collect();
        if !canon_roots.is_empty() && !is_inside_whitelist(&canon, &canon_roots) {
            return Err(format!(
                "Path escapes whitelist (symlink): {}",
                path.display()
            ));
        }
    }
    Ok(())
}

/// Backup (<file>.bak) then atomic write via temp file in same dir + rename.
pub(crate) fn write_with_backup(path: &Path, text: &str) -> Result<(), String> {
    if path.exists() {
        let bak = path.with_file_name(format!(
            "{}.bak",
            path.file_name().unwrap_or_default().to_string_lossy()
        ));
        std::fs::copy(path, &bak).map_err(|e| format!("Backup failed: {e}"))?;
    }
    let tmp = path.with_file_name(format!(
        "{}.tmp",
        path.file_name().unwrap_or_default().to_string_lossy()
    ));
    std::fs::write(&tmp, text).map_err(|e| format!("Write failed: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("Rename failed: {e}"))
}

pub(crate) fn milestone_dir(root: &Path) -> &'static str {
    if root.join("context/milestones").is_dir() {
        "context/milestones"
    } else if root.join("skills/milestones").is_dir() {
        "skills/milestones"
    } else if root.join("milestones").is_dir() {
        "milestones"
    } else {
        "context/milestones"
    }
}

pub(crate) const SHARED_FOLDERS: [&str; 6] = [
    "incoming",
    "incoming/read",
    "outgoing",
    "outgoing/read",
    "approved",
    "archive",
];

pub(crate) fn exchange_root(cfg: &Config) -> String {
    cfg.shared
        .as_ref()
        .map(|s| s.root.clone())
        .unwrap_or_else(|| cfg.project.root.clone())
}

// Resolve each directory separately so even a missing leaf cannot hide a linked parent.
pub(crate) fn checked_folder(
    cfg: &Config,
    root: &Path,
    relative: &str,
    create: bool,
) -> Result<PathBuf, String> {
    ensure_inside(cfg, root)?;
    let mut dir = root.to_path_buf();
    for part in relative.split('/') {
        plain_filename(part)?;
        dir.push(part);
        ensure_inside(cfg, &dir)?;
        match std::fs::symlink_metadata(&dir) {
            Ok(meta) if !meta.is_dir() || meta.file_type().is_symlink() => {
                return Err(format!("Expected a regular folder: {}", dir.display()))
            }
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if create {
                    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
                } else {
                    continue;
                }
            }
            Err(e) => return Err(e.to_string()),
        }
        let actual = dir.canonicalize().map_err(|e| e.to_string())?;
        if !actual.starts_with(root.canonicalize().map_err(|e| e.to_string())?) {
            return Err("Folder leaves its project root.".into());
        }
    }
    Ok(dir)
}

pub(crate) fn tab_dir(cfg: &Config, tab: &config::Tab) -> Result<PathBuf, String> {
    let p = Path::new(&tab.path);
    if p == Path::new("milestones")
        || p == Path::new("skills/milestones")
        || p == Path::new("context/milestones")
    {
        let root = Path::new(&cfg.project.root);
        return checked_folder(cfg, root, milestone_dir(root), false);
    }
    let resolved = if p.is_absolute() {
        p.to_path_buf()
    } else {
        PathBuf::from(&cfg.project.root).join(p)
    };
    ensure_inside(cfg, &resolved)?;
    Ok(resolved)
}

pub(crate) fn plain_filename(name: &str) -> Result<(), String> {
    if name.is_empty() || name.contains('/') || name.contains('\\') || name == "." || name == ".." {
        return Err(format!("Not a plain filename: {name}"));
    }
    Ok(())
}

/// Safe relative subdir under a tab: plain components, no dotdot.
pub(crate) fn subdir_path(base: &Path, subdir: &str) -> Result<PathBuf, String> {
    let mut p = base.to_path_buf();
    if subdir.is_empty() {
        return Ok(p);
    }
    for part in subdir.split('/') {
        plain_filename(part)?;
        if part == "." {
            return Err("Bad subdir.".into());
        }
        p.push(part);
    }
    Ok(p)
}

pub(crate) fn shared_dir(cfg: &Config, folder: &str) -> Result<PathBuf, String> {
    if !SHARED_FOLDERS.contains(&folder) {
        return Err(format!("Unknown shared folder: {folder}"));
    }
    let dir = checked_folder(cfg, Path::new(&exchange_root(cfg)), folder, false)?;
    Ok(dir)
}

// --- M3: move / rename / edit / archive / trash (all confirm in UI,
// never overwrite, whitelist re-checked, undo via reverse command) ---

/// Resolve a file in a config tab ("tab") or shared folder ("shared").
/// Returns (path, readonly, containing dir).
pub(crate) fn resolve_file(
    cfg: &Config,
    kind: &str,
    location: &str,
    name: &str,
) -> Result<(PathBuf, bool, PathBuf), String> {
    resolve_file_sub(cfg, kind, location, name, "")
}
pub(crate) fn resolve_file_sub(
    cfg: &Config,
    kind: &str,
    location: &str,
    name: &str,
    subdir: &str,
) -> Result<(PathBuf, bool, PathBuf), String> {
    plain_filename(name)?;
    let (dir, readonly) = match kind {
        "tab" => {
            let t = cfg
                .tabs
                .iter()
                .find(|t| t.name == location)
                .ok_or_else(|| format!("No tab named {location}"))?;
            (subdir_path(&tab_dir(cfg, t)?, subdir)?, t.readonly)
        }
        "shared" => {
            if !subdir.is_empty() {
                return Err("Shared folders are flat.".into());
            }
            (shared_dir(cfg, location)?, false)
        }
        _ => return Err(format!("Unknown file kind: {kind}")),
    };
    let path = dir.join(name);
    ensure_inside(cfg, &path)?;
    Ok((path, readonly, dir))
}

pub(crate) fn move_path(src: &Path, dst: &Path) -> Result<(), String> {
    if dst.exists() {
        return Err(format!(
            "{} already exists — not overwriting.",
            dst.file_name().unwrap_or_default().to_string_lossy()
        ));
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Cannot create folder: {e}"))?;
    }
    std::fs::rename(src, dst).or_else(|e| {
        // Cross-drive (e.g. D: -> C: archive): copy files, then remove.
        if src.is_file() {
            std::fs::copy(src, dst).map_err(|e2| format!("Move failed: {e} / copy: {e2}"))?;
            std::fs::remove_file(src).map_err(|e2| format!("Copied but remove failed: {e2}"))
        } else {
            Err(format!("Move failed: {e}"))
        }
    })
}

pub(crate) fn bucket_dir(slug: &str, bucket: &str) -> Result<PathBuf, String> {
    if bucket != "archive" && bucket != "trash" {
        return Err(format!("Unknown bucket: {bucket}"));
    }
    // slug comes from config; keep it a plain folder name.
    plain_filename(slug)?;
    Ok(data_dir().join(bucket).join(slug))
}
