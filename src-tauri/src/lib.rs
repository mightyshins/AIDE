mod config;
mod jobs;
mod handoff;
mod workspace;
mod checklist_setup;
use config::{is_inside_whitelist, parse_and_validate, whitelist_roots, Config};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone)]
struct ProjectInfo { slug: String, name: String, ok: bool, warnings: Vec<String>, errors: Vec<String> }

#[derive(Serialize, Clone)]
struct Item { text: String, done: bool, section: String, group: usize, depth: usize, line: usize }

#[derive(Serialize, Clone)]
struct MilestoneInfo { n: u32, label: String, current: bool }

#[derive(Serialize, Clone)]
struct TabInfo { name: String, kind: String, readonly: bool, exists: bool }

#[derive(Serialize, Clone)]
struct ActionInfo { name: String, confirm: bool, readonly: bool, detached: bool }
#[derive(Serialize, Clone)]
struct DeployInfo { name: String, target: String }
#[derive(Serialize, Clone)]
struct HousekeepingInfo { name: String, source_glob: String, dest: String, confirm: bool, undo: bool }

#[derive(Serialize)]
struct ProjectState {
    slug: String, name: String,
    todo_exists: bool, agents_exists: bool, agents_preview: String,
    milestones: Vec<MilestoneInfo>, current_milestone: Option<u32>,
    viewing_milestone: Option<u32>, readonly_browse: bool,
    revision: String, source_label: String, items: Vec<Item>,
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

fn milestone_dir(root: &Path) -> &'static str {
    if root.join("context/milestones").is_dir() { "context/milestones" }
    else if root.join("skills/milestones").is_dir() { "skills/milestones" }
    else if root.join("milestones").is_dir() { "milestones" }
    else { "context/milestones" }
}

fn milestone_files(root: &Path) -> Vec<u32> {
    let mut ns = Vec::new();
    if let Ok(rd) = std::fs::read_dir(root.join(milestone_dir(root))) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_lowercase();
            if let Some(num) = name.strip_prefix('m').and_then(|s| s.strip_suffix(".md")) {
                if let Ok(n) = num.parse::<u32>() {
                    if e.file_type().map(|t| t.is_file()).unwrap_or(false) { ns.push(n); }
                }
            }
        }
    }
    ns.sort_unstable();
    ns.dedup();
    ns
}

fn milestone_label(root: &Path, n: u32) -> String {
    let p = root.join(milestone_dir(&root)).join(format!("M{n}.md"));
    if let Ok(md) = std::fs::read_to_string(&p) {
        if let Some(h) = md.lines().find(|l| l.trim_start().starts_with("# ")) {
            let t = h.trim_start().trim_start_matches('#').trim();
            if !t.is_empty() { return t.chars().take(64).collect(); }
        }
    }
    format!("M{n}")
}

/// Resolve the checklist file to view. Standard folder first:
/// context/milestones/M{n}.md when browsing/current exists, else TODO.md,
/// else configured checklist path.
fn current_milestone(cfg: &Config, root: &Path) -> Option<u32> {
    cfg.checklist.as_ref().and_then(|c| c.milestones.as_ref().map(|m| m.current))
        .or_else(|| milestone_files(root).into_iter().next())
}

fn checklist_path(cfg: &Config, viewing: Option<u32>) -> (PathBuf, String, bool) {
    let root = PathBuf::from(&cfg.project.root);
    let current = current_milestone(cfg, &root);
    // The picker reserves u32::MAX for the project TODO alongside numbered milestones.
    if viewing == Some(u32::MAX) { return checklist_setup::selected(cfg); }
    if let Some(n) = viewing {
        let p = root.join(milestone_dir(&root)).join(format!("M{n}.md"));
        let readonly = Some(n) != current;
        return (p, format!("{}/M{n}.md", milestone_dir(&root)), readonly);
    }
    if let Some(n) = current {
        let p = root.join(milestone_dir(&root)).join(format!("M{n}.md"));
        if p.exists() { return (p, format!("{}/M{n}.md", milestone_dir(&root)), false); }
    }
    checklist_setup::selected(cfg)
}

