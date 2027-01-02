use crate::config;
use crate::config::{parse_and_validate, whitelist_roots, Config};
use crate::filesystem::{ensure_inside, plain_filename, managed};
use crate::models::{JobDraft, SavedJob};
use crate::services::jobs;
use std::path::{Path, PathBuf};

pub(crate) static CONFIG_EDIT: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(crate) fn editable_config(slug: &str) -> Result<(PathBuf, String, Config), String> {
    let dir = managed::config_root()?;
    let mut matches = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("toml")
            || entry.file_name() == "example.toml"
            || !entry.file_type().map_err(|e| e.to_string())?.is_file()
        {
            continue;
        }
        let raw = crate::filesystem::read_config(&dir, &path)?;
        if let Ok((cfg, _)) = parse_and_validate(&raw) {
            if cfg.project.slug == slug {
                matches.push((path, raw, cfg));
            }
        }
    }
    if matches.len() != 1 {
        return Err("Select a project with a unique configuration.".into());
    }
    Ok(matches.remove(0))
}

pub(crate) fn action_details(
    slug: String,
    name: String,
    housekeeping: bool,
) -> Result<SavedJob, String> {
    let (_, _, cfg) = editable_config(&slug)?;
    if housekeeping {
        cfg.housekeeping
            .into_iter()
            .find(|h| h.name == name)
            .map(SavedJob::Housekeeping)
    } else {
        cfg.actions
            .into_iter()
            .find(|a| a.name == name)
            .map(SavedJob::Action)
    }
    .ok_or_else(|| "Job missing. Refresh the project.".into())
}

pub(crate) fn change_project_action(
    slug: String,
    original: SavedJob,
    draft: Option<JobDraft>,
) -> Result<(), String> {
    if let Some(job) = &draft {
        if matches!(job, JobDraft::Housekeeping { .. })
            != matches!(&original, SavedJob::Housekeeping(_))
        {
            return Err("Job type changed.".into());
        }
    }
    save_job(slug, draft, Some(original))
}

pub(crate) fn add_project_job(slug: String, draft: JobDraft) -> Result<(), String> {
    save_job(slug, Some(draft), None)
}

fn patch_action(
    raw: &str,
    section: &str,
    index: usize,
    fields: Option<&str>,
) -> Result<String, String> {
    use toml_edit::DocumentMut;
    let mut doc = raw.parse::<DocumentMut>().map_err(|e| e.to_string())?;
    let keys: &[&str] = if section == "housekeeping" {
        &["name", "kind", "source_glob", "dest", "confirm", "undo"]
    } else {
        &[
            "name",
            "command",
            "cwd",
            "confirm",
            "readonly",
            "detached",
            "timeout_minutes",
        ]
    };
    let actions = doc.get_mut(section).ok_or("Missing job section.")?;
    if let Some(tables) = actions.as_array_of_tables_mut() {
        let row = tables.get_mut(index).ok_or("Action missing.")?;
        if let Some(text) = fields {
            let replacement = text.parse::<DocumentMut>().map_err(|e| e.to_string())?;
            for &key in keys {
                if let Some(value) = replacement.get(key) {
                    let mut new = value.clone();
                    if let (Some(old), Some(v)) =
                        (row.get(key).and_then(|x| x.as_value()), new.as_value_mut())
                    {
                        *v.decor_mut() = old.decor().clone();
                    }
                    row.insert(key, new);
                } else {
                    row.remove(key);
                }
            }
        } else {
            tables.remove(index);
        }
    } else if let Some(array) = actions.as_array_mut() {
        let row = array
            .get_mut(index)
            .and_then(|v| v.as_inline_table_mut())
            .ok_or("Expected an inline action.")?;
        if let Some(text) = fields {
            let replacement = text.parse::<DocumentMut>().map_err(|e| e.to_string())?;
            for &key in keys {
                if let Some(value) = replacement.get(key).and_then(|v| v.as_value()) {
                    row.insert(key, value.clone());
                } else {
                    row.remove(key);
                }
            }
        } else {
            array.remove(index);
        }
    } else {
        return Err("Unsupported action configuration.".into());
    }
    Ok(doc.to_string())
}

