use serde::{Deserialize, Serialize};
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct Project { pub name: String, pub slug: String, pub root: String,
    #[serde(default)] pub id: Option<uuid::Uuid>,
    #[serde(default)] pub accent: Option<String>,
    #[serde(default)] pub extra_roots: Vec<String> }

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct Tab { pub name: String, pub path: String, pub kind: String,
    #[serde(default)] pub readonly: bool, #[serde(default)] pub sort: Option<String>,
    #[serde(default)] pub watch: bool }

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct Action { pub name: String, pub command: Vec<String>,
    #[serde(default)] pub cwd: Option<String>, #[serde(default)] pub confirm: Option<bool>,
    #[serde(default)] pub readonly: bool,
    #[serde(default)] pub timeout_minutes: Option<u64>,
    /// Long-lived GUI apps: spawn, log, don't wait (e.g. Unity).
    #[serde(default)] pub detached: bool }

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct Deploy { pub name: String, pub source: String, pub target: String,
    pub newer_only: bool, pub confirm: bool, pub dry_run_first: bool,
    #[serde(default)] pub exclude: Vec<String>,
    /// Path to an existing ssh private key. AIDE passes it to ssh/scp
    /// with -i; it never reads, stores, or prompts for credentials.
    #[serde(default)] pub ssh_key: Option<String> }

/// move_glob housekeeping: move matching files, confirm, undoable.
#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct Housekeeping { pub name: String, pub kind: String,
    pub source_glob: String, pub dest: String,
    #[serde(default)] pub confirm: bool, #[serde(default)] pub undo: bool }

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct Milestones { pub pattern: String, pub range: [u32; 2], pub current: u32 }

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct Checklist { #[serde(default)] pub path: Option<String>,
    #[serde(default)] pub capture_section: Option<String>,
    #[serde(default)] pub milestones: Option<Milestones> }

/// Agent-shared exchange root (incoming/outgoing/archive under it).
#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct Shared { pub root: String }

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct Provenance { #[serde(default)] pub enabled: bool }

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct Config {
    pub schema_version: u32,
    pub project: Project,
    #[serde(default)] pub provenance: Provenance,
    #[serde(default)] pub extra_roots: Vec<String>,
    #[serde(default)] pub shared: Option<Shared>,
    #[serde(default)] pub tabs: Vec<Tab>,
    #[serde(default)] pub checklist: Option<Checklist>,
    #[serde(default)] pub actions: Vec<Action>,
    #[serde(default)] pub deploy: Vec<Deploy>,
    #[serde(default)] pub housekeeping: Vec<Housekeeping>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Validation { pub ok: bool, pub errors: Vec<String>, pub warnings: Vec<String> }

/// Normalize without touching disk: resolve `.`/`..` lexically.
pub fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => { out.pop(); }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub fn is_inside_whitelist(path: &Path, roots: &[PathBuf]) -> bool {
    let n = normalize(path);
    roots.iter().any(|r| { let rn = normalize(r); n == rn || n.starts_with(&rn) })
}

/// Whitelist: project root + extra_roots (top-level or under [project]).
pub fn whitelist_roots(cfg: &Config) -> Vec<PathBuf> {
    let mut roots = vec![PathBuf::from(&cfg.project.root)];
    roots.extend(cfg.extra_roots.iter().map(PathBuf::from));
    roots.extend(cfg.project.extra_roots.iter().map(PathBuf::from));
    roots
}

/// Shell interpreters are never valid action argv[0] (argv-only rule).
pub fn is_shell_program(argv0: &str) -> bool {
    let base = argv0.rsplit(['/', '\\']).next().unwrap_or("")
        .to_lowercase();
    let base = base.strip_suffix(".exe").unwrap_or(&base);
    ["cmd", "powershell", "pwsh", "sh", "bash", "zsh", "wscript", "cscript"]
        .contains(&base)
}

/// Parse deploy target "alias:/abs/path" or "user@host:/abs/path".
/// Host/alias and path charsets are restricted so the target can be
/// handed to ssh/scp argv (and one quoted remote find/mkdir) safely.
pub fn parse_deploy_target(target: &str) -> Result<(String, String), String> {
    let (host, path) = target.split_once(':')
        .ok_or_else(|| format!("deploy target must be host:/abs/path: {target}"))?;
    if host.is_empty() || !host.chars().all(|c| c.is_ascii_alphanumeric()
        || matches!(c, '.' | '-' | '_' | '@')) {
        return Err(format!("deploy target host not allowed: {host}"));
    }
    if !path.starts_with('/') || path.contains(['\'', '"', ';', '&', '|', '$', '`', '\\', '\n']) {
        return Err(format!("deploy target path must be absolute, plain chars: {path}"));
    }
    Ok((host.to_string(), path.trim_end_matches('/').to_string()))
}

pub fn validate(cfg: &Config) -> Validation {
    let mut v = Validation::default();
    if cfg.schema_version != 1 { v.errors.push(format!("schema_version: unsupported {}", cfg.schema_version)); }
    if cfg.project.name.is_empty() { v.errors.push("project.name required".into()); }
    if cfg.project.slug.is_empty() || !cfg.project.slug.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
        v.errors.push("project.slug must be [a-z0-9-]".into());
    }
    if cfg.project.root.is_empty() { v.errors.push("project.root required".into()); }
    if cfg.provenance.enabled && cfg.project.id.is_none() {
        v.errors.push("project.id UUID required when provenance is enabled".into());
    }
    let root = PathBuf::from(&cfg.project.root);
    let roots = whitelist_roots(cfg);
    if !root.exists() { v.warnings.push(format!("project.root missing (degraded): {}", cfg.project.root)); }
    let mut tab_names = std::collections::HashSet::new();
    for t in &cfg.tabs {
        if !tab_names.insert(&t.name) { v.errors.push(format!("duplicate tab name: {}", t.name)); }
        if !["files","markdown","images","checklist","log"].contains(&t.kind.as_str()) {
            v.errors.push(format!("tab {}: bad kind {}", t.name, t.kind));
        }
        let p = Path::new(&t.path);
        let resolved = if p.is_absolute() { p.to_path_buf() } else { root.join(p) };
        if !is_inside_whitelist(&resolved, &roots) {
            v.errors.push(format!("tab {}: path escapes whitelist: {}", t.name, t.path));
        }
    }
    if let Some(shared) = &cfg.shared {
        if shared.root.is_empty() {
            v.errors.push("shared.root required when [shared] present".into());
        } else if !is_inside_whitelist(Path::new(&shared.root), &roots) {
            v.errors.push(format!("shared.root escapes whitelist (add to extra_roots): {}", shared.root));
        } else if !Path::new(&shared.root).exists() {
            v.warnings.push(format!("shared.root missing (degraded): {}", shared.root));
        }
    }
    let mut act_names = std::collections::HashSet::new();
    for a in &cfg.actions {
        if !act_names.insert(&a.name) { v.errors.push(format!("duplicate action name: {}", a.name)); }
        if a.command.is_empty() { v.errors.push(format!("action {}: command must be non-empty argv array", a.name)); }
        if let Some(argv0) = a.command.first() {
            if is_shell_program(argv0) {
                v.errors.push(format!("action {}: shell interpreter not allowed (argv only): {}", a.name, argv0));
            }
        }
        if let Some(cwd) = &a.cwd {
            let p = Path::new(cwd);
            let resolved = if p.is_absolute() { p.to_path_buf() } else { root.join(p) };
            if !is_inside_whitelist(&resolved, &roots) {
                v.errors.push(format!("action {}: cwd escapes whitelist: {}", a.name, cwd));
            }
        }
    }
    for d in &cfg.deploy {
        if !d.newer_only { v.errors.push(format!("deploy {}: newer_only must be true in v1", d.name)); }
        if !d.confirm { v.errors.push(format!("deploy {}: confirm must be true in v1", d.name)); }
        if !d.dry_run_first { v.errors.push(format!("deploy {}: dry_run_first must be true in v1", d.name)); }
        if let Err(e) = parse_deploy_target(&d.target) {
            v.errors.push(format!("deploy {}: {e}", d.name));
        }
        let src = Path::new(&d.source);
        let resolved = if src.is_absolute() { src.to_path_buf() } else { root.join(src) };
        if !is_inside_whitelist(&resolved, &roots) {
            v.errors.push(format!("deploy {}: source escapes whitelist: {}", d.name, d.source));
        }
        if let Some(key) = &d.ssh_key {
            if key.is_empty() || key.contains(['"', '\'', '\n']) {
                v.errors.push(format!("deploy {}: ssh_key must be a plain path", d.name));
            }
        }
    }
    for h in &cfg.housekeeping {
        if h.kind != "move_glob" {
            v.errors.push(format!("housekeeping {}: bad kind {}", h.name, h.kind));
        }
        // source_glob = <dir>/<pattern>; dir + dest must be whitelisted.
        let (dir, _pat) = match h.source_glob.rsplit_once(['/', '\\']) {
            Some((d, p)) if !p.is_empty() => (d.to_string(), p.to_string()),
            _ => { v.errors.push(format!("housekeeping {}: source_glob must be dir/pattern", h.name));
                   (String::new(), String::new()) }
        };
        for (what, p) in [("source", dir.as_str()), ("dest", h.dest.as_str())] {
            if p.is_empty() { continue; }
            let path = Path::new(p);
            let resolved = if path.is_absolute() { path.to_path_buf() } else { root.join(path) };
            if !is_inside_whitelist(&resolved, &roots) {
                v.errors.push(format!("housekeeping {}: {what} escapes whitelist: {p}", h.name));
            }
        }
    }
    v.ok = v.errors.is_empty();
    v
}

pub fn parse_and_validate(text: &str) -> Result<(Config, Validation), String> {
    let cfg: Config = toml::from_str(text).map_err(|e| format!("TOML parse error: {e}"))?;
    let v = validate(&cfg);
    Ok((cfg, v))
}

#[cfg(test)]
mod tests {
    use super::*;
    const GOOD: &str = r#"
schema_version = 1
[project]
name = "Colony Drift"
slug = "colony-drift"
root = "C:\\srv\\workspace\\Colony Drift"
[[tabs]]
name = "LoreCodex"
path = "LoreCodex"
kind = "markdown"
[[actions]]
name = "Git status"
command = ["git", "status", "--short"]
readonly = true
"#;
    #[test] fn good_config_validates() {
        let (_, v) = parse_and_validate(GOOD).unwrap();
        assert!(v.ok, "{:?}", v.errors);
    }
    #[test] fn provenance_requires_explicit_project_uuid() {
        let (mut cfg, _) = parse_and_validate(GOOD).unwrap();
        cfg.provenance.enabled = true;
        assert!(!validate(&cfg).ok);
        cfg.project.id = Some(uuid::Uuid::new_v4());
        assert!(validate(&cfg).ok);
    }
    #[test] fn escape_refused() {
        let bad = GOOD.replace("LoreCodex\"\nkind", "..\\\\secret\"\nkind");
        let (_, v) = parse_and_validate(&bad).unwrap();
        assert!(!v.ok);
    }
    #[test] fn deploy_flags_enforced() {
        let bad = format!("{GOOD}\n[[deploy]]\nname=\"x\"\nsource=\"LoreCodex\"\ntarget=\"dagon:/tmp\"\nnewer_only=false\nconfirm=true\ndry_run_first=true\n");
        let (_, v) = parse_and_validate(&bad).unwrap();
        assert!(!v.ok);
    }
    #[test] fn shared_root_must_be_whitelisted() {
        let ok = format!("{}\n[shared]\nroot = \"C:\\\\srv\\\\shared\"\n",
            GOOD.replacen("schema_version = 1", "schema_version = 1\nextra_roots = [\"C:\\\\srv\\\\shared\"]", 1));
        let (_, v) = parse_and_validate(&ok).unwrap();
        assert!(v.ok, "{:?}", v.errors);
        let bad = format!("{GOOD}\n[shared]\nroot = \"C:\\\\srv\\\\shared\"\n");
        let (_, v) = parse_and_validate(&bad).unwrap();
        assert!(!v.ok);
    }
    #[test] fn shell_action_refused() {
        let bad = GOOD.replace("[\"git\", \"status\", \"--short\"]", "[\"powershell\", \"-c\", \"git status\"]");
        let (_, v) = parse_and_validate(&bad).unwrap();
        assert!(!v.ok, "{:?}", v.errors);
        assert!(is_shell_program("C:\\Windows\\System32\\cmd.exe"));
        assert!(!is_shell_program("git"));
    }
    #[test] fn deploy_target_parse() {
        assert_eq!(parse_deploy_target("dagon:/usr/share/nginx/html/cd-lore").unwrap(),
            ("dagon".into(), "/usr/share/nginx/html/cd-lore".into()));
        assert!(parse_deploy_target("root@dagon.example:/srv/x/").is_ok());
        assert!(parse_deploy_target("dagon:relative/path").is_err());
        assert!(parse_deploy_target("dagon:/x;rm -rf /").is_err());
        assert!(parse_deploy_target("evil host:/x").is_err());
        assert!(parse_deploy_target("no-colon").is_err());
    }
    #[test] fn whitelist_dotdot() {
        let roots = vec![PathBuf::from("/srv/project")];
        assert!(is_inside_whitelist(Path::new("/srv/project/a/b"), &roots));
        assert!(!is_inside_whitelist(Path::new("/srv/project/../secret"), &roots));
        assert!(!is_inside_whitelist(Path::new("/srv/project-evil/x"), &roots));
    }
}
