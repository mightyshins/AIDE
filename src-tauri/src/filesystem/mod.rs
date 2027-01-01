use crate::config;
pub(crate) mod managed;
use crate::config::{normalize, whitelist_roots, Config};
use crate::storage::data_dir;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn path_is_within(path: &Path, root: &Path) -> bool {
    #[cfg(windows)]
    {
        let path_parts: Vec<String> = path
            .components()
            .map(|part| part.as_os_str().to_string_lossy().to_lowercase())
            .collect();
        let root_parts: Vec<String> = root
            .components()
            .map(|part| part.as_os_str().to_string_lossy().to_lowercase())
            .collect();
        path_parts.len() >= root_parts.len()
            && path_parts.iter().zip(root_parts.iter()).all(|(p, r)| p == r)
    }
    #[cfg(not(windows))]
    {
        path == root || path.starts_with(root)
    }
}

fn relative_to_root(path: &Path, root: &Path) -> Option<PathBuf> {
    if !path_is_within(path, root) {
        return None;
    }
    let mut path_parts = path.components();
    let root_parts = root.components().count();
    for _ in 0..root_parts {
        path_parts.next()?;
    }
    Some(path_parts.fold(PathBuf::new(), |mut relative, part| {
        relative.push(part.as_os_str());
        relative
    }))
}

#[cfg(windows)]
fn replace_file_atomic(source: &Path, destination: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH};
    let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let destination: Vec<u16> = destination.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe { MoveFileExW(windows::core::PCWSTR(source.as_ptr()), windows::core::PCWSTR(destination.as_ptr()), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) }
        .map_err(|e| format!("Atomic replacement failed: {e}"))
}

#[cfg(not(windows))]
fn replace_file_atomic(source: &Path, destination: &Path) -> Result<(), String> {
    std::fs::rename(source, destination).map_err(|e| format!("Atomic replacement failed: {e}"))
}

#[cfg(windows)]
fn move_no_replace(source: &Path, destination: &Path) -> Result<(), std::io::Error> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let destination: Vec<u16> = destination.as_os_str().encode_wide().chain(Some(0)).collect();
    // No implicit copy or replacement. Only a volume boundary permits fallback.
    unsafe { MoveFileExW(windows::core::PCWSTR(source.as_ptr()), windows::core::PCWSTR(destination.as_ptr()), MOVEFILE_WRITE_THROUGH) }
        .map_err(|e| std::io::Error::from_raw_os_error(e.code().0 & 0xffff))
}

#[cfg(not(windows))]
fn move_no_replace(source: &Path, destination: &Path) -> Result<(), std::io::Error> {
    let meta = std::fs::symlink_metadata(source)?;
    if meta.is_file() {
        std::fs::hard_link(source, destination)?;
        if let Err(e) = std::fs::remove_file(source) {
            let _ = std::fs::remove_file(destination);
            return Err(e);
        }
        Ok(())
    } else {
        Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "No-replace directory moves are unavailable on this platform."))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RootClass {
    Project,
    Shared,
    AideData,
    ExternalReadOnly,
    Provisioning,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LeafState {
    File,
    Directory,
    Missing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LinkPolicy {
    RejectLinks,
    ExistingReadOnlyFile,
}

#[derive(Clone, Debug)]
pub(crate) struct CheckedTarget {
    pub(crate) class: RootClass,
    pub(crate) root: PathBuf,
    pub(crate) relative: PathBuf,
    pub(crate) leaf: LeafState,
    pub(crate) path: PathBuf,
    pub(crate) link_policy: LinkPolicy,
}

#[derive(Clone, Debug)]
pub(crate) struct MoveReceipt {
    pub(crate) source: PathBuf,
    pub(crate) destination: PathBuf,
    pub(crate) bytes: u64,
    pub(crate) copied_across_volume: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct WriteReceipt {
    pub(crate) destination: PathBuf,
    pub(crate) backup: Option<PathBuf>,
    pub(crate) bytes: u64,
}

fn nearest_existing_parent(path: &Path) -> Result<(PathBuf, PathBuf), String> {
    let mut parent = path.to_path_buf();
    let mut missing = Vec::new();
    loop {
        match std::fs::symlink_metadata(&parent) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(format!("Linked path component is not allowed: {}", parent.display()));
                }
                let canonical = parent.canonicalize().map_err(|e| format!("Cannot resolve path: {e}"))?;
                let mut suffix = PathBuf::new();
                for part in missing.iter().rev() { suffix.push(part); }
                return Ok((canonical, suffix));
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let name = parent.file_name().ok_or_else(|| "Path has no existing parent.".to_string())?;
                missing.push(name.to_os_string());
                parent = parent.parent().ok_or_else(|| "Path has no existing parent.".to_string())?.to_path_buf();
            }
            Err(e) => return Err(format!("Cannot inspect path: {e}")),
        }
    }
}

