use crate::filesystem::{checked_read_path, read_config, RootClass, LeafState};
use crate::config::{parse_and_validate, Config};
use crate::models::{ProjectInfo, Snippet};
use std::path::{Path, PathBuf};

/// Sanitized template seeded on first run (installed build, no dev configs).
pub(crate) const EXAMPLE_CONFIG: &str = include_str!("../../../configs/example.toml");

pub(crate) fn appdata_config_dir() -> Option<PathBuf> {
    std::env::var("APPDATA")
        .ok()
        .map(|app| PathBuf::from(app).join("AIDE").join("configs"))
}

/// True when dir holds at least one real project config (not the template).
fn dir_has_project_config(dir: &Path) -> bool {
    let Ok(dir) = checked_read_path(dir, dir, RootClass::AideData, LeafState::Directory) else { return false; };
    std::fs::read_dir(&dir)
        .map(|rd| {
            rd.flatten().any(|e| {
                let p = e.path();
                p.extension().map(|x| x == "toml").unwrap_or(false)
                    && p.file_name().map(|x| x != "example.toml").unwrap_or(false)
                    && checked_read_path(&dir, &p, RootClass::AideData, LeafState::File).is_ok()
            })
        })
        .unwrap_or(false)
}

/// Resolution order: AIDE_CONFIG_DIR (caller) > %APPDATA%\\AIDE\\configs when
/// it has project configs > dev-tree configs/ > %APPDATA%\\AIDE\\configs
/// (first-run fallback, seeded by caller) > dev path.
pub(crate) fn pick_config_dir(
    dev: PathBuf,
    dev_exists: bool,
    appdata: Option<PathBuf>,
    appdata_has_projects: bool,
) -> PathBuf {
    if appdata_has_projects {
        if let Some(app) = appdata {
            return app;
        }
    }
    if dev_exists {
        return dev;
    }
    appdata.unwrap_or(dev)
}

/// First run: create the config dir and seed example.toml. Never overwrites.
fn ensure_first_run_config(dir: &Path) {
    if let Err(error) = crate::filesystem::managed::seed_config(dir) {
        eprintln!("Cannot prepare the example configuration: {error}");
    }
}

pub(crate) fn config_dir() -> PathBuf {
    if let Ok(d) = std::env::var("AIDE_CONFIG_DIR") {
        return PathBuf::from(d);
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("configs");
    let appdata = appdata_config_dir();
    let has = appdata
        .as_deref()
        .map(dir_has_project_config)
        .unwrap_or(false);
    let picked = pick_config_dir(dev.clone(), dev.exists(), appdata.clone(), has);
    // Installed build fell back to APPDATA: seed it so first run has a template.
    if Some(&picked) == appdata.as_ref() && !dev.exists() {
        ensure_first_run_config(&picked);
    }
    picked
}

pub(crate) fn data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("AIDE_DATA_DIR") {
        return PathBuf::from(d);
    }
    if let Ok(app) = std::env::var("APPDATA") {
        return PathBuf::from(app).join("AIDE");
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join(".aide-data")
}

pub(crate) fn load_configs() -> Vec<(Config, ProjectInfo)> {
    let mut out = Vec::new();
    let Ok(dir) = crate::filesystem::managed::config_root() else { return out; };
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let p = e.path();
            // example.toml is the tracked sanitized template, not a project.
            if p.file_name().map(|x| x == "example.toml").unwrap_or(false) {
                continue;
            }
            if p.extension().map(|x| x == "toml").unwrap_or(false) {
                if let Ok(text) = read_config(&dir, &p) {
                    match parse_and_validate(&text) {
                        Ok((cfg, v)) => out.push((
                            cfg.clone(),
                            ProjectInfo {
                                slug: cfg.project.slug.clone(),
                                name: cfg.project.name.clone(),
                                ok: v.ok,
                                warnings: v.warnings,
                                errors: v.errors,
                            },
                        )),
                        Err(err) => out.push((
                            Config::default(),
                            ProjectInfo {
                                slug: p.file_stem().unwrap_or_default().to_string_lossy().into(),
                                name: p.file_name().unwrap_or_default().to_string_lossy().into(),
                                ok: false,
                                warnings: vec![],
                                errors: vec![err],
                            },
                        )),
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| a.1.name.cmp(&b.1.name));
    out
}

pub(crate) fn find_config(slug: &str) -> Result<Config, String> {
    load_configs()
        .into_iter()
        .find(|(c, _)| c.project.slug == slug)
        .map(|(c, _)| c)
        .ok_or_else(|| format!("No config for {slug}"))
}

// --- Snippets: global store in data dir, seed-once when file absent. ---

fn snippets_path() -> PathBuf {
    data_dir().join("snippets.json")
}
fn snippets_seeded_path() -> PathBuf {
    data_dir().join(".snippets-seeded")
}
/// Seed suggestions once ever: a deleted seed must never come back,
/// even if snippets.json is later removed.
pub(crate) fn should_seed_snippets(file_exists: bool, seeded_marker: bool) -> bool {
    !file_exists && !seeded_marker
}
pub(crate) fn remove_snippet(list: &mut Vec<Snippet>, id: &str) -> bool {
    let before = list.len();
    list.retain(|s| s.id != id);
    list.len() != before
}
pub(crate) fn update_snippet(
    list: &mut [Snippet],
    id: &str,
    title: &str,
    body: &str,
    tags: Vec<String>,
) -> bool {
    match list.iter_mut().find(|s| s.id == id) {
        Some(s) => {
            s.title = title.trim().into();
            s.body = body.into();
            s.tags = tags;
            true
        }
        None => false,
    }
}

pub(crate) fn load_snippets() -> Vec<Snippet> {
    let p = snippets_path();
    if should_seed_snippets(p.exists(), snippets_seeded_path().exists()) {
        let seeds = vec![
            Snippet {
                id: "seed-cargo-path".into(),
                title: "Cargo PATH (PowerShell)".into(),
                body: "$env:Path += \";$env:USERPROFILE\\.cargo\\bin\"".into(),
                tags: vec!["rust".into(), "powershell".into()],
                project: "aide".into(),
            },
            Snippet {
                id: "seed-tauri-dev".into(),
                title: "Run AIDE dev".into(),
                body: "cd C:\\srv\\workspace\\AIDE; npm run tauri dev".into(),
                tags: vec!["aide".into(), "tauri".into()],
                project: "aide".into(),
            },
        ];
        let _ = save_snippets(&seeds);
        return seeds;
    }
    if !p.exists() {
        return Vec::new();
    }
    std::fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub(crate) fn save_snippets(list: &[Snippet]) -> Result<(), String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    let tmp = dir.join("snippets.json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, snippets_path()).map_err(|e| e.to_string())?;
    let _ = std::fs::write(snippets_seeded_path(), "seeded\n");
    Ok(())
}
