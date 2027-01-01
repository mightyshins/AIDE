use crate::config::Config;
use crate::filesystem::{
    checked_folder, ensure_inside, exchange_root, milestone_dir, plain_filename, tab_dir,
    write_with_backup,
};
use crate::models::{
    ActionInfo, DeployInfo, HousekeepingInfo, Item, MilestoneInfo, ProjectState, TabInfo,
};
use crate::services::checklist_setup;
use crate::storage::find_config;
use std::path::{Path, PathBuf};

pub(crate) fn parse_items(md: &str) -> Vec<(usize, bool, String)> {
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

pub(crate) fn milestone_files(root: &Path) -> Vec<u32> {
    let mut ns = Vec::new();
    if let Ok(rd) = std::fs::read_dir(root.join(milestone_dir(root))) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_lowercase();
            if let Some(num) = name.strip_prefix('m').and_then(|s| s.strip_suffix(".md")) {
                if let Ok(n) = num.parse::<u32>() {
                    if e.file_type().map(|t| t.is_file()).unwrap_or(false) {
                        ns.push(n);
                    }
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
            if !t.is_empty() {
                return t.chars().take(64).collect();
            }
        }
    }
    format!("M{n}")
}

/// Resolve the checklist file to view. Standard folder first:
/// context/milestones/M{n}.md when browsing/current exists, else TODO.md,
/// else configured checklist path.
fn current_milestone(cfg: &Config, root: &Path) -> Option<u32> {
    cfg.checklist
        .as_ref()
        .and_then(|c| c.milestones.as_ref().map(|m| m.current))
        .or_else(|| milestone_files(root).into_iter().next())
}

fn checklist_path(cfg: &Config, viewing: Option<u32>) -> (PathBuf, String, bool) {
    let root = PathBuf::from(&cfg.project.root);
    let current = current_milestone(cfg, &root);
    // The picker reserves u32::MAX for the project TODO alongside numbered milestones.
    if viewing == Some(u32::MAX) {
        return checklist_setup::selected(cfg);
    }
    if let Some(n) = viewing {
        let p = root.join(milestone_dir(&root)).join(format!("M{n}.md"));
        let readonly = Some(n) != current;
        return (p, format!("{}/M{n}.md", milestone_dir(&root)), readonly);
    }
    if let Some(n) = current {
        let p = root.join(milestone_dir(&root)).join(format!("M{n}.md"));
        if p.exists() {
            return (p, format!("{}/M{n}.md", milestone_dir(&root)), false);
        }
    }
    checklist_setup::selected(cfg)
}

pub(crate) fn project_state(cfg: &Config, viewing: Option<u32>) -> ProjectState {
    let root = PathBuf::from(&cfg.project.root);
    let current = current_milestone(cfg, &root);
    let (path, label, readonly) = checklist_path(cfg, viewing);
    let mut note = String::new();
    let mut version = String::new();
    let mut items: Vec<Item> = Vec::new();
    match ensure_inside(cfg, &path)
        .and_then(|_| std::fs::read_to_string(&path).map_err(|e| e.to_string()))
    {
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
        .map(|s| s.chars().take(20000).collect())
        .unwrap_or_default();
    let tabs = cfg
        .tabs
        .iter()
        .map(|t| TabInfo {
            name: t.name.clone(),
            kind: t.kind.clone(),
            readonly: t.readonly,
            exists: tab_dir(cfg, t).map(|p| p.exists()).unwrap_or(false),
        })
        .collect();
    ProjectState {
        slug: cfg.project.slug.clone(),
        name: cfg.project.name.clone(),
        todo_exists: checklist_setup::selected(cfg).0.exists(),
        agents_exists: agents.exists(),
        agents_preview,
        milestones: milestone_files(&root)
            .into_iter()
            .map(|n| MilestoneInfo {
                n,
                label: milestone_label(&root, n),
                current: Some(n) == current,
            })
            .collect(),
        current_milestone: current,
        viewing_milestone: viewing,
        readonly_browse: readonly,
        revision: version,
        source_label: label,
        total: items.len(),
        items,
        next,
        done,
        note,
        tabs,
        shared_root: Some(exchange_root(cfg)),
        actions: cfg
            .actions
            .iter()
            .map(|a| ActionInfo {
                name: a.name.clone(),
                confirm: a.confirm.unwrap_or(false),
                readonly: a.readonly,
                detached: a.detached,
            })
            .collect(),
        deploys: cfg
            .deploy
            .iter()
            .map(|d| DeployInfo {
                name: d.name.clone(),
                target: d.target.clone(),
            })
            .collect(),
        housekeeping: cfg
            .housekeeping
            .iter()
            .map(|h| HousekeepingInfo {
                name: h.name.clone(),
                source_glob: h.source_glob.clone(),
                dest: h.dest.clone(),
                confirm: h.confirm,
                undo: h.undo,
            })
            .collect(),
    }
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
        rows.push(Item {
            text,
            done,
            section: section.clone(),
            group,
            depth,
            line,
        });
    }
    rows
}

fn indent(row: &str) -> usize {
    row.len() - row.trim_start().len()
}

fn block_end(lines: &[&str], start: usize) -> usize {
    let mut end = start + 1;
    for (n, row) in lines.iter().enumerate().skip(start + 1) {
        if row.trim().is_empty() {
            continue;
        }
        if heading(row).is_some() || indent(row) <= indent(lines[start]) {
            break;
        }
        end = n + 1;
    }
    end
}

fn change_task(
    md: &str,
    op: &str,
    index: usize,
    target: Option<usize>,
    title: &str,
) -> Result<String, String> {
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
                if title.trim().is_empty() || title.contains(['\r', '\n']) {
                    return Err("Enter a single task title.".into());
                }
                format!("{} {}", &row[..=mark], title.trim())
            } else {
                format!(
                    "{}{}{}",
                    &row[..indent(row) + 3],
                    if item.done { " " } else { "x" },
                    &row[mark..]
                )
            };
            lines[start] = &edited;
        }
        "remove" => {
            if end > start + 1 {
                return Err("Move nested tasks or notes before removing this task.".into());
            }
            lines.remove(start);
        }
        "move" | "next" | "defer" | "skip" => {
            let parent = |line: usize| {
                (0..line).rev().find(|&n| {
                    !lines[n].trim().is_empty() && indent(lines[n]) < indent(lines[line])
                })
            };
            let sibling = |other: &&Item| {
                other.group == item.group
                    && indent(lines[other.line]) == indent(row)
                    && parent(other.line) == parent(start)
            };
            let dest = match op {
                "next" => rows.iter().find(|r| !r.done),
                "defer" => rows.iter().filter(sibling).last(),
                "skip" => rows.iter().skip(index + 1).rev().find(|r| {
                    !r.done && (sibling(r) || (item.depth == 0 && r.depth == 0))
                }),
                _ => target.and_then(|n| rows.get(n)),
            }
            .ok_or("No available destination.")?;
            // Skip can carry a root task and its notes across headings without reparenting.
            let cross_section_skip = op == "skip"
                && item.group != dest.group
                && item.depth == 0
                && dest.depth == 0;
            if !cross_section_skip && !sibling(&dest) {
                return Err("Move within the same section and parent task.".into());
            }
            if dest.line == start {
                return Err("Task already in position.".into());
            }
            if dest.line < start {
                lines[dest.line..end].rotate_right(end - start);
            } else {
                let stop = block_end(&lines, dest.line);
                lines[start..stop].rotate_left(end - start);
            }
        }
        _ => return Err("Unknown checklist action.".into()),
    }
    let newline = if md.contains("\r\n") { "\r\n" } else { "\n" };
    let mut output = lines.join(newline);
    if md.ends_with('\n') && !lines.is_empty() {
        output.push_str(newline);
    }
    Ok(output)
}

