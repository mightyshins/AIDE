use crate::config::{parse_and_validate, Config};
use crate::filesystem::{managed::routed::Files, ensure_inside, managed};
use crate::services::checklist::parse_items;
use crate::services::settings::{editable_config, CONFIG_EDIT};
use crate::storage::find_config;
use serde::Serialize;
use std::path::{Path, PathBuf};

const ROOT: &str = "TODO.md";
const LOCAL: &str = "AIDE/TODO.md";

pub(super) fn selected(cfg: &Config) -> (PathBuf, String, bool) {
    let root = Path::new(&cfg.project.root);
    let rel = cfg
        .checklist
        .as_ref()
        .and_then(|c| c.path.as_deref())
        .unwrap_or(ROOT);
    (root.join(rel), rel.to_owned(), false)
}

fn read(cfg: &Config, rel: &str) -> Result<Option<String>, String> {
    let root = Path::new(&cfg.project.root);
    let path = root.join(rel);
    ensure_inside(cfg, &path)?;
    if root.join("AIDE").is_symlink() && rel == LOCAL {
        return Err("AIDE must be a local folder.".into());
    }
    for suffix in ["", ".bak", ".tmp"] {
        let file = root.join(format!("{rel}{suffix}"));
        ensure_inside(cfg, &file)?;
        if file.is_symlink() {
            return Err(format!("Check linked file: {rel}{suffix}"));
        }
    }
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[derive(Serialize)]
pub struct Overview {
    selected: String,
    files: Vec<Option<String>>,
}

pub(crate) fn checklist_options(slug: String) -> Result<Overview, String> {
    let cfg = find_config(&slug)?;
    Ok(Overview {
        selected: selected(&cfg).1,
        files: vec![read(&cfg, ROOT)?, read(&cfg, LOCAL)?],
    })
}

pub(crate) fn choose_checklist(
    slug: String,
    destination: String,
    expected: Vec<Option<String>>,
    selected_path: String,
    imports: Vec<usize>,
    decisions: std::collections::HashMap<String, bool>,
) -> Result<(), String> {
    let _guard = CONFIG_EDIT.lock().map_err(|_| "Configuration busy")?;
    let (path, raw, cfg) = editable_config(&slug)?;
    if !matches!(destination.as_str(), "TODO.md" | "AIDE/TODO.md") {
        return Err("Invalid checklist.".into());
    }
    let files = [read(&cfg, ROOT)?, read(&cfg, LOCAL)?];
    if expected.as_slice() != files.as_slice() || selected_path != selected(&cfg).1 {
        return Err("Checklist changed. Reopen the review.".into());
    }
    let dest: usize = if destination == LOCAL { 1 } else { 0 };
    let source = files[1 - dest].as_deref().unwrap_or("");
    let before = files[dest]
        .as_deref()
        .unwrap_or("# TODO\n\n## Now\n\n## Capture\n");
    let mut lines: Vec<String> = before.lines().map(str::to_owned).collect();
    let incoming = parse_items(source);
    let mut additions = Vec::new();
    let existing = parse_items(before);
    for i in imports {
        let (_, done, title) = incoming.get(i).ok_or("Invalid task selection.")?;
        let matches: Vec<_> = existing
            .iter()
            .filter(|v| v.2.eq_ignore_ascii_case(title))
            .cloned()
            .collect();
        if matches.is_empty() {
            if !additions
                .iter()
                .any(|t: &String| t.eq_ignore_ascii_case(title))
            {
                additions.push(title.clone());
            }
        } else {
            for (line, checked, _) in matches {
                if checked != *done
                    && *decisions
                        .get(&format!("line:{line}"))
                        .ok_or("Resolve conflicting checkmarks first.")?
                        != checked
                {
                    let row = &mut lines[line];
                    let start = row.find('[').ok_or("Missing checkbox")? + 1;
                    let end = row.find(']').ok_or("Missing checkbox")?;
                    row.replace_range(start..end, if *done { "x" } else { " " });
                }
            }
        }
    }
    if !additions.is_empty() {
        lines.push(String::new());
        lines.push("## Imported tasks".into());
        for title in additions {
            let done = *decisions
                .get(&format!("task:{title}"))
                .ok_or("Choose completion for imported tasks.")?;
            lines.push(format!("- [{}] {title}", if done { "x" } else { " " }));
        }
    }
    let mut doc = raw
        .parse::<toml_edit::DocumentMut>()
        .map_err(|e| e.to_string())?;
    if !doc.contains_key("checklist") {
        doc["checklist"] = toml_edit::Item::Table(toml_edit::Table::new());
    }
    doc["checklist"]["path"] = toml_edit::value(destination.clone());
    let updated = doc.to_string();
    let (_, validation) = parse_and_validate(&updated)?;
    if !validation.ok {
        return Err(validation.errors.join("\n"));
    }
    let root = Path::new(&cfg.project.root);
    if dest == 1 {
        Files::open(&cfg)?.folder(root, "AIDE")?;
    }
    let target = root.join(&destination);
    if crate::filesystem::read_config(&managed::config_root()?, &path)? != raw
        || read(&cfg, &destination)? != files[dest]
    {
        return Err("Configuration or tasks changed. Review again.".into());
    }
    let changed = files[dest].is_none() || lines.iter().map(String::as_str).ne(before.lines());
    if changed {
        let nl = if before.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let mut text = lines.join(nl);
        if before.ends_with('\n') {
            text.push_str(nl);
        }
        if files[dest].is_some() {
            Files::open(&cfg)?.edit(&target, before, &text, None, "merge checklist")?;
        } else {
            Files::open(&cfg)?.create(&target, &text, "initialize checklist")?;
        }
    }
    if updated != raw {
        Files::open(&cfg)?.save_config(&path, &raw, &updated)
            .map_err(|e| format!("Checklist saved. Could not switch configuration: {e}"))?;
    }
    Ok(())
}
