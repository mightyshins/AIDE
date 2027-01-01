use crate::config::parse_and_validate;
use crate::filesystem::{checked_folder, ensure_inside, milestone_dir, plain_filename};
use crate::services::settings::CONFIG_EDIT;
use crate::storage::{config_dir, load_configs};
use serde::Serialize;
use std::path::Path;

use std::fs;
use std::io::Write;

pub(crate) async fn choose_workspace() -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(crate::platform::pick_directory)
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        Err("Enter the absolute project path directly.".into())
    }
}

const FOLDERS: &[&str] = &[
    "incoming",
    "incoming/read",
    "outgoing",
    "outgoing/read",
    "context",
    "context/milestones",
    "skills",
    "drafts",
    "approved",
    "archive",
];
const DOCS: &[&str] = &[
    "PROJECT.md",
    "README.md",
    "INSTRUCTIONS.md",
    "AGENTS.md",
    "TODO.md",
];
const PROMPT: &str = "Read PROJECT.md first. Then read AGENTS.md, INSTRUCTIONS.md and TODO.md. Summarize the project goal, the next open task and anything that needs my approval. Wait for my go-ahead before making changes.";

#[derive(Serialize)]
pub struct Plan {
    missing: bool,
    existing: Vec<String>,
    introduction: String,
    prompt: String,
    milestone_folder: String,
    conflicts: Vec<String>,
    slug: String,
}

fn inspect(root: &Path, name: &str) -> Result<Plan, String> {
    if !root.is_absolute()
        || root.parent().is_none()
        || root
            .components()
            .any(|c| c == std::path::Component::ParentDir)
    {
        return Err("Choose an absolute project folder below a drive root without ..".into());
    }
    if name.trim().is_empty() || name.chars().any(char::is_control) {
        return Err("Enter a project name.".into());
    }
    let missing = !root.try_exists().map_err(|e| e.to_string())?;
    if !missing && !root.is_dir() {
        return Err("Choose a folder, not a file.".into());
    }
    let mut existing = Vec::new();
    let mut conflicts = Vec::new();
    let chosen = milestone_dir(root);
    for &base_entry in FOLDERS.iter().chain(DOCS) {
        let entry = if base_entry == "context/milestones" {
            chosen
        } else {
            base_entry
        };
        if root.join("skills").is_symlink() || root.join("context").is_symlink() {
            return Err("Use regular context and skills folders.".into());
        }
        if entry
            .split_once('/')
            .map(|(parent, _)| conflicts.iter().any(|c| c == parent))
            .unwrap_or(false)
        {
            continue;
        }
        let path = root.join(entry);
        match path.symlink_metadata() {
            Ok(meta) => {
                if meta.file_type().is_symlink()
                    || !path
                        .canonicalize()
                        .map_err(|e| e.to_string())?
                        .starts_with(root.canonicalize().map_err(|e| e.to_string())?)
                {
                    return Err(format!(
                        "Check {entry}: expected an entry inside the workspace."
                    ));
                }
                if (DOCS.contains(&entry) && !meta.is_file())
                    || (!DOCS.contains(&entry) && !meta.is_dir())
                {
                    conflicts.push(entry.to_owned());
                }
                existing.push(entry.to_owned());
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.to_string()),
        }
    }
    let projects = load_configs();
    if !missing
        && projects.iter().any(|(cfg, _)| {
            Path::new(&cfg.project.root).canonicalize().ok() == root.canonicalize().ok()
        })
    {
        return Err("This folder is already registered. Select it in the project picker.".into());
    }
    let base = name
        .to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    let base = if base.is_empty() {
        "project".to_string()
    } else {
        base
    };
    let slug = (1..)
        .map(|n| {
            if n == 1 {
                base.clone()
            } else {
                format!("{base}-{n}")
            }
        })
        .find(|slug| {
            !projects.iter().any(|(_, p)| p.slug == *slug)
                && !config_dir().join(format!("project-{slug}.toml")).exists()
        })
        .ok_or("Choose another project name.")?;
    let introduction = if existing.iter().any(|p| p == "PROJECT.md")
        && !conflicts.iter().any(|p| p == "PROJECT.md")
    {
        fs::read_to_string(root.join("PROJECT.md")).map_err(|e| e.to_string())?
    } else {
        format!("# {name}\n\n## Introduction\n\nDescribe the goal, current phase and first deliverable here.\n\n## Where to start\n\nRead PROJECT.md first, then AGENTS.md for assistant rules, INSTRUCTIONS.md for working conventions and TODO.md for current tasks. README.md is the public GitHub guide.\n\n## Layout\n\n- context/ holds reference material and context/milestones/ holds milestone checklists.\n- skills/ holds reusable workflows and templates.\n- drafts/ holds unfinished work.\n- approved/ holds accepted versions. archive/ holds superseded work.\n\n## Handoffs\n\n1. The project owner puts briefs and feedback in outgoing/. Recipients acknowledge them in outgoing/read/.\n2. Work in drafts/. Return numbered revisions to incoming/ for the owner.\n3. Opening leaves files in place. Mark as read moves a file into the same mailbox’s read/ folder.\n4. Confirm approval before moving accepted files to approved/ and closed work to archive/. Never overwrite a revision.\n")
    };
    let introduction = if existing.iter().any(|s| s == "PROJECT.md") {
        introduction
    } else {
        introduction.replace("context/milestones/", &format!("{chosen}/"))
    };
    Ok(Plan {
        missing,
        existing,
        conflicts,
        introduction,
        prompt: PROMPT.into(),
        milestone_folder: chosen.into(),
        slug,
    })
}

