use crate::config::Config;
use crate::filesystem::{
    checked_folder, ensure_inside, exchange_root, milestone_dir, managed::routed::Files, SHARED_FOLDERS,
};
use crate::models::{ProjectInfo, ProjectState};
use crate::services::checklist::project_state;
use crate::services::checklist_setup;
use crate::storage::{find_config, load_configs};
use std::path::{Path, PathBuf};

const LOCAL_RULES: [&str; 12] = [
    "*.bak",
    "*.bak-*",
    "/AGENTS.md",
    "/TODO.md",
    "/context/",
    "/skills/",
    "/incoming/",
    "/outgoing/",
    "/drafts/",
    "/approved/",
    "/archive/",
    "/milestones/",
];

fn ignore_target(cfg: &Config) -> Result<PathBuf, String> {
    let root = Path::new(&cfg.project.root);
    let path = root.join(".gitignore");
    ensure_inside(cfg, &path)?;
    if let Ok(meta) = std::fs::symlink_metadata(&path) {
        if !meta.is_file() {
            return Err("Expected a regular .gitignore file.".into());
        }
    }
    Ok(path)
}

fn missing_rules(cfg: &Config) -> Result<Vec<String>, String> {
    let path = ignore_target(cfg)?;
    let root = path.parent().ok_or("Missing project root.")?;
    if !root.join(".git").exists() {
        return Ok(vec![]);
    }
    let probes: Vec<String> = LOCAL_RULES
        .iter()
        .map(|rule| match *rule {
            "*.bak" => "TODO.md.bak".into(),
            "*.bak-*" => "TODO.md.bak-1".into(),
            _ => rule.trim_start_matches('/').to_string(),
        })
        .collect();
    let mut git = std::process::Command::new("git");
    crate::platform::hide_console(&mut git);
    let result = git
        .current_dir(root)
        .args(["check-ignore", "--no-index", "-z", "--"])
        .args(&probes)
        .output();
    let ignored = match result {
        Ok(out) if matches!(out.status.code(), Some(0) | Some(1)) => {
            String::from_utf8_lossy(&out.stdout).into_owned()
        }
        _ => {
            let raw = if path.exists() {
                std::fs::read_to_string(&path).map_err(|e| e.to_string())?
            } else {
                String::new()
            };
            return Ok(LOCAL_RULES
                .iter()
                .filter(|rule| !raw.lines().any(|l| l.trim() == **rule))
                .map(|rule| rule.to_string())
                .collect());
        }
    };
    Ok(LOCAL_RULES
        .iter()
        .zip(probes)
        .filter_map(|(rule, probe)| {
            if ignored.split('\0').any(|p| p == probe) {
                None
            } else {
                Some(rule.to_string())
            }
        })
        .collect())
}

pub(crate) fn project_ignore_rules(slug: String, add: bool) -> Result<Vec<String>, String> {
    let cfg = find_config(&slug)?;
    let rules = missing_rules(&cfg)?;
    if !add || rules.is_empty() {
        return Ok(rules);
    }
    let path = ignore_target(&cfg)?;
    let existing = path.try_exists().map_err(|e| e.to_string())?;
    let mut raw = if existing {
        std::fs::read_to_string(&path).map_err(|e| e.to_string())?
    } else {
        String::new()
    };
    let original = raw.clone();
    for suffix in [".bak", ".tmp"] {
        let sibling = path.with_file_name(format!(".gitignore{suffix}"));
        ensure_inside(&cfg, &sibling)?;
        if sibling.symlink_metadata().is_ok() {
            return Err(format!(
                "{} already exists. Keep it safe before retrying.",
                sibling.display()
            ));
        }
    }
    let newline = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    if !raw.is_empty() && !raw.ends_with('\n') {
        raw.push_str(newline);
    }
    raw.push_str("# AIDE local workspace");
    raw.push_str(newline);
    raw.push_str(&rules.join(newline));
    raw.push_str(newline);
    if existing {
        Files::open(&cfg)?.edit(&path, &original, &raw, None, "ignore rules")?;
    } else {
        Files::open(&cfg)?.create(&path, &raw, "ignore rules")?;
    }
    Ok(vec![])
}
pub(crate) fn setup_project_layout(slug: String) -> Result<(), String> {
    let cfg = find_config(&slug)?;
    let root = Path::new(&cfg.project.root);
    if !root.is_dir() {
        return Err("Project root is missing.".into());
    }
    let mut created = Vec::new();
    setup_layout(&cfg, root, &mut created).map_err(|e| format!(
        "Setup stopped at {}. Created entries remain: {}. {e}", root.display(),
        if created.is_empty() { "none".to_owned() } else { created.join(", ") }
    ))
}

fn setup_layout(cfg: &Config, root: &Path, created: &mut Vec<String>) -> Result<(), String> {
    let mut prepare = |base: &Path, folder: &str| -> Result<(), String> {
        let path = checked_folder(cfg, base, folder, false)?;
        if !path.try_exists().map_err(|e| e.to_string())? {
            Files::open(cfg)?.folder(base, folder)
                .map_err(|e| format!("Check {} and its parent folders: {e}", path.display()))?;
            created.push(path.display().to_string());
        }
        Ok(())
    };
    if checklist_setup::selected(cfg).1 == "AIDE/TODO.md" {
        prepare(root, "AIDE")?;
    }
    for folder in [
        "incoming",
        "incoming/read",
        "outgoing",
        "outgoing/read",
        "context",
        "skills",
        "context/milestones",
        "drafts",
        "approved",
        "archive",
    ] {
        if folder == "context/milestones" && milestone_dir(root) != folder {
            continue;
        }
        prepare(root, folder)?;
    }
    if cfg.shared.is_some() {
        for folder in SHARED_FOLDERS {
            prepare(Path::new(&exchange_root(cfg)), folder)?;
        }
    }
    for (name, body) in [
        (
            "README.md",
            "# Start here\n\nDescribe the project and link to TODO.md.\n",
        ),
        (
            "INSTRUCTIONS.md",
            "# Instructions\n\nRecord project conventions and review steps here.\n",
        ),
        (
            "AGENTS.md",
            "# Assistant rules\n\nAsk for approval before making changes.\n",
        ),
        ("TODO.md", "# TODO\n\n## Now\n\n## Capture\n"),
    ] {
        let path = if name == "TODO.md" {
            checklist_setup::selected(cfg).0
        } else {
            root.join(name)
        };
        ensure_inside(cfg, &path)?;
        if !path.try_exists().map_err(|e| e.to_string())? {
            Files::open(cfg)?.create(&path, body, "project starter").map_err(|e| format!("{}: {e}", path.display()))?;
            created.push(path.display().to_string());
        } else if !path.is_file() {
            return Err(format!("Expected a file at {}", path.display()));
        }
    }
    Ok(())
}

pub(crate) fn list_projects() -> Vec<ProjectInfo> {
    load_configs().into_iter().map(|(_, i)| i).collect()
}

pub(crate) fn get_project_state(
    slug: String,
    milestone: Option<u32>,
) -> Result<ProjectState, String> {
    Ok(project_state(&find_config(&slug)?, milestone))
}