fn project_state(cfg: &Config, viewing: Option<u32>) -> ProjectState {
    let root = PathBuf::from(&cfg.project.root);
    let current = current_milestone(cfg, &root);
    let (path, label, readonly) = checklist_path(cfg, viewing);
    let mut note = String::new();
    let mut version = String::new();
    let mut items: Vec<Item> = Vec::new();
    match ensure_inside(cfg, &path).and_then(|_| std::fs::read_to_string(&path).map_err(|e| e.to_string())) {
        Ok(md) => {
            version = revision(&md);
            items = checklist_rows(&md);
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
        todo_exists: checklist_setup::selected(cfg).0.exists(),
        agents_exists: agents.exists(), agents_preview,
        milestones: milestone_files(&root).into_iter()
            .map(|n| MilestoneInfo { n, label: milestone_label(&root, n), current: Some(n) == current }).collect(),
        current_milestone: current,
        viewing_milestone: viewing, readonly_browse: readonly,
        revision: version, source_label: label, total: items.len(), items, next, done, note,
        tabs, shared_root: Some(exchange_root(cfg)),
        actions: cfg.actions.iter().map(|a| ActionInfo { name: a.name.clone(),
            confirm: a.confirm.unwrap_or(false), readonly: a.readonly,
            detached: a.detached }).collect(),
        deploys: cfg.deploy.iter().map(|d| DeployInfo { name: d.name.clone(),
            target: d.target.clone() }).collect(),
        housekeeping: cfg.housekeeping.iter().map(|h| HousekeepingInfo {
            name: h.name.clone(), source_glob: h.source_glob.clone(), dest: h.dest.clone(), confirm: h.confirm, undo: h.undo }).collect(),
    }
}

// --- Files (config tabs) + Shared (incoming/outgoing/archive) ---

const LOCAL_RULES: [&str; 12] = [
    "*.bak", "*.bak-*", "/AGENTS.md", "/TODO.md", "/context/", "/skills/",
    "/incoming/", "/outgoing/", "/drafts/", "/approved/", "/archive/", "/milestones/",
];

fn ignore_target(cfg: &Config) -> Result<PathBuf, String> {
    let root = Path::new(&cfg.project.root);
    let path = root.join(".gitignore");
    ensure_inside(cfg, &path)?;
    if let Ok(meta) = std::fs::symlink_metadata(&path) {
        if !meta.is_file() { return Err("Expected a regular .gitignore file.".into()); }
    }
    Ok(path)
}

fn missing_rules(cfg: &Config) -> Result<Vec<String>, String> {
    let path = ignore_target(cfg)?;
    let root = path.parent().ok_or("Missing project root.")?;
    if !root.join(".git").exists() { return Ok(vec![]); }
    let probes: Vec<String> = LOCAL_RULES.iter().map(|rule| match *rule {
        "*.bak" => "TODO.md.bak".into(),
        "*.bak-*" => "TODO.md.bak-1".into(),
        _ => rule.trim_start_matches('/').to_string(),
    }).collect();
    let mut git = std::process::Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        git.creation_flags(0x08000000);
    }
    let result = git.current_dir(root).args(["check-ignore", "--no-index", "-z", "--"]).args(&probes).output();
    let ignored = match result {
        Ok(out) if matches!(out.status.code(), Some(0) | Some(1)) =>
            String::from_utf8_lossy(&out.stdout).into_owned(),
        _ => {
            let raw = if path.exists() {
                std::fs::read_to_string(&path).map_err(|e| e.to_string())?
            } else { String::new() };
            return Ok(LOCAL_RULES.iter().filter(|rule| !raw.lines().any(|l| l.trim() == **rule))
                .map(|rule| rule.to_string()).collect());
        }
    };
    Ok(LOCAL_RULES.iter().zip(probes).filter_map(|(rule, probe)| {
        if ignored.split('\0').any(|p| p == probe) { None } else { Some(rule.to_string()) }
    }).collect())
}

#[tauri::command]
fn project_ignore_rules(slug: String, add: bool) -> Result<Vec<String>, String> {
    let cfg = find_config(&slug)?;
    let rules = missing_rules(&cfg)?;
    if !add || rules.is_empty() { return Ok(rules); }
    let path = ignore_target(&cfg)?;
    let mut raw = if path.exists() {
        std::fs::read_to_string(&path).map_err(|e| e.to_string())?
    } else { String::new() };
    for suffix in [".bak", ".tmp"] {
        let sibling = path.with_file_name(format!(".gitignore{suffix}"));
        ensure_inside(&cfg, &sibling)?;
        if sibling.symlink_metadata().is_ok() {
            return Err(format!("{} already exists. Keep it safe before retrying.", sibling.display()));
        }
    }
    let newline = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    if !raw.is_empty() && !raw.ends_with('\n') { raw.push_str(newline); }
    raw.push_str("# AIDE local workspace");
    raw.push_str(newline);
    raw.push_str(&rules.join(newline));
    raw.push_str(newline);
    write_with_backup(&path, &raw)?;
    Ok(vec![])
}
const SHARED_FOLDERS: [&str; 6] = ["incoming", "incoming/read", "outgoing", "outgoing/read", "approved", "archive"];

fn exchange_root(cfg: &Config) -> String {
    cfg.shared.as_ref().map(|s| s.root.clone()).unwrap_or_else(|| cfg.project.root.clone())
}