pub(crate) fn workspace_plan(
    folder: String,
    name: String,
    importing: bool,
) -> Result<Plan, String> {
    let plan = inspect(Path::new(&folder), name.trim())?;
    if importing && plan.missing {
        return Err("Add existing project needs an existing folder.".into());
    }
    if !importing
        && !plan.missing
        && std::fs::read_dir(&folder)
            .map_err(|e| e.to_string())?
            .next()
            .is_some()
    {
        return Err(
            "This folder contains files. Use Add existing project or select an empty folder."
                .into(),
        );
    }
    Ok(plan)
}

fn create_text(path: &Path, text: &str) -> Result<(), String> {
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
        .map_err(|e| format!("{}: {e}", path.display()))?;
    if let Err(e) = file
        .write_all(text.as_bytes())
        .and_then(|_| file.sync_all())
    {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(e.to_string());
    }
    Ok(())
}

pub(crate) fn finish_workspace(
    folder: String,
    name: String,
    slug: String,
    existing: Vec<String>,
    original: String,
    introduction: String,
    create: bool,
    importing: bool,
    renames: std::collections::BTreeMap<String, String>,
) -> Result<(), String> {
    let _guard = CONFIG_EDIT
        .lock()
        .map_err(|_| "Restart AIDE to edit configuration.")?;
    let root = Path::new(&folder);
    let name = name.trim();
    let plan = workspace_plan(folder.clone(), name.to_owned(), importing)?;
    if plan.slug != slug
        || plan.existing != existing
        || plan.missing != create
        || plan.introduction != original
    {
        return Err("The workspace changed. Go back and review the layout again.".into());
    }
    if introduction.trim().is_empty() {
        return Err("Enter an introduction.".into());
    }
    if !importing && !renames.is_empty() {
        return Err("Only existing workspaces can rename entries.".into());
    }
    if plan.conflicts.iter().any(|s| !renames.contains_key(s)) {
        return Err("Rename every conflicting entry before continuing.".into());
    }
    let mut pending = Vec::new();
    let mut targets = std::collections::HashSet::new();
    for (source, replacement) in &renames {
        if !existing.contains(source)
            || replacement.trim() != replacement
            || replacement.contains(':')
            || replacement.ends_with('.')
            || replacement.chars().any(char::is_control)
        {
            return Err(format!("Invalid new name for {source}."));
        }
        plain_filename(replacement)?;
        let src = root.join(source);
        let dest = src.with_file_name(replacement);
        if dest.symlink_metadata().is_ok() || !targets.insert(dest.to_string_lossy().to_lowercase())
        {
            return Err(format!("{replacement} already exists. Pick a unique name."));
        }
        if FOLDERS.iter().chain(DOCS).any(|entry| {
            root.join(entry)
                .to_string_lossy()
                .eq_ignore_ascii_case(&dest.to_string_lossy())
        }) || dest
            .to_string_lossy()
            .eq_ignore_ascii_case(&root.join(&plan.milestone_folder).to_string_lossy())
        {
            return Err(format!(
                "{replacement} is reserved by the workspace layout."
            ));
        }
        if renames
            .keys()
            .any(|parent| source.starts_with(format!("{parent}/").as_str()))
        {
            return Err("Rename the parent or the nested entry, not both.".into());
        }
        pending.push((src, dest));
    }
    if create {
        let parent = root.parent().ok_or("Choose a project folder.")?;
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        fs::create_dir(root).map_err(|e| e.to_string())?;
    }
    let canonical = root.canonicalize().map_err(|e| e.to_string())?;
    let mut raw = format!(
        "schema_version = 1\n\n[project]\nname = {}\nslug = {}\nroot = {}\n",
        toml::Value::String(name.into()),
        toml::Value::String(slug.clone()),
        toml::Value::String(folder.clone())
    );
    for (label, dir) in [
        ("Context", "context"),
        ("Milestones", plan.milestone_folder.as_str()),
        ("Skills", "skills"),
        ("Drafts", "drafts"),
        ("Approved", "approved"),
        ("Archive", "archive"),
    ] {
        raw.push_str(&format!("\n[[tabs]]\nname = \"{label}\"\npath = \"{dir}\"\nkind = \"markdown\"\nreadonly = {}\n",
            matches!(label, "Context" | "Approved" | "Archive")));
    }
    let local = root.join("AIDE/TODO.md");
    if root.join("AIDE").is_symlink() || local.is_symlink() {
        return Err("Check the AIDE folder and checklist for links.".into());
    }
    let todo = if !importing || (local.is_file() && !root.join("TODO.md").is_file()) {
        "AIDE/TODO.md"
    } else {
        "TODO.md"
    };
    raw.push_str(&format!(
        "\n[checklist]\npath = \"{todo}\"\ncapture_section = \"Capture\"\n"
    ));
    let introduction = if !importing {
        introduction.replace("TODO.md", todo)
    } else {
        introduction
    };
    let (cfg, validation) = parse_and_validate(&raw)?;
    if !validation.ok {
        return Err(validation.errors.join("\n"));
    }
    for (index, (src, dest)) in pending.iter().enumerate() {
        let result = (|| -> Result<(), String> {
            ensure_inside(&cfg, src)?;
            ensure_inside(&cfg, dest)?;
            if dest.symlink_metadata().is_ok()
                || src
                    .symlink_metadata()
                    .map_err(|e| e.to_string())?
                    .file_type()
                    .is_symlink()
            {
                return Err("Layout changed. Review it again.".into());
            }
            fs::rename(src, dest).map_err(|e| format!("Cannot rename {}: {e}", src.display()))
        })();
        if let Err(mut error) = result {
            for (original, renamed) in pending[..index].iter().rev() {
                if original.symlink_metadata().is_ok() || fs::rename(renamed, original).is_err() {
                    error.push_str(&format!(" Original remains at {}.", renamed.display()));
                }
            }
            return Err(error);
        }
    }
    let kept = |entry: &str| existing.iter().any(|s| s == entry) && !renames.contains_key(entry);
    for folder in FOLDERS {
        if *folder == "context/milestones" && plan.milestone_folder != *folder {
            continue;
        }
        checked_folder(&cfg, root, folder, true)?;
    }
    if todo == "AIDE/TODO.md" {
        checked_folder(&cfg, root, "AIDE", true)?;
    }
    let starters = [
        ("README.md", format!("# {name}\n\nDescribe the project, installation and usage for GitHub readers.\n")),
        ("INSTRUCTIONS.md", format!("# Working in {name}\n\nStart with PROJECT.md for layout and handoffs. Keep the same base name and number each revision.\n\n## Suggested first prompt\n\n{PROMPT}\n")),
        ("AGENTS.md", format!("# {name} assistant rules\n\nRead PROJECT.md first. Follow INSTRUCTIONS.md and consult TODO.md. Ask for approval before edits. Never overwrite another version.\n")),
        (todo, format!("# {name}\n\n## Now\n\n- [ ] Choose the first deliverable\n\n## Capture\n")),
    ];
    for (entry, body) in starters {
        if !kept(entry) && !(entry == todo && local.is_file() && todo == "AIDE/TODO.md") {
            let path = root.join(entry);
            ensure_inside(&cfg, &path)?;
            create_text(&path, &body.replace("TODO.md", todo))?;
        }
    }
    let intro = root.join("PROJECT.md");
    ensure_inside(&cfg, &intro)?;
    if !kept("PROJECT.md") {
        create_text(&intro, &introduction)?;
    } else if introduction != original && original.replace("\r\n", "\n") != introduction {
        if root.canonicalize().map_err(|e| e.to_string())? != canonical
            || intro
                .symlink_metadata()
                .map_err(|e| e.to_string())?
                .file_type()
                .is_symlink()
            || fs::read_to_string(&intro).map_err(|e| e.to_string())? != original
        {
            return Err("PROJECT.md changed. Review it again.".into());
        }
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let backup = root.join(format!("PROJECT.md.bak-{stamp}"));
        let temp = root.join(format!("PROJECT.md.setup-{stamp}.tmp"));
        create_text(&backup, &original)?;
        create_text(&temp, &introduction)?;
        fs::rename(temp, intro).map_err(|e| e.to_string())?;
    }
    let dir = config_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    create_text(&dir.join(format!("project-{slug}.toml")), &raw)
}