#[test]
fn skip_from_now_to_capture_preserves_blocks_and_move_guards() {
    let md = "## Now\r\n- [ ] Start\r\n  note\r\n\r\n## Capture\r\n- [ ] A\r\n  - [x] child\r\n- [ ] B\r\n";
    let updated = change_task(md, "skip", 0, None, "").unwrap();
    assert_eq!(
        updated,
        "## Now\r\n\r\n## Capture\r\n- [ ] A\r\n  - [x] child\r\n- [ ] B\r\n- [ ] Start\r\n  note\r\n"
    );
    let rows = checklist_rows(&updated);
    assert_eq!(rows.iter().find(|r| !r.done).unwrap().text, "A");
    assert_eq!(rows.iter().filter(|r| !r.done).count(), 3);
    assert!(change_task(md, "move", 0, Some(1), "").is_err());
    let nested = "## Now\n- [ ] Start\n## Capture\n- [x] Parent\n  - [ ] Child\n";
    assert!(change_task(nested, "skip", 0, None, "").is_err());
}

static TASK_UNDO: std::sync::Mutex<Option<(PathBuf, String, String)>> = std::sync::Mutex::new(None);

pub(crate) fn task_change(
    slug: String,
    milestone: Option<u32>,
    source: String,
    version: String,
    op: String,
    index: usize,
    target: Option<usize>,
    title: String,
) -> Result<ProjectState, String> {
    let cfg = find_config(&slug)?;
    let (path, label, readonly) = checklist_path(&cfg, milestone);
    if source != label || (readonly && op != "toggle" && op != "undo") {
        return Err("Checklist source changed or action unavailable while browsing.".into());
    }
    ensure_inside(&cfg, &path)?;
    for suffix in ["bak", "tmp"] {
        let side = path.with_file_name(format!(
            "{}.{suffix}",
            path.file_name().unwrap_or_default().to_string_lossy()
        ));
        ensure_inside(&cfg, &side)?;
        if side.is_symlink() {
            return Err("Invalid backup path.".into());
        }
    }
    let mut undo = TASK_UNDO.lock().map_err(|_| "Checklist busy")?;
    let md = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    if revision(&md) != version {
        return Err("Checklist changed. Refresh and try again.".into());
    }
    let updated = if op == "undo" {
        let (_, before, _) = undo
            .as_ref()
            .filter(|(p, _, after)| p == &path && after == &md)
            .ok_or("Undo expired.")?;
        before.clone()
    } else {
        change_task(&md, &op, index, target, &title)?
    };
    write_with_backup(&path, &updated)?;
    *undo = if op == "undo" {
        None
    } else {
        Some((path, md, updated))
    };
    drop(undo);
    Ok(project_state(&cfg, milestone))
}