// Resolve each directory separately so even a missing leaf cannot hide a linked parent.
fn checked_folder(cfg: &Config, root: &Path, relative: &str, create: bool) -> Result<PathBuf, String> {
    ensure_inside(cfg, root)?;
    let mut dir = root.to_path_buf();
    for part in relative.split('/') {
        plain_filename(part)?;
        dir.push(part);
        ensure_inside(cfg, &dir)?;
        match std::fs::symlink_metadata(&dir) {
            Ok(meta) if !meta.is_dir() || meta.file_type().is_symlink() =>
                return Err(format!("Expected a regular folder: {}", dir.display())),
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if create { std::fs::create_dir(&dir).map_err(|e| e.to_string())?; }
                else { continue; }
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

#[tauri::command]
fn setup_project_layout(slug: String) -> Result<(), String> {
    let cfg = find_config(&slug)?;
    let root = Path::new(&cfg.project.root);
    if !root.is_dir() { return Err("Project root is missing.".into()); }
    if checklist_setup::selected(&cfg).1=="AIDE/TODO.md" {checked_folder(&cfg,root,"AIDE",true)?;}
    for folder in ["incoming", "incoming/read", "outgoing", "outgoing/read", "context",
                   "skills", "context/milestones", "drafts", "approved", "archive"] {
        if folder == "context/milestones" && milestone_dir(root) != folder { continue; }
        checked_folder(&cfg, root, folder, true)?;
    }
    if cfg.shared.is_some() {
        for folder in SHARED_FOLDERS {
            checked_folder(&cfg, Path::new(&exchange_root(&cfg)), folder, true)?;
        }
    }
    for (name, body) in [
        ("README.md", "# Start here\n\nDescribe the project and link to TODO.md.\n"),
        ("INSTRUCTIONS.md", "# Instructions\n\nRecord project conventions and review steps here.\n"),
        ("AGENTS.md", "# Assistant rules\n\nAsk for approval before making changes.\n"),
        ("TODO.md", "# TODO\n\n## Now\n\n## Capture\n")
    ] {
        let path = if name=="TODO.md" {checklist_setup::selected(&cfg).0} else {root.join(name)};
        ensure_inside(&cfg, &path)?;
        if !path.exists() {
            use std::io::Write;
            let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|e| e.to_string())?;
            file.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub(crate) fn tab_dir(cfg: &Config, tab: &config::Tab) -> Result<PathBuf, String> {
    let p = Path::new(&tab.path);
    if p == Path::new("milestones") || p == Path::new("skills/milestones") || p == Path::new("context/milestones") {
        let root = Path::new(&cfg.project.root);
        return checked_folder(cfg, root, milestone_dir(root), false);
    }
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
    let dir = checked_folder(cfg, Path::new(&exchange_root(cfg)), folder, false)?;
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
    let dir = shared_dir(&cfg, &folder)?;
    if !dir.exists() { return Ok(Vec::new()); }
    let mut entries = list_dir(&dir)?;
    entries.retain(|e| !e.is_dir);
    Ok(entries)
}

#[tauri::command]
fn preview_shared_file(slug: String, folder: String, name: String) -> Result<Preview, String> {
    plain_filename(&name)?;
    let cfg = find_config(&slug)?;
    preview_path(&cfg, &shared_dir(&cfg, &folder)?.join(&name), false)
}

/// Move within shared folders. UI confirms first; never overwrites.
#[tauri::command]
fn move_shared(slug: String, folder: String, name: String, dest: String, attachments: Option<Vec<String>>)
    -> Result<Vec<FileEntry>, String> {
    static MAIL_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = MAIL_LOCK.lock().map_err(|_| "Restart AIDE to move files.")?;
    if folder == dest { return Err("Already in that folder.".into()); }
    let cfg = find_config(&slug)?;
    let source = shared_dir(&cfg, &folder)?;
    shared_dir(&cfg, &dest)?;
    let target = checked_folder(&cfg, Path::new(&exchange_root(&cfg)), &dest, true)?;
    let mut names = attachments.unwrap_or_default();
    if !names.is_empty() {
        let mailbox = folder.strip_suffix("/read").unwrap_or(&folder);
        if !matches!(mailbox, "incoming" | "outgoing") ||
            !((folder == mailbox && dest == format!("{mailbox}/read")) ||
              (dest == mailbox && folder == format!("{mailbox}/read"))) {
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
        if !src.symlink_metadata().map_err(|e| format!("{entry}: {e}"))?.is_file() {
            return Err(format!("{entry} is not a regular file."));
        }
        if dst.symlink_metadata().is_ok() { return Err(format!("{entry} already exists in {dest}.")); }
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
    if !dir.exists() { return Ok(Vec::new()); }
    let mut entries = list_dir(&dir)?;
    entries.retain(|e| !e.is_dir);
    Ok(entries)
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

fn revision(md: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    md.hash(&mut h);
    h.finish().to_string()
}

fn heading(line: &str) -> Option<&str> {
    let row = line.trim_start();
    let title = row.trim_start_matches('#');
    (title.len() < row.len() && title.starts_with(' ')).then(|| title.trim())
}

fn checklist_rows(md: &str) -> Vec<Item> {
    let mut section = String::new();
    let mut group = 0;
    let mut rows = Vec::new();
    let mut lines = md.lines().enumerate().peekable();
    for (line, done, text) in parse_items(md) {
        let mut depth = 0;
        while let Some((_, row)) = lines.next_if(|(n, _)| *n <= line) {
            depth = indent(row);
            if let Some(title) = heading(row) {
                section = title.to_string();
                group += 1;
            }
        }
        rows.push(Item { text, done, section: section.clone(), group, depth, line });
    }
    rows
}

fn indent(row: &str) -> usize { row.len() - row.trim_start().len() }

fn block_end(lines: &[&str], start: usize) -> usize {
    let mut end = start + 1;
    for (n, row) in lines.iter().enumerate().skip(start + 1) {
        if row.trim().is_empty() { continue; }
        if heading(row).is_some() || indent(row) <= indent(lines[start]) { break; }
        end = n + 1;
    }
    end
}

fn change_task(md: &str, op: &str, index: usize, target: Option<usize>, title: &str) -> Result<String, String> {
    let rows = checklist_rows(md);
    let item = rows.get(index).ok_or("Task missing.")?;
    let mut lines: Vec<_> = md.lines().collect();
    let start = item.line;
    let end = block_end(&lines, start);
    let row = lines[start];
    let edited;
    match op {
        "toggle" | "edit" => {
            let mark = row.find(']').ok_or("Missing checkbox")?;
            edited = if op == "edit" {
                if title.trim().is_empty() || title.contains(['\r','\n']) { return Err("Enter a single task title.".into()); }
                format!("{} {}", &row[..=mark], title.trim())
            } else {
                format!("{}{}{}", &row[..indent(row)+3], if item.done {" "} else {"x"}, &row[mark..])
            };
            lines[start] = &edited;
        }
        "remove" => {
            if end > start+1 { return Err("Move nested tasks or notes before removing this task.".into()); }
            lines.remove(start);
        }
        "move" | "next" | "defer" | "skip" => {
            let parent = |line: usize| (0..line).rev().find(|&n| !lines[n].trim().is_empty() && indent(lines[n]) < indent(lines[line]));
            let sibling = |other: &&Item| other.group == item.group && indent(lines[other.line]) == indent(row)
                && parent(other.line) == parent(start);
            let dest = match op {
                "next" => rows.iter().find(|r| !r.done),
                "defer" => rows.iter().filter(sibling).last(),
                "skip" => rows.iter().skip(index+1).find(|r| !r.done),
                _ => target.and_then(|n| rows.get(n)),
            }.ok_or("No available destination.")?;
            if !sibling(&dest) { return Err("Move within the same section and parent task.".into()); }
            if dest.line == start { return Err("Task already in position.".into()); }
            if dest.line < start {
                lines[dest.line..end].rotate_right(end-start);
            } else {
                let stop = block_end(&lines, dest.line);
                lines[start..stop].rotate_left(end-start);
            }
        }
        _ => return Err("Unknown checklist action.".into())
    }
    let newline = if md.contains("\r\n") { "\r\n" } else { "\n" };
    let mut output = lines.join(newline);
    if md.ends_with('\n') && !lines.is_empty() { output.push_str(newline); }
    Ok(output)
}

static TASK_UNDO: std::sync::Mutex<Option<(PathBuf,String,String)>> = std::sync::Mutex::new(None);

#[tauri::command]
fn task_change(slug: String, milestone: Option<u32>, source: String, version: String, op: String, index: usize, target: Option<usize>, title: String) -> Result<ProjectState,String> {
    let cfg = find_config(&slug)?;
    let (path, label, readonly) = checklist_path(&cfg, milestone);
    if source != label || (readonly && op != "toggle" && op != "undo") { return Err("Checklist source changed or action unavailable while browsing.".into()); }
    ensure_inside(&cfg, &path)?;
    for suffix in ["bak","tmp"] {
        let side = path.with_file_name(format!("{}.{suffix}", path.file_name().unwrap_or_default().to_string_lossy()));
        ensure_inside(&cfg, &side)?;
        if side.is_symlink() { return Err("Invalid backup path.".into()); }
    }
    let mut undo = TASK_UNDO.lock().map_err(|_| "Checklist busy")?;
    let md = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    if revision(&md) != version { return Err("Checklist changed. Refresh and try again.".into()); }
    let updated = if op == "undo" {
        let (_,before,_) = undo.as_ref().filter(|(p,_,after)| p == &path && after == &md).ok_or("Undo expired.")?;
        before.clone()
    } else { change_task(&md, &op, index, target, &title)? };
    write_with_backup(&path, &updated)?;
    *undo = if op == "undo" { None } else { Some((path,md,updated)) };
    drop(undo);
    Ok(project_state(&cfg,milestone))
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
        let first = parse_items(&md).iter().position(|v| !v.1).ok_or("No task")?;
        let updated = change_task(&md, "skip", first, None, "")?;
        write_with_backup(&path, &updated)?;
        return Ok(project_state(&cfg, milestone));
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
fn checklist_toggle(slug: String, milestone: Option<u32>, index: usize, expected: String, done: bool) -> Result<ProjectState, String> {
    let cfg = find_config(&slug)?;
    let (path, _, readonly) = checklist_path(&cfg, milestone);
    if readonly { return Err("Browsing another milestone is read-only.".into()); }
    ensure_inside(&cfg, &path)?;
    let mut md = std::fs::read_to_string(&path).map_err(|e| format!("Checklist unreadable: {e}"))?;
    let changed = "Checklist changed. Refresh and try again.";
    let (line, checked, text) = parse_items(&md).into_iter().nth(index).ok_or(changed)?;
    if text != expected || checked != done { return Err(changed.into()); }
    let mut lines = md.split_inclusive('\n');
    let offset: usize = lines.by_ref().take(line).map(str::len).sum();
    let row = lines.next().ok_or(changed)?;
    let start = offset + row.len() - row.trim_start().len() + 3;
    let end = offset + row.find(']').ok_or(changed)?;
    md.replace_range(start..end, if checked { " " } else { "x" });
    write_with_backup(&path, &md)?;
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
fn add_milestone(slug: String, title: String) -> Result<ProjectState, String> {
    use std::io::Write;
    let cfg = find_config(&slug)?;
    let title = title.trim();
    if title.is_empty() || title.chars().any(char::is_control) {
        return Err("Enter a milestone title.".into());
    }
    let root = Path::new(&cfg.project.root);
    if !milestone_files(root).is_empty() { return Err("Milestones changed. Refresh and try again.".into()); }
    let dir = checked_folder(&cfg, root, milestone_dir(root), true)?;
    let n = cfg.checklist.as_ref().and_then(|c| c.milestones.as_ref()).map(|m| m.current).unwrap_or(1);
    let path = dir.join(format!("M{n}.md"));
    ensure_inside(&cfg, &path)?;
    let mut file = std::fs::OpenOptions::new().create_new(true).write(true).open(&path).map_err(|e| e.to_string())?;
    write!(file, "# M{n} — {title}\n\n## Scope\n\n## Acceptance\n\n- [ ] {title}\n").map_err(|e| e.to_string())?;
    drop(file);
    Ok(project_state(&cfg, None))
}

#[tauri::command]
fn capture_note(slug: String, title: String, body: String) -> Result<String, String> {
    use std::io::Write;
    let cfg = find_config(&slug)?;
    let root = PathBuf::from(&cfg.project.root);
    let folder = root.join("drafts");
    ensure_inside(&cfg, &root)?;
    ensure_inside(&cfg, &folder)?;
    if folder.is_symlink() { return Err("The drafts folder must be inside the project.".into()); }
    let title = title.trim();
    if title.is_empty() || title.chars().any(char::is_control) || body.trim().is_empty() {
        return Err("Enter a title and note.".into());
    }
    let stem: String = title.chars().take(80).map(|c| if c.is_alphanumeric() || c == '-' { c } else { '_' }).collect();
    if !folder.exists() { std::fs::create_dir(&folder).map_err(|e| e.to_string())?; }
    ensure_inside(&cfg, &folder)?;
    let content = format!("# {title}\n\n{body}\n");
    for i in 1..=1000 {
        let name = if i == 1 { format!("note-{stem}.md") } else { format!("note-{stem}-{i}.md") };
        plain_filename(&name)?;
        let path = folder.join(&name);
        ensure_inside(&cfg,&path)?;
        let mut file = match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        };
        if let Err(e) = file.write_all(content.as_bytes()).and_then(|_| file.sync_all()) {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(e.to_string());
        }
        return Ok(name);
    }
    Err("Choose another note title.".into())
}

#[tauri::command]
fn quick_capture(slug: String, text: String) -> Result<ProjectState, String> {
    let cfg = find_config(&slug)?;
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() { return Err("Capture is empty.".into()); }
    let section = cfg.checklist.as_ref().and_then(|c| c.capture_section.clone())
        .unwrap_or_else(|| "Capture".into());
    let todo = checklist_setup::selected(&cfg).0;
    if todo == Path::new(&cfg.project.root).join("AIDE/TODO.md") {
        checked_folder(&cfg,Path::new(&cfg.project.root),"AIDE",true)?;
    }
    ensure_inside(&cfg, &todo)?;
    let md = match std::fs::read_to_string(&todo) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.to_string()),
    };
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
fn snippets_seeded_path() -> PathBuf { data_dir().join(".snippets-seeded") }
/// Seed suggestions once ever: a deleted seed must never come back,
/// even if snippets.json is later removed.
fn should_seed_snippets(file_exists: bool, seeded_marker: bool) -> bool {
    !file_exists && !seeded_marker
}
fn remove_snippet(list: &mut Vec<Snippet>, id: &str) -> bool {
    let before = list.len();
    list.retain(|s| s.id != id);
    list.len() != before
}
fn update_snippet(list: &mut [Snippet], id: &str, title: &str, body: &str,
                  tags: Vec<String>) -> bool {
    match list.iter_mut().find(|s| s.id == id) {
        Some(s) => { s.title = title.trim().into(); s.body = body.into(); s.tags = tags; true }
        None => false,
    }
}

fn load_snippets() -> Vec<Snippet> {
    let p = snippets_path();
    if should_seed_snippets(p.exists(), snippets_seeded_path().exists()) {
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
    if !p.exists() { return Vec::new(); }
    std::fs::read_to_string(&p).ok()
        .and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn save_snippets(list: &[Snippet]) -> Result<(), String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    let tmp = dir.join("snippets.json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, snippets_path()).map_err(|e| e.to_string())?;
    let _ = std::fs::write(snippets_seeded_path(), "seeded\n");
    Ok(())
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
fn snippets_update(id: String, title: String, body: String, tags: Vec<String>, project: Option<String>)
    -> Result<Vec<Snippet>, String> {
    if title.trim().is_empty() || body.trim().is_empty() {
        return Err("Snippet needs a title and body.".into());
    }
    let mut list = load_snippets();
    if !update_snippet(&mut list, &id, &title, &body, tags) {
        return Err("Snippet no longer exists.".into());
    }
    if let Some(scope) = project {
        if let Some(item) = list.iter_mut().find(|s| s.id == id) {
            item.project = scope;
        }
    }
    save_snippets(&list)?;
    Ok(list)
}

#[tauri::command]
fn snippets_delete(id: String) -> Result<Vec<Snippet>, String> {
    let mut list = load_snippets();
    remove_snippet(&mut list, &id);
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
fn notifications_dismiss(id: String) -> Result<Vec<jobs::Notification>, String> { jobs::dismiss_notification(&id) }

#[tauri::command]
fn notifications_clear() -> Result<(), String> { jobs::clear_notifications() }

#[tauri::command]
fn notifications_mark_read() -> Vec<jobs::Notification> { jobs::mark_all_read() }

static CONFIG_EDIT: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn editable_config(slug: &str) -> Result<(PathBuf, String, Config), String> {
    let dir = config_dir().canonicalize().map_err(|e| e.to_string())?;
    let mut matches = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("toml")
            || entry.file_name() == "example.toml" || !entry.file_type().map_err(|e| e.to_string())?.is_file() {
            continue;
        }
        let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        if let Ok((cfg, _)) = parse_and_validate(&raw) {
            if cfg.project.slug == slug { matches.push((path, raw, cfg)); }
        }
    }
    if matches.len() != 1 { return Err("Select a project with a unique configuration.".into()); }
    Ok(matches.remove(0))
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum JobDraft {
    Action { name: String, command: Vec<String>, cwd: Option<String>, confirm: bool,
             readonly: bool, detached: bool, timeout_minutes: Option<u64> },
    Housekeeping { name: String, source: String, pattern: String, dest: String },
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum SavedJob {
    Action(config::Action),
    Housekeeping(config::Housekeeping),
}

#[tauri::command]
fn action_details(slug: String, name: String, housekeeping: bool) -> Result<SavedJob, String> {
    let (_, _, cfg) = editable_config(&slug)?;
    if housekeeping {
        cfg.housekeeping.into_iter().find(|h| h.name == name).map(SavedJob::Housekeeping)
    } else {
        cfg.actions.into_iter().find(|a| a.name == name).map(SavedJob::Action)
    }.ok_or_else(|| "Job missing. Refresh the project.".into())
}

#[tauri::command]
fn change_project_action(slug: String, original: SavedJob, draft: Option<JobDraft>) -> Result<(), String> {
    if let Some(job) = &draft {
        if matches!(job, JobDraft::Housekeeping { .. }) != matches!(&original,SavedJob::Housekeeping(_)) {
            return Err("Job type changed.".into());
        }
    }
    save_job(slug, draft, Some(original))
}

#[tauri::command]
fn add_project_job(slug: String, draft: JobDraft) -> Result<(), String> {
    save_job(slug, Some(draft), None)
}

fn patch_action(raw: &str, section: &str, index: usize, fields: Option<&str>) -> Result<String,String> {
    use toml_edit::DocumentMut;
    let mut doc = raw.parse::<DocumentMut>().map_err(|e| e.to_string())?;
    let keys: &[&str] = if section == "housekeeping" {
        &["name","kind","source_glob","dest","confirm","undo"]
    } else { &["name","command","cwd","confirm","readonly","detached","timeout_minutes"] };
    let actions = doc.get_mut(section).ok_or("Missing job section.")?;
    if let Some(tables) = actions.as_array_of_tables_mut() {
        let row = tables.get_mut(index).ok_or("Action missing.")?;
        if let Some(text) = fields {
            let replacement = text.parse::<DocumentMut>().map_err(|e| e.to_string())?;
            for &key in keys {
                if let Some(value) = replacement.get(key) {
                    let mut new = value.clone();
                    if let (Some(old),Some(v)) = (row.get(key).and_then(|x| x.as_value()),new.as_value_mut()) {
                        *v.decor_mut() = old.decor().clone();
                    }
                    row.insert(key,new);
                } else { row.remove(key); }
            }
        } else { tables.remove(index); }
    } else if let Some(array) = actions.as_array_mut() {
        let row = array.get_mut(index).and_then(|v| v.as_inline_table_mut()).ok_or("Expected an inline action.")?;
        if let Some(text) = fields {
            let replacement = text.parse::<DocumentMut>().map_err(|e| e.to_string())?;
            for &key in keys {
                if let Some(value) = replacement.get(key).and_then(|v| v.as_value()) {
                    row.insert(key,value.clone());
                } else { row.remove(key); }
            }
        } else { array.remove(index); }
    } else { return Err("Unsupported action configuration.".into()); }
    Ok(doc.to_string())
}

fn save_job(slug: String, draft: Option<JobDraft>, original: Option<SavedJob>) -> Result<(), String> {
    let _guard = CONFIG_EDIT.lock().map_err(|_| "Restart AIDE to edit configuration.")?;
    let (path, raw, cfg) = editable_config(&slug)?;
    let housekeeping = matches!(&original, Some(SavedJob::Housekeeping(_)));
    let index = if let Some(old) = &original {
        let (name, rows) = match old {
            SavedJob::Action(a) => (&a.name, cfg.actions.iter().map(|v| (&v.name, serde_json::to_value(v))).collect::<Vec<_>>()),
            SavedJob::Housekeeping(h) => (&h.name, cfg.housekeeping.iter().map(|v| (&v.name, serde_json::to_value(v))).collect::<Vec<_>>()),
        };
        let matches: Vec<_> = rows.into_iter().enumerate().filter(|(_, (n,_))| *n == name).collect();
        if matches.len() != 1 || matches[0].1.1.as_ref().map_err(|e| e.to_string())?
            != &serde_json::to_value(old).map_err(|e| e.to_string())? {
            return Err("Action changed. Refresh and reopen the menu.".into());
        }
        if jobs::list_jobs(&slug).iter().any(|j| j.label == *name && j.status == "running") {
            return Err("Wait for the action to finish.".into());
        }
        Some(matches[0].0)
    } else { None };
    let updated = if let Some(draft) = draft {
    let name = match &draft {
        JobDraft::Action { name, .. } | JobDraft::Housekeeping { name, .. } => name.trim().to_owned(),
    };
    if name.is_empty() || name.chars().any(char::is_control) {
        return Err("Enter a job name.".into());
    }
    if cfg.actions.iter().enumerate().any(|(i,a)| (housekeeping || Some(i) != index) && a.name.eq_ignore_ascii_case(&name))
        || cfg.housekeeping.iter().enumerate().any(|(i,h)| (!housekeeping || Some(i) != index) && h.name.eq_ignore_ascii_case(&name))
        || cfg.deploy.iter().any(|d| d.name.eq_ignore_ascii_case(&name)) {
        return Err("Choose a unique job name for this project.".into());
    }
    let root = Path::new(&cfg.project.root);
    let (section, fields) = match draft {
        JobDraft::Action { command, cwd, confirm, readonly, detached, timeout_minutes, .. } => {
            let program = command.first().ok_or("Enter a program.")?;
            if program.trim().is_empty() || program != program.trim() || command.iter().any(|v| v.contains('\0')) {
                return Err("Enter a program and separate arguments.".into());
            }
            if matches!(timeout_minutes, Some(0) | Some(1441..)) || (detached && timeout_minutes.is_some()) {
                return Err("Use a timeout of 1–1440 minutes for a non-detached job.".into());
            }
            if let Some(dir) = &cwd {
                let resolved = root.join(dir);
                ensure_inside(&cfg, &resolved)?;
                if !resolved.is_dir() { return Err("Working folder does not exist.".into()); }
            }
            let action = config::Action { name, command, cwd, confirm: Some(confirm), readonly, detached, timeout_minutes };
            ("actions", toml::to_string(&action).map_err(|e| e.to_string())?)
        }
        JobDraft::Housekeeping { source, pattern, dest, .. } => {
            if source.trim().is_empty() || dest.trim().is_empty() || pattern.trim().is_empty() {
                return Err("Enter source, pattern and destination.".into());
            }
            plain_filename(&pattern)?;
            let src = root.join(&source);
            let dst = root.join(&dest);
            ensure_inside(&cfg, &src)?;
            ensure_inside(&cfg, &dst)?;
            if !src.is_dir() || (dst.exists() && !dst.is_dir()) {
                return Err("Choose an existing source folder and a valid destination folder.".into());
            }
            if src == dst || (dst.exists() && src.canonicalize().ok() == dst.canonicalize().ok()) {
                return Err("Choose a different destination folder.".into());
            }
            let source_glob = Path::new(&source).join(pattern).to_string_lossy().into_owned();
            let task = config::Housekeeping { name, kind: "move_glob".into(), source_glob, dest,
                confirm: true, undo: true };
            ("housekeeping", toml::to_string(&task).map_err(|e| e.to_string())?)
        }
    };
    if let Some(i) = index {
        patch_action(&raw, section, i, Some(&fields))?
    } else {
        format!("{raw}\n\n[[{section}]]\n{fields}\n")
    }
    } else {
        patch_action(&raw, if housekeeping { "housekeeping" } else { "actions" }, index.ok_or("Missing job.")?, None)?
    };
    let (_, validation) = parse_and_validate(&updated)?;
    if !validation.ok { return Err(validation.errors.join("\n")); }
    if std::fs::read_to_string(&path).map_err(|e| e.to_string())? != raw {
        return Err("Project configuration changed. Try again.".into());
    }
    for suffix in ["bak", "tmp"] {
        let companion = path.with_extension(format!("toml.{suffix}"));
        if let Ok(meta) = companion.symlink_metadata() {
            if !meta.is_file() || suffix == "tmp" {
                return Err(format!("Check {} before saving.", companion.display()));
            }
        }
    }
    write_with_backup(&path, &updated)
}

#[tauri::command]
fn add_project_folder(slug: String, name: String, folder: String, create: bool) -> Result<(), String> {
    let _guard = CONFIG_EDIT.lock().map_err(|_| "Restart AIDE to edit configuration.")?;
    let (path, raw, cfg) = editable_config(&slug)?;
    let name = name.trim();
    let folder = folder.trim();
    if name.is_empty() || folder.is_empty() || name.chars().any(char::is_control) {
        return Err("Enter a tab name and folder.".into());
    }
    if cfg.tabs.iter().any(|t| t.name.eq_ignore_ascii_case(name)) {
        return Err("That tab name is already in use.".into());
    }
    let root = PathBuf::from(&cfg.project.root);
    let target = root.join(folder);
    if create {
        plain_filename(folder)?;
        if !root.is_dir() || target.parent() != Some(root.as_path()) {
            return Err("Enter one new folder name under the project root.".into());
        }
        ensure_inside(&cfg, &root)?;
    } else if !target.is_dir() {
        return Err("Existing folder not found.".into());
    }
    ensure_inside(&cfg, &target)?;
    let resolved = if create {
        root.canonicalize().map_err(|e| e.to_string())?.join(folder)
    } else {
        target.canonicalize().map_err(|e| e.to_string())?
    };
    if !whitelist_roots(&cfg).iter().filter_map(|r| r.canonicalize().ok()).any(|r| resolved.starts_with(r)) {
        return Err("Choose a folder inside an allowed project root.".into());
    }
    for tab in &cfg.tabs {
        if root.join(&tab.path).canonicalize().ok().as_ref() == Some(&resolved) {
            return Err(format!("Already linked as {}.", tab.name));
        }
    }
    let updated = format!("{raw}\n\n[[tabs]]\nname = {}\npath = {}\nkind = \"files\"\n",
        toml::Value::String(name.into()), toml::Value::String(folder.into()));
    let (_, validation) = parse_and_validate(&updated)?;
    if !validation.ok { return Err(validation.errors.join("\n")); }
    if std::fs::read_to_string(&path).map_err(|e| e.to_string())? != raw {
        return Err("Project configuration changed. Try again.".into());
    }
    if create { std::fs::create_dir(&target).map_err(|e| format!("Cannot create folder: {e}"))?; }
    if let Err(error) = write_with_backup(&path, &updated) {
        if create && std::fs::remove_dir(&target).is_err() {
            return Err(format!("{error}. The new folder remains on disk."));
        }
        return Err(error);
    }
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .on_window_event(handoff::window_event)
        .invoke_handler(tauri::generate_handler![
            handoff::choose_attachments, handoff::mail_summary, handoff::create_outgoing, handoff::attach_outgoing, handoff::handoff_references,
            workspace::choose_workspace, workspace::workspace_plan, workspace::finish_workspace,
            list_projects, project_ignore_rules, setup_project_layout, checklist_setup::checklist_options, checklist_setup::choose_checklist, get_project_state, task_change, checklist_done, checklist_skip, checklist_toggle, add_project_folder, add_project_job, action_details, change_project_action,
            add_milestone, quick_capture, capture_note, snippets_list, snippets_save, snippets_update, snippets_delete,
            list_tab_files, preview_tab_file, list_shared, preview_shared_file,
            move_shared, move_tab_file, rename_file, save_file,
            file_contents, file_path, archive_file, restore_file,
            run_action, deploy_dry_run, deploy_run, list_jobs, job_log,
            run_housekeeping, undo_housekeeping,
            notifications_list, notifications_poll, notifications_mark_read, notifications_clear, notifications_dismiss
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
    fn snippet_remove_update_and_seed_once() {
        let mut list = vec![
            Snippet { id: "seed-a".into(), title: "A".into(), body: "a".into(),
                tags: vec![], project: "aide".into() },
            Snippet { id: "s1".into(), title: "B".into(), body: "b".into(),
                tags: vec![], project: "frank".into() },
        ];
        assert!(remove_snippet(&mut list, "seed-a"));
        assert_eq!(list.len(), 1);
        assert!(!remove_snippet(&mut list, "seed-a"));
        assert!(update_snippet(&mut list, "s1", " B2 ", "b2", vec!["x".into()]));
        assert_eq!(list[0].title, "B2");
        assert_eq!(list[0].project, "frank"); // edit preserves id/project/order
        assert!(!update_snippet(&mut list, "gone", "t", "b", vec![]));
        assert!(should_seed_snippets(false, false));
        assert!(!should_seed_snippets(false, true)); // deleted seeds stay deleted
        assert!(!should_seed_snippets(true, false));
    }
    #[test]
    fn milestone_name_parse() {
        // exercised via milestone_files on missing dir = empty, no panic
        assert!(milestone_files(Path::new("/nonexistent-aide-test")).is_empty());
    }
}