fn save_job(
    slug: String,
    draft: Option<JobDraft>,
    original: Option<SavedJob>,
) -> Result<(), String> {
    let _guard = CONFIG_EDIT
        .lock()
        .map_err(|_| "Restart AIDE to edit configuration.")?;
    let (path, raw, cfg) = editable_config(&slug)?;
    let housekeeping = matches!(&original, Some(SavedJob::Housekeeping(_)));
    let index = if let Some(old) = &original {
        let (name, rows) = match old {
            SavedJob::Action(a) => (
                &a.name,
                cfg.actions
                    .iter()
                    .map(|v| (&v.name, serde_json::to_value(v)))
                    .collect::<Vec<_>>(),
            ),
            SavedJob::Housekeeping(h) => (
                &h.name,
                cfg.housekeeping
                    .iter()
                    .map(|v| (&v.name, serde_json::to_value(v)))
                    .collect::<Vec<_>>(),
            ),
        };
        let matches: Vec<_> = rows
            .into_iter()
            .enumerate()
            .filter(|(_, (n, _))| *n == name)
            .collect();
        if matches.len() != 1
            || matches[0].1 .1.as_ref().map_err(|e| e.to_string())?
                != &serde_json::to_value(old).map_err(|e| e.to_string())?
        {
            return Err("Action changed. Refresh and reopen the menu.".into());
        }
        if jobs::list_jobs(&slug)
            .iter()
            .any(|j| j.label == *name && j.status == "running")
        {
            return Err("Wait for the action to finish.".into());
        }
        Some(matches[0].0)
    } else {
        None
    };
    let updated = if let Some(draft) = draft {
        let name = match &draft {
            JobDraft::Action { name, .. } | JobDraft::Housekeeping { name, .. } => {
                name.trim().to_owned()
            }
        };
        if name.is_empty() || name.chars().any(char::is_control) {
            return Err("Enter a job name.".into());
        }
        if cfg
            .actions
            .iter()
            .enumerate()
            .any(|(i, a)| (housekeeping || Some(i) != index) && a.name.eq_ignore_ascii_case(&name))
            || cfg.housekeeping.iter().enumerate().any(|(i, h)| {
                (!housekeeping || Some(i) != index) && h.name.eq_ignore_ascii_case(&name)
            })
            || cfg
                .deploy
                .iter()
                .any(|d| d.name.eq_ignore_ascii_case(&name))
        {
            return Err("Choose a unique job name for this project.".into());
        }
        let root = Path::new(&cfg.project.root);
        let (section, fields) = match draft {
            JobDraft::Action {
                command,
                cwd,
                confirm,
                readonly,
                detached,
                timeout_minutes,
                ..
            } => {
                let program = command.first().ok_or("Enter a program.")?;
                if program.trim().is_empty()
                    || program != program.trim()
                    || command.iter().any(|v| v.contains('\0'))
                {
                    return Err("Enter a program and separate arguments.".into());
                }
                if matches!(timeout_minutes, Some(0) | Some(1441..))
                    || (detached && timeout_minutes.is_some())
                {
                    return Err("Use a timeout of 1–1440 minutes for a non-detached job.".into());
                }
                if let Some(dir) = &cwd {
                    let resolved = root.join(dir);
                    ensure_inside(&cfg, &resolved)?;
                    if !resolved.is_dir() {
                        return Err("Working folder does not exist.".into());
                    }
                }
                let action = config::Action {
                    name,
                    command,
                    cwd,
                    confirm: Some(confirm),
                    readonly,
                    detached,
                    timeout_minutes,
                };
                (
                    "actions",
                    toml::to_string(&action).map_err(|e| e.to_string())?,
                )
            }
            JobDraft::Housekeeping {
                source,
                pattern,
                dest,
                ..
            } => {
                if source.trim().is_empty() || dest.trim().is_empty() || pattern.trim().is_empty() {
                    return Err("Enter source, pattern and destination.".into());
                }
                plain_filename(&pattern)?;
                let src = root.join(&source);
                let dst = root.join(&dest);
                ensure_inside(&cfg, &src)?;
                ensure_inside(&cfg, &dst)?;
                if !src.is_dir() || (dst.exists() && !dst.is_dir()) {
                    return Err(
                        "Choose an existing source folder and a valid destination folder.".into(),
                    );
                }
                if src == dst
                    || (dst.exists() && src.canonicalize().ok() == dst.canonicalize().ok())
                {
                    return Err("Choose a different destination folder.".into());
                }
                let source_glob = Path::new(&source)
                    .join(pattern)
                    .to_string_lossy()
                    .into_owned();
                let task = config::Housekeeping {
                    name,
                    kind: "move_glob".into(),
                    source_glob,
                    dest,
                    confirm: true,
                    undo: true,
                };
                (
                    "housekeeping",
                    toml::to_string(&task).map_err(|e| e.to_string())?,
                )
            }
        };
        if let Some(i) = index {
            patch_action(&raw, section, i, Some(&fields))?
        } else {
            format!("{raw}\n\n[[{section}]]\n{fields}\n")
        }
    } else {
        patch_action(
            &raw,
            if housekeeping {
                "housekeeping"
            } else {
                "actions"
            },
            index.ok_or("Missing job.")?,
            None,
        )?
    };
    let (_, validation) = parse_and_validate(&updated)?;
    if !validation.ok {
        return Err(validation.errors.join("\n"));
    }
    if crate::filesystem::read_config(&managed::config_root()?, &path)? != raw {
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
    managed::routed::Files::open(&cfg)?.save_config(&path, &raw, &updated)
}

pub(crate) fn add_project_folder(
    slug: String,
    name: String,
    folder: String,
    create: bool,
) -> Result<(), String> {
    let _guard = CONFIG_EDIT
        .lock()
        .map_err(|_| "Restart AIDE to edit configuration.")?;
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
    if !whitelist_roots(&cfg)
        .iter()
        .filter_map(|r| r.canonicalize().ok())
        .any(|r| resolved.starts_with(r))
    {
        return Err("Choose a folder inside an allowed project root.".into());
    }
    for tab in &cfg.tabs {
        if root.join(&tab.path).canonicalize().ok().as_ref() == Some(&resolved) {
            return Err(format!("Already linked as {}.", tab.name));
        }
    }
    let updated = format!(
        "{raw}\n\n[[tabs]]\nname = {}\npath = {}\nkind = \"files\"\n",
        toml::Value::String(name.into()),
        toml::Value::String(folder.into())
    );
    let (_, validation) = parse_and_validate(&updated)?;
    if !validation.ok {
        return Err(validation.errors.join("\n"));
    }
    if crate::filesystem::read_config(&managed::config_root()?, &path)? != raw {
        return Err("Project configuration changed. Try again.".into());
    }
    let files = managed::routed::Files::open(&cfg)?;
    let created = if create { Some(files.new_folder(&target)?) } else { None };
    if let Err(error) = files.save_config(&path, &raw, &updated) {
        if let Some(folder) = created {
            if managed::config_root().and_then(|dir| crate::filesystem::read_config(&dir, &path)).ok().as_ref() != Some(&raw) {
                return Err(format!("{error}. Configuration uncertain. Kept {}.", target.display()));
            }
            files.rollback_folder(folder).map_err(|e| {
                format!("{error}. Could not remove {}: {e}", target.display())
            })?;
        }
        return Err(error);
    }
    Ok(())
}