fn edit_checklist(slug: &str, milestone: Option<u32>, skip: bool) -> Result<ProjectState, String> {
    let cfg = find_config(slug)?;
    let (path, _, readonly) = checklist_path(&cfg, milestone);
    if readonly {
        return Err("Browsing another milestone is read-only.".into());
    }
    ensure_inside(&cfg, &path)?;
    let md = std::fs::read_to_string(&path).map_err(|e| format!("Checklist unreadable: {e}"))?;
    let open: Vec<usize> = parse_items(&md)
        .into_iter()
        .filter(|(_, d, _)| !d)
        .map(|(l, _, _)| l)
        .collect();
    let mut lines: Vec<String> = md.lines().map(|s| s.to_string()).collect();
    if skip {
        if open.len() < 2 {
            return Err("Only one open item — nothing to skip to.".into());
        }
        let first = parse_items(&md)
            .iter()
            .position(|v| !v.1)
            .ok_or("No task")?;
        return task_change(slug.into(), milestone, checklist_path(&cfg, milestone).1,
            revision(&md), "skip".into(), first, None, String::new());
    } else {
        let Some(&line) = open.first() else {
            return Err("All clear — nothing to mark done.".into());
        };
        lines[line] = lines[line]
            .replacen("- []", "- [x]", 1)
            .replacen("- [ ]", "- [x]", 1);
    }
    let mut text = lines.join("\n");
    if md.ends_with('\n') {
        text.push('\n');
    }
    write_with_backup(&path, &text)?;
    Ok(project_state(&cfg, milestone))
}

pub(crate) fn checklist_toggle(
    slug: String,
    milestone: Option<u32>,
    index: usize,
    expected: String,
    done: bool,
) -> Result<ProjectState, String> {
    let cfg = find_config(&slug)?;
    let (path, _, readonly) = checklist_path(&cfg, milestone);
    if readonly {
        return Err("Browsing another milestone is read-only.".into());
    }
    ensure_inside(&cfg, &path)?;
    let mut md =
        std::fs::read_to_string(&path).map_err(|e| format!("Checklist unreadable: {e}"))?;
    let changed = "Checklist changed. Refresh and try again.";
    let (line, checked, text) = parse_items(&md).into_iter().nth(index).ok_or(changed)?;
    if text != expected || checked != done {
        return Err(changed.into());
    }
    let mut lines = md.split_inclusive('\n');
    let offset: usize = lines.by_ref().take(line).map(str::len).sum();
    let row = lines.next().ok_or(changed)?;
    let start = offset + row.len() - row.trim_start().len() + 3;
    let end = offset + row.find(']').ok_or(changed)?;
    md.replace_range(start..end, if checked { " " } else { "x" });
    write_with_backup(&path, &md)?;
    Ok(project_state(&cfg, milestone))
}