fn reject_link_components(path: &Path) -> Result<(), String> {
    let mut current = PathBuf::new();
    for component in path.components() {
        current.push(component.as_os_str());
        // A Windows volume prefix alone is not an inspectable directory.
        if matches!(component, std::path::Component::Prefix(_)) {
            continue;
        }
        match std::fs::symlink_metadata(&current) {
            #[cfg(windows)]
            Ok(meta) if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 => {
                return Err(format!("Reparse point is not allowed: {}", current.display()));
            }
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(format!("Linked path component is not allowed: {}", current.display()));
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("Cannot inspect path component: {e}")),
        }
    }
    Ok(())
}

pub(crate) fn checked_target(
    class: RootClass,
    root: &Path,
    path: &Path,
    link_policy: LinkPolicy,
) -> Result<CheckedTarget, String> {
    reject_link_components(root)?;
    reject_link_components(path)?;
    let relative = relative_to_root(path, root)
        .ok_or_else(|| format!("Path escapes its root: {}", path.display()))?;
    if relative.components().any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::RootDir | std::path::Component::Prefix(_))) {
        return Err("Parent traversal and absolute leaf paths are not allowed.".into());
    }
    let root_canonical = root.canonicalize().map_err(|e| format!("Cannot resolve trusted root: {e}"))?;
    let (parent_canonical, suffix) = nearest_existing_parent(path)?;
    if !path_is_within(&parent_canonical, &root_canonical) {
        return Err(format!("Path escapes trusted root: {}", path.display()));
    }
    // Joining an empty suffix adds a directory separator to an existing file.
    let resolved = if suffix.as_os_str().is_empty() {
        parent_canonical
    } else {
        parent_canonical.join(suffix)
    };
    let leaf = match std::fs::symlink_metadata(&resolved) {
        Ok(meta) => {
            if meta.file_type().is_symlink() && link_policy == LinkPolicy::RejectLinks {
                return Err(format!("Linked leaf is not allowed: {}", resolved.display()));
            }
            if meta.is_file() { LeafState::File } else if meta.is_dir() { LeafState::Directory } else {
                return Err(format!("Unsupported path type: {}", resolved.display()));
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => LeafState::Missing,
        Err(e) => return Err(format!("Cannot inspect path: {e}")),
    };
    Ok(CheckedTarget { class, root: root_canonical, relative: relative.to_path_buf(), leaf, path: resolved, link_policy })
}

/// Whitelist check incl. symlink escape: canonicalize when the path exists.
pub(crate) fn ensure_inside(cfg: &Config, path: &Path) -> Result<(), String> {
    let roots = whitelist_roots(cfg);
    let normalized_path = normalize(path);
    if !roots
        .iter()
        .any(|root| path_is_within(&normalized_path, &normalize(root)))
    {
        return Err(format!("Path escapes whitelist: {}", path.display()));
    }
    let mut accepted = false;
    for root in roots {
        if let Ok(target) = checked_target(RootClass::Project, &root, path, LinkPolicy::RejectLinks) {
            if target.class == RootClass::Project { accepted = true; break; }
        }
    }
    if accepted { Ok(()) } else { Err(format!("Path escapes whitelist or contains a linked parent: {}", path.display())) }
}

fn create_unique_temp(parent: &Path, stem: &str) -> Result<(PathBuf, File), String> {
    for _ in 0..128 {
        let seq = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let name = format!(".{stem}.{}.{}.tmp", std::process::id(), seq);
        let path = parent.join(name);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((path, file)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Cannot reserve temporary file: {e}")),
        }
    }
    Err("Could not reserve a unique temporary file.".into())
}

fn reserve_backup(path: &Path) -> Result<(PathBuf, File), String> {
    let name = path.file_name().ok_or_else(|| "File has no name.".to_string())?.to_string_lossy();
    for n in 0..10000u32 {
        let candidate = if n == 0 { path.with_file_name(format!("{name}.bak")) } else { path.with_file_name(format!("{name}.bak.{n}")) };
        match OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(file) => return Ok((candidate, file)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Cannot reserve backup: {e}")),
        }
    }
    Err("No available versioned backup name.".into())
}

/// Create a collision-safe backup, then atomically replace through a unique sibling temp.
pub(crate) fn write_with_backup(path: &Path, text: &str) -> Result<(), String> {
    write_receipt(path, text, None).map(|_| ())
}

fn write_receipt(path: &Path, text: &str, target: Option<&CheckedTarget>) -> Result<WriteReceipt, String> {
    reject_link_components(path)?;
    let parent = path.parent().ok_or_else(|| "File has no parent directory.".to_string())?;
    let name = path.file_name().ok_or_else(|| "File has no name.".to_string())?.to_string_lossy().to_string();
    let backup = match std::fs::symlink_metadata(path) {
        Ok(_) if target.is_some_and(|t| t.leaf == LeafState::Missing) => {
            return Err(format!("{} already exists.", path.display()));
        }
        Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => {
            let (bak, mut backup_file) = reserve_backup(path)?;
            let backup_result = (|| {
                let mut source = File::open(path).map_err(|e| format!("Backup source open failed: {e}"))?;
                std::io::copy(&mut source, &mut backup_file).map_err(|e| format!("Backup failed: {e}"))?;
                backup_file.sync_all().map_err(|e| format!("Backup sync failed: {e}"))
            })();
            if let Err(e) = backup_result {
                drop(backup_file);
                if let Err(cleanup) = reject_link_components(&bak)
                    .and_then(|_| std::fs::remove_file(&bak).map_err(|err| err.to_string()))
                {
                    return Err(format!("{e}. Check partial backup {}: {cleanup}", bak.display()));
                }
                return Err(e);
            }
            Some(bak)
        }
        Ok(_) => return Err("Write target must be a regular file.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound
            && target.map_or(true, |t| t.leaf == LeafState::Missing) => None,
        Err(e) => return Err(format!("Cannot inspect write target: {e}")),
    };
    let (tmp, mut file) = create_unique_temp(parent, &name)?;
    let result = (|| {
        file.write_all(text.as_bytes()).map_err(|e| format!("Write failed: {e}"))?;
        file.sync_all().map_err(|e| format!("Sync failed: {e}"))?;
        drop(file);
        reject_link_components(path)?;
        reject_link_components(&tmp)?;
        if let Some(checked) = target {
            managed::require(checked, checked.leaf)?;
        }
        if backup.is_some() {
            replace_file_atomic(&tmp, path)?;
        } else {
            move_no_replace(&tmp, path).map_err(|e| format!("Create failed: {e}"))?;
        }
        Ok(WriteReceipt { destination: path.to_path_buf(), backup: backup.clone(), bytes: text.len() as u64 })
    })();
    result.map_err(|error: String| {
        let cleanup = reject_link_components(&tmp)
            .and_then(|_| std::fs::remove_file(&tmp).map_err(|e| e.to_string()));
        match cleanup {
            Ok(()) => error,
            Err(e) => format!("{error}. Check temporary file {}: {e}", tmp.display()),
        }
    })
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
                    managed::new_folder(cfg, &dir)?;
                } else {
                    continue;
                }
            }
            Err(e) => return Err(e.to_string()),
        }
        let actual = dir.canonicalize().map_err(|e| e.to_string())?;
        if !path_is_within(&actual, &root.canonicalize().map_err(|e| e.to_string())?) {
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
    #[cfg(windows)]
    if name.contains(':') || name.ends_with(['.', ' ']) {
        return Err(format!("Not a plain filename: {name}"));
    }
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

pub(crate) fn move_path_receipt(src: &Path, dst: &Path) -> Result<MoveReceipt, String> {
    reject_link_components(src)?;
    reject_link_components(dst)?;
    if std::fs::symlink_metadata(dst).is_ok() {
        return Err(format!(
            "{} already exists — not overwriting.",
            dst.file_name().unwrap_or_default().to_string_lossy()
        ));
    }
    let source_meta = std::fs::symlink_metadata(src).map_err(|e| format!("Cannot inspect source: {e}"))?;
    if source_meta.file_type().is_symlink() {
        return Err("Moving linked paths is not allowed.".into());
    }
    let parent = dst.parent().ok_or_else(|| "Destination has no parent directory.".to_string())?;
    if !parent.is_dir() { return Err("Destination parent must already exist and be a directory.".into()); }
    // Recheck immediately before action. Same-volume rename is the fast path.
    reject_link_components(src)?;
    reject_link_components(dst)?;
    if std::fs::symlink_metadata(dst).is_ok() { return Err("Destination already exists — not overwriting.".into()); }
    match move_no_replace(src, dst) {
        Ok(()) => Ok(MoveReceipt { source: src.to_path_buf(), destination: dst.to_path_buf(), bytes: source_meta.len(), copied_across_volume: false }),
        Err(rename_error) if source_meta.is_file() && rename_error.kind() == std::io::ErrorKind::CrossesDevices => {
            reject_link_components(src)?;
            reject_link_components(dst)?;
            let mut input = File::open(src).map_err(|e| format!("Move failed: {rename_error}; source reopen failed: {e}"))?;
            let mut output = OpenOptions::new().write(true).create_new(true).open(dst)
                .map_err(|e| format!("Move failed: {rename_error}; destination reservation failed: {e}"))?;
            let copied = std::io::copy(&mut input, &mut output).map_err(|e| format!("Cross-volume copy failed: {e}"));
            let copied = match copied { Ok(n) => n, Err(e) => { let _ = std::fs::remove_file(dst); return Err(e); } };
            if let Err(e) = output.sync_all() {
                drop(output);
                let _ = std::fs::remove_file(dst);
                return Err(format!("Destination sync failed: {e}"));
            }
            drop(output);
            let dst_size = std::fs::metadata(dst).map_err(|e| format!("Cannot verify destination: {e}"))?.len();
            let src_size = std::fs::metadata(src).map_err(|e| format!("Cannot verify source: {e}"))?.len();
            if dst_size != src_size || copied != src_size { let _ = std::fs::remove_file(dst); return Err("Cross-volume copy verification failed; source preserved.".into()); }
            reject_link_components(src)?;
            reject_link_components(dst)?;
            std::fs::remove_file(src).map_err(|e| format!("Copied and verified to {}; source removal failed: {e}", dst.display()))?;
            Ok(MoveReceipt { source: src.to_path_buf(), destination: dst.to_path_buf(), bytes: copied, copied_across_volume: true })
        }
        Err(e) => Err(format!("Move failed: {e}")),
    }
}

pub(crate) fn move_path(src: &Path, dst: &Path) -> Result<(), String> {
    move_path_receipt(src, dst).map(|_| ())
}

pub(crate) fn bucket_dir(slug: &str, bucket: &str) -> Result<PathBuf, String> {
    if bucket != "archive" && bucket != "trash" {
        return Err(format!("Unknown bucket: {bucket}"));
    }
    // slug comes from config; keep it a plain folder name.
    plain_filename(slug)?;
    let root = data_dir();
    let bucket_path = root.join(bucket);
    let project_path = bucket_path.join(slug);
    // AIDE-owned paths have their own root class and reject linked components.
    let _ = checked_target(RootClass::AideData, &root, &bucket_path, LinkPolicy::RejectLinks)?;
    let _ = checked_target(RootClass::AideData, &root, &project_path, LinkPolicy::RejectLinks)?;
    Ok(project_path)
}

#[cfg(all(test, windows))]
mod windows_path_tests {
    #[test]
    fn existing_milestone_resolves_as_a_readable_file() {
        use super::*;
        let id = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let fixture = std::env::temp_dir().join(format!("aide-preview-{id}"));
        std::fs::create_dir(&fixture).unwrap();
        let root = fixture.join("test-project");
        let folder = root.join("context/milestones");
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("M3.md");
        std::fs::write(&path, "# M3").unwrap();
        let mut cfg = Config::default();
        cfg.project.root = root.to_str().unwrap().into();
        let result = ensure_inside(&cfg, &path).and_then(|_| {
            checked_target(RootClass::Project, &root, &path, LinkPolicy::RejectLinks)
        }).and_then(|target| {
            let text = std::fs::read_to_string(target.path).map_err(|e| e.to_string())?;
            Ok((target.leaf, text))
        });
        std::fs::remove_dir_all(fixture).unwrap();
        assert_eq!(result, Ok((LeafState::File, "# M3".into())));
    }

    use super::{path_is_within, relative_to_root};
    use std::path::Path;

    #[test]
    fn canonical_root_comparison_ignores_windows_case() {
        let root = Path::new(r"C:\TEMP\AIDE-M15A-PASS2\test-project");
        let candidate = Path::new(r"c:\temp\aide-m15a-pass2\TEST-PROJECT\context\milestones\M3.md");
        let sibling = Path::new(r"C:\TEMP\AIDE-M15A-PASS2\test-project-evil\M3.md");

        assert!(path_is_within(candidate, root));
        assert_eq!(
            relative_to_root(candidate, root),
            Some(Path::new(r"context\milestones\M3.md").to_path_buf())
        );
        assert!(!path_is_within(sibling, root));
    }
}
