mod config;
mod jobs;
use config::{is_inside_whitelist, parse_and_validate, whitelist_roots, Config};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone)]
struct ProjectInfo { slug: String, name: String, ok: bool, warnings: Vec<String>, errors: Vec<String> }

#[derive(Serialize, Clone)]
struct Item { text: String, done: bool }

#[derive(Serialize, Clone)]
struct MilestoneInfo { n: u32, label: String, current: bool }

#[derive(Serialize, Clone)]
struct TabInfo { name: String, kind: String, readonly: bool, exists: bool }

#[derive(Serialize, Clone)]
struct ActionInfo { name: String, confirm: bool, readonly: bool, detached: bool }
#[derive(Serialize, Clone)]
struct DeployInfo { name: String, target: String }
#[derive(Serialize, Clone)]
struct HousekeepingInfo { name: String, confirm: bool, undo: bool }

#[derive(Serialize)]
struct ProjectState {
    slug: String, name: String,
    todo_exists: bool, agents_exists: bool, agents_preview: String,
    milestones: Vec<MilestoneInfo>, current_milestone: Option<u32>,
    viewing_milestone: Option<u32>, readonly_browse: bool,
    source_label: String, items: Vec<Item>,
    next: Option<String>, done: usize, total: usize, note: String,
    tabs: Vec<TabInfo>, shared_root: Option<String>,
    actions: Vec<ActionInfo>, deploys: Vec<DeployInfo>, housekeeping: Vec<HousekeepingInfo>,
}

#[derive(Serialize, Clone)]
struct FileEntry { name: String, is_dir: bool, size: u64 }