pub(crate) fn checklist_done(slug: String, milestone: Option<u32>) -> Result<ProjectState, String> {
    edit_checklist(&slug, milestone, false)
}

pub(crate) fn checklist_skip(slug: String, milestone: Option<u32>) -> Result<ProjectState, String> {
    edit_checklist(&slug, milestone, true)
}

pub(crate) fn add_milestone(slug: String, title: String) -> Result<ProjectState, String> {
    use std::io::Write;
    let cfg = find_config(&slug)?;
    let title = title.trim();
    if title.is_empty() || title.chars().any(char::is_control) {
        return Err("Enter a milestone title.".into());
    }
    let root = Path::new(&cfg.project.root);
    if !milestone_files(root).is_empty() {
        return Err("Milestones changed. Refresh and try again.".into());
    }
    let dir = checked_folder(&cfg, root, milestone_dir(root), true)?;
    let n = cfg
        .checklist
        .as_ref()
        .and_then(|c| c.milestones.as_ref())
        .map(|m| m.current)
        .unwrap_or(1);
    let path = dir.join(format!("M{n}.md"));
    ensure_inside(&cfg, &path)?;
    let mut file = std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    write!(
        file,
        "# M{n} — {title}\n\n## Scope\n\n## Acceptance\n\n- [ ] {title}\n"
    )
    .map_err(|e| e.to_string())?;
    drop(file);
    Ok(project_state(&cfg, None))
}

pub(crate) fn capture_note(slug: String, title: String, body: String) -> Result<String, String> {
    use std::io::Write;
    let cfg = find_config(&slug)?;
    let root = PathBuf::from(&cfg.project.root);
    let folder = root.join("drafts");
    ensure_inside(&cfg, &root)?;
    ensure_inside(&cfg, &folder)?;
    if folder.is_symlink() {
        return Err("The drafts folder must be inside the project.".into());
    }
    let title = title.trim();
    if title.is_empty() || title.chars().any(char::is_control) || body.trim().is_empty() {
        return Err("Enter a title and note.".into());
    }
    let stem: String = title
        .chars()
        .take(80)
        .map(|c| {
            if c.is_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if !folder.exists() {
        std::fs::create_dir(&folder).map_err(|e| e.to_string())?;
    }
    ensure_inside(&cfg, &folder)?;
    let content = format!("# {title}\n\n{body}\n");
    for i in 1..=1000 {
        let name = if i == 1 {
            format!("note-{stem}.md")
        } else {
            format!("note-{stem}-{i}.md")
        };
        plain_filename(&name)?;
        let path = folder.join(&name);
        ensure_inside(&cfg, &path)?;
        let mut file = match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        };
        if let Err(e) = file
            .write_all(content.as_bytes())
            .and_then(|_| file.sync_all())
        {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(e.to_string());
        }
        return Ok(name);
    }
    Err("Choose another note title.".into())
}

pub(crate) fn quick_capture(slug: String, text: String) -> Result<ProjectState, String> {
    let cfg = find_config(&slug)?;
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        return Err("Capture is empty.".into());
    }
    let section = cfg
        .checklist
        .as_ref()
        .and_then(|c| c.capture_section.clone())
        .unwrap_or_else(|| "Capture".into());
    let todo = checklist_setup::selected(&cfg).0;
    if todo == Path::new(&cfg.project.root).join("AIDE/TODO.md") {
        checked_folder(&cfg, Path::new(&cfg.project.root), "AIDE", true)?;
    }
    ensure_inside(&cfg, &todo)?;
    let md = match std::fs::read_to_string(&todo) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.to_string()),
    };
    let item = format!("- [ ] {clean}");
    let mut lines: Vec<String> = md
        .trim_end_matches('\n')
        .lines()
        .map(|s| s.to_string())
        .collect();
    if md.is_empty() {
        lines.clear();
    }
    let heading = format!("## {section}");
    match lines
        .iter()
        .position(|l| l.trim().eq_ignore_ascii_case(&heading))
    {
        None => {
            if !lines.is_empty() {
                lines.push(String::new());
            }
            lines.push(heading);
            lines.push(item);
        }
        Some(head) => {
            let mut at = head + 1;
            for i in head + 1..lines.len() {
                if lines[i].starts_with("## ") {
                    break;
                }
                if lines[i].trim_start().starts_with("- [") {
                    at = i + 1;
                }
            }
            lines.insert(at, item);
        }
    }
    write_with_backup(&todo, &(lines.join("\n") + "\n"))?;
    Ok(project_state(&cfg, None))
}