#[derive(Serialize)]
struct Preview { title: String, text: String, note: String, path: String, editable: bool,
    #[serde(default)] image: Option<String> }

#[derive(Serialize)]
struct StoredInfo { files: Vec<FileEntry>, stored_name: String, bucket: String }

#[derive(Serialize, Deserialize, Clone)]
struct Snippet { id: String, title: String, body: String,
    #[serde(default)] tags: Vec<String>, #[serde(default)] project: String }

/// Sanitized template seeded on first run (installed build, no dev configs).
const EXAMPLE_CONFIG: &str = include_str!("../../configs/example.toml");

fn appdata_config_dir() -> Option<PathBuf> {
    std::env::var("APPDATA").ok()
        .map(|app| PathBuf::from(app).join("AIDE").join("configs"))
}

/// True when dir holds at least one real project config (not the template).
fn dir_has_project_config(dir: &Path) -> bool {
    std::fs::read_dir(dir).map(|rd| rd.flatten().any(|e| {
        let p = e.path();
        p.extension().map(|x| x == "toml").unwrap_or(false)
            && p.file_name().map(|x| x != "example.toml").unwrap_or(false)
    })).unwrap_or(false)
}

/// Resolution order: AIDE_CONFIG_DIR (caller) > %APPDATA%\\AIDE\\configs when
/// it has project configs > dev-tree configs/ > %APPDATA%\\AIDE\\configs
/// (first-run fallback, seeded by caller) > dev path.
fn pick_config_dir(dev: PathBuf, dev_exists: bool,
                   appdata: Option<PathBuf>, appdata_has_projects: bool) -> PathBuf {
    if appdata_has_projects {
        if let Some(app) = appdata { return app; }
    }
    if dev_exists { return dev; }
    appdata.unwrap_or(dev)
}

/// First run: create the config dir and seed example.toml. Never overwrites.
fn ensure_first_run_config(dir: &Path) {
    let _ = std::fs::create_dir_all(dir);
    let example = dir.join("example.toml");
    if !example.exists() { let _ = std::fs::write(&example, EXAMPLE_CONFIG); }
}

fn config_dir() -> PathBuf {
    if let Ok(d) = std::env::var("AIDE_CONFIG_DIR") { return PathBuf::from(d); }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("configs");
    let appdata = appdata_config_dir();
    let has = appdata.as_deref().map(dir_has_project_config).unwrap_or(false);
    let picked = pick_config_dir(dev.clone(), dev.exists(), appdata.clone(), has);
    // Installed build fell back to APPDATA: seed it so first run has a template.
    if Some(&picked) == appdata.as_ref() && !dev.exists() {
        ensure_first_run_config(&picked);
    }
    picked
}

pub(crate) fn data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("AIDE_DATA_DIR") { return PathBuf::from(d); }
    if let Ok(app) = std::env::var("APPDATA") { return PathBuf::from(app).join("AIDE"); }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join(".aide-data")
}

fn load_configs() -> Vec<(Config, ProjectInfo)> {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(config_dir()) {
        for e in rd.flatten() {
            let p = e.path();
            // example.toml is the tracked sanitized template, not a project.
            if p.file_name().map(|x| x == "example.toml").unwrap_or(false) { continue; }
            if p.extension().map(|x| x == "toml").unwrap_or(false) {
                if let Ok(text) = std::fs::read_to_string(&p) {
                    match parse_and_validate(&text) {
                        Ok((cfg, v)) => out.push((cfg.clone(), ProjectInfo {
                            slug: cfg.project.slug.clone(), name: cfg.project.name.clone(),
                            ok: v.ok, warnings: v.warnings, errors: v.errors })),
                        Err(err) => out.push((Config::default(), ProjectInfo {
                            slug: p.file_stem().unwrap_or_default().to_string_lossy().into(),
                            name: p.file_name().unwrap_or_default().to_string_lossy().into(),
                            ok: false, warnings: vec![], errors: vec![err] })),
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| a.1.name.cmp(&b.1.name));
    out
}

fn find_config(slug: &str) -> Result<Config, String> {
    load_configs().into_iter().find(|(c, _)| c.project.slug == slug)
        .map(|(c, _)| c).ok_or_else(|| format!("No config for {slug}"))
}

/// Whitelist check incl. symlink escape: canonicalize when the path exists.
pub(crate) fn ensure_inside(cfg: &Config, path: &Path) -> Result<(), String> {
    let roots = whitelist_roots(cfg);
    if !is_inside_whitelist(path, &roots) {
        return Err(format!("Path escapes whitelist: {}", path.display()));
    }
    if let Ok(canon) = std::fs::canonicalize(path) {
        let canon_roots: Vec<PathBuf> = roots.iter()
            .filter_map(|r| std::fs::canonicalize(r).ok()).collect();
        if !canon_roots.is_empty() && !is_inside_whitelist(&canon, &canon_roots) {
            return Err(format!("Path escapes whitelist (symlink): {}", path.display()));
        }
    }
    Ok(())
}

/// Backup (<file>.bak) then atomic write via temp file in same dir + rename.
fn write_with_backup(path: &Path, text: &str) -> Result<(), String> {
    if path.exists() {
        let bak = path.with_file_name(format!("{}.bak",
            path.file_name().unwrap_or_default().to_string_lossy()));
        std::fs::copy(path, &bak).map_err(|e| format!("Backup failed: {e}"))?;
    }
    let tmp = path.with_file_name(format!("{}.tmp",
        path.file_name().unwrap_or_default().to_string_lossy()));
    std::fs::write(&tmp, text).map_err(|e| format!("Write failed: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("Rename failed: {e}"))
}

fn parse_items(md: &str) -> Vec<(usize, bool, String)> {
    // (line index, done, text)
    let mut out = Vec::new();
    for (i, line) in md.lines().enumerate() {
        let t = line.trim_start();
        if let Some(rest) = t.strip_prefix("- [") {
            if let Some((mark, text)) = rest.split_once(']') {
                let m = mark.trim();
                if m.is_empty() || m.eq_ignore_ascii_case("x") {
                    out.push((i, m.eq_ignore_ascii_case("x"), text.trim().to_string()));
                }
            }
        }
    }
    out
}

fn milestone_files(root: &Path) -> Vec<u32> {
    let mut ns = Vec::new();
    if let Ok(rd) = std::fs::read_dir(root.join("milestones")) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_lowercase();
            if let Some(num) = name.strip_prefix('m').and_then(|s| s.strip_suffix(".md")) {
                if let Ok(n) = num.parse::<u32>() { ns.push(n); }
            }
        }
    }
    ns.sort_unstable();
    ns.dedup();
    ns
}

fn milestone_label(root: &Path, n: u32) -> String {
    let p = root.join("milestones").join(format!("M{n}.md"));
    if let Ok(md) = std::fs::read_to_string(&p) {
        if let Some(h) = md.lines().find(|l| l.trim_start().starts_with("# ")) {
            let t = h.trim_start().trim_start_matches('#').trim();
            if !t.is_empty() { return t.chars().take(64).collect(); }
        }
    }
    format!("M{n}")
}

/// Resolve the checklist file to view. Standard folder first:
/// milestones/M{n}.md when browsing/current exists, else TODO.md,
/// else configured checklist path.
fn checklist_path(cfg: &Config, viewing: Option<u32>) -> (PathBuf, String, bool) {
    let root = PathBuf::from(&cfg.project.root);
    let current = cfg.checklist.as_ref().and_then(|c| c.milestones.as_ref().map(|m| m.current));
    if let Some(n) = viewing {
        let p = root.join("milestones").join(format!("M{n}.md"));
        let readonly = Some(n) != current;
        return (p, format!("milestones/M{n}.md"), readonly);
    }
    if let Some(n) = current {
        let p = root.join("milestones").join(format!("M{n}.md"));
        if p.exists() { return (p, format!("milestones/M{n}.md"), false); }
    }
    let todo = root.join("TODO.md");
    if todo.exists() { return (todo, "TODO.md".into(), false); }
    if let Some(rel) = cfg.checklist.as_ref().and_then(|c| c.path.clone()) {
        return (root.join(&rel), rel, false);
    }
    (todo, "TODO.md".into(), false)
}

fn project_state(cfg: &Config, viewing: Option<u32>) -> ProjectState {
    let root = PathBuf::from(&cfg.project.root);
    let current = cfg.checklist.as_ref().and_then(|c| c.milestones.as_ref().map(|m| m.current));
    let (path, label, readonly) = checklist_path(cfg, viewing);
    let mut note = String::new();
    let mut items: Vec<Item> = Vec::new();
    match ensure_inside(cfg, &path).and_then(|_| std::fs::read_to_string(&path).map_err(|e| e.to_string())) {
        Ok(md) => {
            items = parse_items(&md).into_iter().map(|(_, d, t)| Item { text: t, done: d }).collect();
        }
        Err(e) => note = format!("Checklist unreadable (degraded): {} ({e})", path.display()),
    }
    let done = items.iter().filter(|i| i.done).count();
    let next = items.iter().find(|i| !i.done).map(|i| i.text.clone());
    let agents = root.join("AGENTS.md");
    let agents_preview = std::fs::read_to_string(&agents)
        .map(|s| s.chars().take(20000).collect()).unwrap_or_default();
    let tabs = cfg.tabs.iter().map(|t| TabInfo {
        name: t.name.clone(), kind: t.kind.clone(), readonly: t.readonly,
        exists: tab_dir(cfg, t).map(|p| p.exists()).unwrap_or(false),
    }).collect();
    ProjectState {
        slug: cfg.project.slug.clone(), name: cfg.project.name.clone(),
        todo_exists: root.join("TODO.md").exists(),
        agents_exists: agents.exists(), agents_preview,
        milestones: milestone_files(&root).into_iter()
            .map(|n| MilestoneInfo { n, label: milestone_label(&root, n), current: Some(n) == current }).collect(),
        current_milestone: current,
        viewing_milestone: viewing, readonly_browse: readonly,
        source_label: label, total: items.len(), items, next, done, note,
        tabs, shared_root: cfg.shared.as_ref().map(|s| s.root.clone()),
        actions: cfg.actions.iter().map(|a| ActionInfo { name: a.name.clone(),
            confirm: a.confirm.unwrap_or(false), readonly: a.readonly,
            detached: a.detached }).collect(),
        deploys: cfg.deploy.iter().map(|d| DeployInfo { name: d.name.clone(),
            target: d.target.clone() }).collect(),
        housekeeping: cfg.housekeeping.iter().map(|h| HousekeepingInfo {
            name: h.name.clone(), confirm: h.confirm, undo: h.undo }).collect(),
    }
}

// --- Files (config tabs) + Shared (incoming/outgoing/archive) ---

const SHARED_FOLDERS: [&str; 3] = ["incoming", "outgoing", "archive"];

pub(crate) fn tab_dir(cfg: &Config, tab: &config::Tab) -> Result<PathBuf, String> {
    let p = Path::new(&tab.path);
    let resolved = if p.is_absolute() { p.to_path_buf() }
        else { PathBuf::from(&cfg.project.root).join(p) };
    ensure_inside(cfg, &resolved)?;
    Ok(resolved)
}

pub(crate) fn plain_filename(name: &str) -> Result<(), String> {
    if name.is_empty() || name.contains('/') || name.contains('\\') || name == "." || name == ".." {
        return Err(format!("Not a plain filename: {name}"));
    }
    Ok(())
}

fn list_dir(dir: &Path) -> Result<Vec<FileEntry>, String> {
    let rd = std::fs::read_dir(dir)
        .map_err(|e| format!("Cannot list {}: {e}", dir.display()))?;
    let mut out: Vec<FileEntry> = Vec::new();
    for e in rd.flatten() {
        let meta = e.metadata().ok();
        out.push(FileEntry {
            name: e.file_name().to_string_lossy().into(),
            is_dir: meta.as_ref().map(|m| m.is_dir()).unwrap_or(false),
            size: meta.as_ref().map(|m| m.len()).unwrap_or(0),
        });
        if out.len() >= 500 { break; }
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir)
        .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

fn image_mime(name: &str) -> Option<&'static str> {
    match name.rsplit('.').next().unwrap_or("").to_lowercase().as_str() {
        "png" => Some("image/png"), "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"), "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"), "ico" => Some("image/x-icon"),
        "svg" => Some("image/svg+xml"), _ => None,
    }
}
fn base64_encode(bytes: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for c in bytes.chunks(3) {
        let b = [c[0], *c.get(1).unwrap_or(&0), *c.get(2).unwrap_or(&0)];
        out.push(T[(b[0] >> 2) as usize] as char);
        out.push(T[(((b[0] & 3) << 4) | (b[1] >> 4)) as usize] as char);
        out.push(if c.len() > 1 { T[(((b[1] & 15) << 2) | (b[2] >> 6)) as usize] as char } else { '=' });
        out.push(if c.len() > 2 { T[(b[2] & 63) as usize] as char } else { '=' });
    }
    out
}
/// Safe relative subdir under a tab: plain components, no dotdot.
fn subdir_path(base: &Path, subdir: &str) -> Result<PathBuf, String> {
    let mut p = base.to_path_buf();
    if subdir.is_empty() { return Ok(p); }
    for part in subdir.split('/') {
        plain_filename(part)?;
        if part == "." { return Err("Bad subdir.".into()); }
        p.push(part);
    }
    Ok(p)
}

fn preview_path(cfg: &Config, path: &Path, readonly: bool) -> Result<Preview, String> {
    ensure_inside(cfg, path)?;
    let title: String = path.file_name().unwrap_or_default().to_string_lossy().into();
    let full = path.display().to_string();
    let meta = std::fs::metadata(path).map_err(|e| format!("Cannot read {title}: {e}"))?;
    if meta.is_dir() {
        return Ok(Preview { title, text: String::new(), path: full, editable: false, note: "Folder — click to open.".into(), image: None });
    }
    if let Some(mime) = image_mime(&title) {
        if meta.len() > 8_000_000 {
            return Ok(Preview { title, text: String::new(), path: full, editable: false, image: None,
                note: format!("Image too large to preview ({} bytes, cap 8 MB).", meta.len()) });
        }
        let bytes = std::fs::read(path).map_err(|e| format!("Cannot read {title}: {e}"))?;
        return Ok(Preview { title, text: String::new(), path: full, editable: false,
            note: String::new(),
            image: Some(format!("data:{mime};base64,{}", base64_encode(&bytes))) });
    }
    if meta.len() > 2_000_000 {
        return Ok(Preview { title, text: String::new(), path: full, editable: false,
            note: format!("Too large to preview ({} bytes).", meta.len()), image: None });
    }
    let bytes = std::fs::read(path).map_err(|e| format!("Cannot read {title}: {e}"))?;
    match String::from_utf8(bytes) {
        Ok(s) => {
            let truncated = s.chars().count() > 20000;
            Ok(Preview { title, text: s.chars().take(20000).collect(), path: full,
                editable: !readonly && !truncated,
                note: if truncated { "Preview truncated at 20,000 chars — edit disabled.".into() } else { String::new() }, image: None })
        }
        Err(_) => Ok(Preview { title, text: String::new(), path: full, editable: false, note: "Binary file — no text preview.".into(), image: None }),
    }
}

pub(crate) fn shared_dir(cfg: &Config, folder: &str) -> Result<PathBuf, String> {
    if !SHARED_FOLDERS.contains(&folder) {
        return Err(format!("Unknown shared folder: {folder}"));
    }
    let root = cfg.shared.as_ref().map(|s| s.root.clone())
        .ok_or("No [shared] root in config.")?;
    let dir = PathBuf::from(root).join(folder);
    ensure_inside(cfg, &dir)?;
    Ok(dir)
}

#[tauri::command]
fn list_tab_files(slug: String, tab: String, subdir: Option<String>) -> Result<Vec<FileEntry>, String> {
    let cfg = find_config(&slug)?;
    let t = cfg.tabs.iter().find(|t| t.name == tab)
        .ok_or_else(|| format!("No tab named {tab}"))?;
    let dir = subdir_path(&tab_dir(&cfg, t)?, subdir.as_deref().unwrap_or(""))?;
    ensure_inside(&cfg, &dir)?;
    list_dir(&dir)
}

#[tauri::command]
fn preview_tab_file(slug: String, tab: String, name: String, subdir: Option<String>) -> Result<Preview, String> {
    plain_filename(&name)?;
    let cfg = find_config(&slug)?;
    let t = cfg.tabs.iter().find(|t| t.name == tab)
        .ok_or_else(|| format!("No tab named {tab}"))?;
    let dir = subdir_path(&tab_dir(&cfg, t)?, subdir.as_deref().unwrap_or(""))?;
    preview_path(&cfg, &dir.join(&name), t.readonly)
}

#[tauri::command]
fn list_shared(slug: String, folder: String) -> Result<Vec<FileEntry>, String> {
    let cfg = find_config(&slug)?;
    list_dir(&shared_dir(&cfg, &folder)?)
}

#[tauri::command]
fn preview_shared_file(slug: String, folder: String, name: String) -> Result<Preview, String> {
    plain_filename(&name)?;
    let cfg = find_config(&slug)?;
    preview_path(&cfg, &shared_dir(&cfg, &folder)?.join(&name), false)
}

/// Move within shared folders. UI confirms first; never overwrites.
#[tauri::command]
fn move_shared(slug: String, folder: String, name: String, dest: String)
    -> Result<Vec<FileEntry>, String> {
    plain_filename(&name)?;
    if folder == dest { return Err("Already in that folder.".into()); }
    let cfg = find_config(&slug)?;
    let src = shared_dir(&cfg, &folder)?.join(&name);
    let dst_dir = shared_dir(&cfg, &dest)?;
    let dst = dst_dir.join(&name);
    ensure_inside(&cfg, &src)?;
    ensure_inside(&cfg, &dst)?;
    if !src.exists() { return Err(format!("{name} no longer in {folder}.")); }
    if dst.exists() { return Err(format!("{name} already exists in {dest} — not overwriting.")); }
    std::fs::create_dir_all(&dst_dir).map_err(|e| format!("Cannot create {dest}: {e}"))?;
    std::fs::rename(&src, &dst).map_err(|e| format!("Move failed: {e}"))?;
    list_dir(&shared_dir(&cfg, &folder)?)
}


// --- M3: move / rename / edit / archive / trash (all confirm in UI,
// never overwrite, whitelist re-checked, undo via reverse command) ---

/// Resolve a file in a config tab ("tab") or shared folder ("shared").
/// Returns (path, readonly, containing dir).
fn resolve_file(cfg: &Config, kind: &str, location: &str, name: &str)
    -> Result<(PathBuf, bool, PathBuf), String> {
    resolve_file_sub(cfg, kind, location, name, "")
}
fn resolve_file_sub(cfg: &Config, kind: &str, location: &str, name: &str, subdir: &str)
    -> Result<(PathBuf, bool, PathBuf), String> {
    plain_filename(name)?;
    let (dir, readonly) = match kind {
        "tab" => {
            let t = cfg.tabs.iter().find(|t| t.name == location)
                .ok_or_else(|| format!("No tab named {location}"))?;
            (subdir_path(&tab_dir(cfg, t)?, subdir)?, t.readonly)
        }
        "shared" => {
            if !subdir.is_empty() { return Err("Shared folders are flat.".into()); }
            (shared_dir(cfg, location)?, false)
        }
        _ => return Err(format!("Unknown file kind: {kind}")),
    };
    let path = dir.join(name);
    ensure_inside(cfg, &path)?;
    Ok((path, readonly, dir))
}

pub(crate) fn move_path(src: &Path, dst: &Path) -> Result<(), String> {
    if dst.exists() { return Err(format!("{} already exists — not overwriting.",
        dst.file_name().unwrap_or_default().to_string_lossy())); }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Cannot create folder: {e}"))?;
    }
    std::fs::rename(src, dst).or_else(|e| {
        // Cross-drive (e.g. D: -> C: archive): copy files, then remove.
        if src.is_file() {
            std::fs::copy(src, dst).map_err(|e2| format!("Move failed: {e} / copy: {e2}"))?;
            std::fs::remove_file(src).map_err(|e2| format!("Copied but remove failed: {e2}"))
        } else { Err(format!("Move failed: {e}")) }
    })
}

#[tauri::command]
fn move_tab_file(slug: String, tab: String, name: String, dest_tab: String)
    -> Result<Vec<FileEntry>, String> {
    if tab == dest_tab { return Err("Already in that tab.".into()); }
    let cfg = find_config(&slug)?;
    let (src, ro, dir) = resolve_file(&cfg, "tab", &tab, &name)?;
    if ro { return Err(format!("{tab} is read-only.")); }
    let dest = cfg.tabs.iter().find(|t| t.name == dest_tab)
        .ok_or_else(|| format!("No tab named {dest_tab}"))?;
    if dest.readonly { return Err(format!("{dest_tab} is read-only.")); }
    let dst = tab_dir(&cfg, dest)?.join(&name);
    ensure_inside(&cfg, &dst)?;
    if !src.exists() { return Err(format!("{name} no longer in {tab}.")); }
    move_path(&src, &dst)?;
    list_dir(&dir)
}

#[tauri::command]
fn rename_file(slug: String, kind: String, location: String, name: String, new_name: String)
    -> Result<Vec<FileEntry>, String> {
    plain_filename(&new_name)?;
    let cfg = find_config(&slug)?;
    let (src, ro, dir) = resolve_file(&cfg, &kind, &location, &name)?;
    if ro { return Err("Read-only location.".into()); }
    if !src.exists() { return Err(format!("{name} no longer there.")); }
    move_path(&src, &dir.join(&new_name))?;
    list_dir(&dir)
}

#[tauri::command]
fn save_file(slug: String, kind: String, location: String, name: String, text: String, subdir: Option<String>)
    -> Result<Preview, String> {
    let cfg = find_config(&slug)?;
    let (path, ro, _) = resolve_file_sub(&cfg, &kind, &location, &name, subdir.as_deref().unwrap_or(""))?;
    if ro { return Err("Read-only location.".into()); }
    if !path.is_file() { return Err(format!("{name} is not a file.")); }
    write_with_backup(&path, &text)?;
    preview_path(&cfg, &path, ro)
}

#[tauri::command]
fn file_path(slug: String, kind: String, location: String, name: String, subdir: Option<String>)
    -> Result<String, String> {
    let cfg = find_config(&slug)?;
    Ok(resolve_file_sub(&cfg, &kind, &location, &name, subdir.as_deref().unwrap_or(""))?.0.display().to_string())
}

#[tauri::command]
fn file_contents(slug: String, kind: String, location: String, name: String, subdir: Option<String>)
    -> Result<String, String> {
    let cfg = find_config(&slug)?;
    let (path, _, _) = resolve_file_sub(&cfg, &kind, &location, &name, subdir.as_deref().unwrap_or(""))?;
    let meta = std::fs::metadata(&path).map_err(|e| format!("Cannot read {name}: {e}"))?;
    if meta.len() > 1_000_000 { return Err("Too large to copy (over 1 MB).".into()); }
    std::fs::read_to_string(&path).map_err(|_| format!("{name} is not text."))
}

fn bucket_dir(slug: &str, bucket: &str) -> Result<PathBuf, String> {
    if bucket != "archive" && bucket != "trash" {
        return Err(format!("Unknown bucket: {bucket}"));
    }
    // slug comes from config; keep it a plain folder name.
    plain_filename(slug)?;
    Ok(data_dir().join(bucket).join(slug))
}

/// Move to recoverable archive/trash under the AIDE data dir.
/// Stored name is timestamp-prefixed so undo can find it; never overwrites.
#[tauri::command]
fn archive_file(slug: String, kind: String, location: String, name: String, bucket: String)
    -> Result<StoredInfo, String> {
    let cfg = find_config(&slug)?;
    let (src, ro, dir) = resolve_file(&cfg, &kind, &location, &name)?;
    if ro { return Err("Read-only location.".into()); }
    if !src.exists() { return Err(format!("{name} no longer there.")); }
    let bdir = bucket_dir(&slug, &bucket)?;
    std::fs::create_dir_all(&bdir).map_err(|e| format!("Cannot create {bucket}: {e}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let mut stored = format!("{stamp}-{name}");
    let mut n = 2;
    while bdir.join(&stored).exists() { stored = format!("{stamp}-{n}-{name}"); n += 1; }
    move_path(&src, &bdir.join(&stored))?;
    Ok(StoredInfo { files: list_dir(&dir)?, stored_name: stored, bucket })
}

#[tauri::command]
fn restore_file(slug: String, kind: String, location: String, name: String,
                bucket: String, stored_name: String) -> Result<Vec<FileEntry>, String> {
    plain_filename(&stored_name)?;
    let cfg = find_config(&slug)?;
    let (dst, ro, dir) = resolve_file(&cfg, &kind, &location, &name)?;
    if ro { return Err("Read-only location.".into()); }
    let src = bucket_dir(&slug, &bucket)?.join(&stored_name);
    if !src.exists() { return Err("Stored copy no longer there.".into()); }
    move_path(&src, &dst)?;
    list_dir(&dir)
}

#[tauri::command]
fn list_projects() -> Vec<ProjectInfo> { load_configs().into_iter().map(|(_, i)| i).collect() }

#[tauri::command]
fn get_project_state(slug: String, milestone: Option<u32>) -> Result<ProjectState, String> {
    Ok(project_state(&find_config(&slug)?, milestone))
}

fn edit_checklist(slug: &str, milestone: Option<u32>, skip: bool) -> Result<ProjectState, String> {
    let cfg = find_config(slug)?;
    let (path, _, readonly) = checklist_path(&cfg, milestone);
    if readonly { return Err("Browsing another milestone is read-only.".into()); }
    ensure_inside(&cfg, &path)?;
    let md = std::fs::read_to_string(&path).map_err(|e| format!("Checklist unreadable: {e}"))?;
    let open: Vec<usize> = parse_items(&md).into_iter().filter(|(_, d, _)| !d).map(|(l, _, _)| l).collect();
    let mut lines: Vec<String> = md.lines().map(|s| s.to_string()).collect();
    if skip {
        if open.len() < 2 { return Err("Only one open item — nothing to skip to.".into()); }
        let moved = lines.remove(open[0]);
        lines.insert(open[1], moved); // open[1] shifted up one; insert after it
    } else {
        let Some(&line) = open.first() else { return Err("All clear — nothing to mark done.".into()) };
        lines[line] = lines[line].replacen("- []", "- [x]", 1).replacen("- [ ]", "- [x]", 1);
    }
    let mut text = lines.join("\n");
    if md.ends_with('\n') { text.push('\n'); }
    write_with_backup(&path, &text)?;
    Ok(project_state(&cfg, milestone))
}

#[tauri::command]
fn checklist_done(slug: String, milestone: Option<u32>) -> Result<ProjectState, String> {
    edit_checklist(&slug, milestone, false)
}

#[tauri::command]
fn checklist_skip(slug: String, milestone: Option<u32>) -> Result<ProjectState, String> {
    edit_checklist(&slug, milestone, true)
}

#[tauri::command]
fn quick_capture(slug: String, text: String) -> Result<ProjectState, String> {
    let cfg = find_config(&slug)?;
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() { return Err("Capture is empty.".into()); }
    let section = cfg.checklist.as_ref().and_then(|c| c.capture_section.clone())
        .unwrap_or_else(|| "Capture".into());
    let todo = PathBuf::from(&cfg.project.root).join("TODO.md");
    ensure_inside(&cfg, &todo)?;
    let md = std::fs::read_to_string(&todo).unwrap_or_default();
    let item = format!("- [ ] {clean}");
    let mut lines: Vec<String> = md.trim_end_matches('\n').lines().map(|s| s.to_string()).collect();
    if md.is_empty() { lines.clear(); }
    let heading = format!("## {section}");
    match lines.iter().position(|l| l.trim().eq_ignore_ascii_case(&heading)) {
        None => {
            if !lines.is_empty() { lines.push(String::new()); }
            lines.push(heading);
            lines.push(item);
        }
        Some(head) => {
            let mut at = head + 1;
            for i in head + 1..lines.len() {
                if lines[i].starts_with("## ") { break; }
                if lines[i].trim_start().starts_with("- [") { at = i + 1; }
            }
            lines.insert(at, item);
        }
    }
    write_with_backup(&todo, &(lines.join("\n") + "\n"))?;
    Ok(project_state(&cfg, None))
}

// --- Snippets: global store in data dir, seed-once when file absent. ---

fn snippets_path() -> PathBuf { data_dir().join("snippets.json") }

fn load_snippets() -> Vec<Snippet> {
    let p = snippets_path();
    if !p.exists() {
        let seeds = vec![
            Snippet { id: "seed-cargo-path".into(), title: "Cargo PATH (PowerShell)".into(),
                body: "$env:Path += \";$env:USERPROFILE\\.cargo\\bin\"".into(),
                tags: vec!["rust".into(), "powershell".into()], project: "aide".into() },
            Snippet { id: "seed-tauri-dev".into(), title: "Run AIDE dev".into(),
                body: "cd C:\\srv\\workspace\\AIDE; npm run tauri dev".into(),
                tags: vec!["aide".into(), "tauri".into()], project: "aide".into() },
        ];
        let _ = save_snippets(&seeds);
        return seeds;
    }
    std::fs::read_to_string(&p).ok()
        .and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn save_snippets(list: &[Snippet]) -> Result<(), String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    let tmp = dir.join("snippets.json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, snippets_path()).map_err(|e| e.to_string())
}

#[tauri::command]
fn snippets_list() -> Vec<Snippet> { load_snippets() }

#[tauri::command]
fn snippets_save(title: String, body: String, tags: Vec<String>, project: String) -> Result<Vec<Snippet>, String> {
    if title.trim().is_empty() || body.trim().is_empty() {
        return Err("Snippet needs a title and body.".into());
    }
    let mut list = load_snippets();
    let id = format!("s{}", std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0));
    list.insert(0, Snippet { id, title: title.trim().into(), body, tags, project });
    save_snippets(&list)?;
    Ok(list)
}

#[tauri::command]
fn snippets_delete(id: String) -> Result<Vec<Snippet>, String> {
    let mut list = load_snippets();
    list.retain(|s| s.id != id);
    save_snippets(&list)?;
    Ok(list)
}

// --- M5 commands: actions / deploy / housekeeping / notifications ---
// Typed only; names resolve against config, never raw argv/paths from UI.

#[tauri::command]
fn run_action(slug: String, name: String, stamp: Option<String>)
    -> Result<jobs::JobInfo, String> {
    jobs::run_action(&find_config(&slug)?, &name, stamp)
}
#[tauri::command]
fn deploy_dry_run(slug: String, name: String, stamp: Option<String>)
    -> Result<jobs::JobInfo, String> {
    jobs::deploy_dry_run(&find_config(&slug)?, &name, stamp)
}
#[tauri::command]
fn deploy_run(slug: String, name: String, stamp: Option<String>)
    -> Result<jobs::JobInfo, String> {
    jobs::deploy_run(&find_config(&slug)?, &name, stamp)
}
#[tauri::command]
fn list_jobs(slug: String) -> Vec<jobs::JobInfo> { jobs::list_jobs(&slug) }
#[tauri::command]
fn job_log(slug: String, log_name: String) -> Result<String, String> {
    jobs::job_log(&slug, &log_name)
}
#[tauri::command]
fn run_housekeeping(slug: String, name: String)
    -> Result<jobs::HousekeepingResult, String> {
    jobs::run_housekeeping(&find_config(&slug)?, &name)
}
#[tauri::command]
fn undo_housekeeping(slug: String, name: String)
    -> Result<jobs::HousekeepingResult, String> {
    jobs::undo_housekeeping(&find_config(&slug)?, &name)
}
#[tauri::command]
fn notifications_list() -> Vec<jobs::Notification> { jobs::load_notifications() }
#[tauri::command]
fn notifications_poll(slug: String) -> Result<Vec<jobs::Notification>, String> {
    Ok(jobs::poll_notifications(&find_config(&slug)?))
}
#[tauri::command]
fn notifications_mark_read() -> Vec<jobs::Notification> { jobs::mark_all_read() }

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            list_projects, get_project_state, checklist_done, checklist_skip,
            quick_capture, snippets_list, snippets_save, snippets_delete,
            list_tab_files, preview_tab_file, list_shared, preview_shared_file,
            move_shared, move_tab_file, rename_file, save_file,
            file_contents, file_path, archive_file, restore_file,
            run_action, deploy_dry_run, deploy_run, list_jobs, job_log,
            run_housekeeping, undo_housekeeping,
            notifications_list, notifications_poll, notifications_mark_read
        ])
        .run(tauri::generate_context!())
        .expect("error while running AIDE");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parse_items_styles() {
        let items = parse_items("- [x] a\n- [] b\n- [ ] c\ntext\n- [?] no\n");
        assert_eq!(items.len(), 3);
        assert!(items[0].1 && !items[1].1);
    }
    #[test]
    fn plain_filename_guard() {
        assert!(plain_filename("note.md").is_ok());
        assert!(plain_filename("../secret").is_err());
        assert!(plain_filename("a/b").is_err());
        assert!(plain_filename("a\\b").is_err());
        assert!(plain_filename("..").is_err());
    }
    #[test]
    fn shared_folder_guard() {
        let mut cfg = Config::default();
        cfg.project.root = "/srv/project".into();
        cfg.extra_roots = vec!["/srv/shared".into()];
        cfg.shared = Some(config::Shared { root: "/srv/shared".into() });
        assert!(shared_dir(&cfg, "incoming").is_ok());
        assert!(shared_dir(&cfg, "scratch").is_err());
        assert!(shared_dir(&cfg, "../etc").is_err());
    }
    #[test]
    fn bucket_guard() {
        assert!(bucket_dir("colony-drift", "archive").is_ok());
        assert!(bucket_dir("colony-drift", "trash").is_ok());
        assert!(bucket_dir("colony-drift", "../etc").is_err());
        assert!(bucket_dir("../evil", "trash").is_err());
    }
    #[test]
    fn image_and_subdir_guards() {
        assert_eq!(image_mime("sheet.PNG"), Some("image/png"));
        assert_eq!(image_mime("notes.md"), None);
        assert_eq!(base64_encode(b"Man"), "TWFu");
        assert_eq!(base64_encode(b"M"), "TQ==");
        assert!(subdir_path(Path::new("/x"), "Moonveil/sub").is_ok());
        assert!(subdir_path(Path::new("/x"), "../etc").is_err());
        assert!(subdir_path(Path::new("/x"), "a\\b").is_err());
    }
    #[test]
    fn config_dir_pick_order() {
        let dev = PathBuf::from("dev/configs");
        let app = PathBuf::from("appdata/AIDE/configs");
        // APPDATA with project configs wins (installed build in use).
        assert_eq!(pick_config_dir(dev.clone(), true, Some(app.clone()), true), app);
        // Dev tree wins while APPDATA is empty/absent (Matty's checkout).
        assert_eq!(pick_config_dir(dev.clone(), true, Some(app.clone()), false), dev);
        // No dev tree: APPDATA fallback (first run, seeded).
        assert_eq!(pick_config_dir(dev.clone(), false, Some(app.clone()), false), app);
        // No APPDATA either: dev path (degraded, no crash).
        assert_eq!(pick_config_dir(dev.clone(), false, None, false), dev);
        assert!(EXAMPLE_CONFIG.contains("schema_version"));
    }
    #[test]
    fn milestone_name_parse() {
        // exercised via milestone_files on missing dir = empty, no panic
        assert!(milestone_files(Path::new("/nonexistent-aide-test")).is_empty());
    }
}
