use super::*;
use crate::operations::{Phase, Replay, Status};
use crate::storage::find_config;
use serde::Serialize;
use time::OffsetDateTime;

#[derive(Serialize)]
pub(crate) struct History {
    warning: Option<String>,
    pub(super) rows: Vec<Row>,
}

#[derive(Serialize)]
pub(super) struct Row {
    id: Uuid,
    when: String,
    reason: String,
    path: String,
    phase: String,
    detail: String,
    pub(super) undo: bool,
    pub(super) reconcile: bool,
    pub(super) cleanup: Option<String>,
}

fn available(replay: &Replay, id: Uuid) -> bool {
    !replay.operations.values().any(|s| s.phase != Phase::Failed &&
        (s.plan.reverses == Some(id) || (matches!(s.plan.action, Action::Cleanup)
            && s.plan.artifact.as_deref() == Some(id.to_string().as_str()))))
}

fn resolve(cfg: &Config, path: &Path) -> Result<CheckedTarget, String> {
    for bucket in ["archive", "trash"] {
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if let Ok(t) = bucket_target(cfg, bucket, name) {
                if t.path == path { return Ok(t); }
            }
        }
    }
    if let Ok(root) = config_root() {
        if path.parent() == Some(root.as_path()) {
            return checked_target(RootClass::AideData, &root, path, LinkPolicy::RejectLinks);
        }
    }
    managed(cfg, path)
}

fn candidate(cfg: &Config, op: &Status, now: OffsetDateTime) -> Option<CheckedTarget> {
    if !op.eligible_for_review(now) { return None; }
    let u = op.undo.as_ref()?;
    let path = &u.restore_from.path;
    let item = match op.plan.action {
        Action::Trash => bucket_target(cfg, "trash", path.file_name()?.to_str()?).ok()?,
        Action::Edit => {
            let dest = &op.plan.destination.path;
            let prefix = format!("{}.bak", dest.file_name()?.to_str()?);
            let suffix = path.file_name()?.to_str()?.strip_prefix(&prefix)?;
            if path.parent() != dest.parent() || (!suffix.is_empty() &&
                !suffix.strip_prefix('.')?.parse::<u32>().is_ok_and(|n| (1..10000).contains(&n))) {
                return None;
            }
            resolve(cfg, path).ok()?
        }
        Action::Undo if matches!(op.plan.reason.as_str(), "handoff rollback" | "tab copy undo") =>
            bucket_target(cfg, "trash", path.file_name()?.to_str()?).ok()?,
        _ => return None,
    };
    (item.path == *path && item.leaf == LeafState::File).then_some(item)
}

fn reversible(s: &Status) -> bool {
    s.phase == Phase::Recorded && s.undo.as_ref().is_some_and(|u|
        matches!(u.restore_from.state, EntryState::File(_)) &&
        matches!(s.plan.action, Action::Move | Action::Rename | Action::Housekeeping |
            Action::Archive | Action::Trash | Action::Edit | Action::Create))
}

pub(super) fn history(cfg: &Config, replay: &Replay, now: OffsetDateTime) -> History {
    let consumed: std::collections::HashSet<_> = replay.operations.values()
        .filter(|s| s.phase != Phase::Failed)
        .filter_map(|s| s.plan.reverses.or_else(|| {
            if matches!(s.plan.action, Action::Cleanup) {
                s.plan.artifact.as_ref()?.parse::<Uuid>().ok()
            } else { None }
        })).collect();
    let mut rows = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for event in replay.events.iter().rev() {
        let op = &replay.operations[&event.id];
        if op.plan.project != cfg.project.slug || !seen.insert(event.id) { continue; }
        let ready = replay.degraded.is_none() && !consumed.contains(&event.id);
        let (phase, detail) = match op.phase {
            Phase::Planned => ("Planned", "Check both locations before retrying."),
            Phase::Failed => ("Failed", ""),
            Phase::Uncertain => ("Uncertain", "Inspect the affected files."),
            Phase::Committed => ("Committed, awaiting verification", "Check the destination and recovery copy."),
            Phase::Verified => ("Verified, awaiting recording", "Recheck and finish recording."),
            Phase::Recorded => ("Recorded", ""),
        };
        let detail = match &event.step {
            Step::Failed(e) | Step::Uncertain(e) => e.clone(),
            _ => detail.to_owned(),
        };
        rows.push(Row {
            id: event.id, when: event.utc.clone(), reason: op.plan.reason.clone(),
            path: match &op.plan.source {
                Some(src) if src.path != op.plan.destination.path =>
                    format!("{} → {}", src.path.display(), op.plan.destination.path.display()),
                _ => op.plan.destination.path.display().to_string(),
            },
            phase: phase.into(), detail,
            undo: ready && reversible(op) && op.undo.as_ref().is_some_and(|u| {
                inspect(cfg, &u.restore_from).is_ok() && (matches!(op.plan.action, Action::Create)
                    || inspect(cfg, &u.restore_to).is_ok())
            }),
            reconcile: ready && matches!(op.phase, Phase::Committed | Phase::Verified)
                && op.plan.expected.is_some(),
            cleanup: if ready {
                candidate(cfg, op, now).filter(|file| snapshot(file).ok().as_ref() ==
                    op.undo.as_ref().map(|u| &u.restore_from)).map(|t| t.path.display().to_string())
            } else { None },
        });
    }
    History { warning: replay.degraded.clone(), rows }
}

#[tauri::command]
pub(crate) fn operation_history(slug: String) -> Result<History, String> {
    let cfg = find_config(&slug)?;
    let replay = Journal::app_data().read().map_err(blocked)?;
    Ok(history(&cfg, &replay, OffsetDateTime::now_utc()))
}

fn inspect(cfg: &Config, target: &Target) -> Result<Target, String> {
    let checked = resolve(cfg, &target.path)?;
    let actual = match target.state {
        EntryState::Missing => missing(&checked)?,
        EntryState::Directory => {
            require(&checked, LeafState::Directory)?;
            Target { path: checked.path, state: EntryState::Directory }
        }
        EntryState::File(_) => snapshot(&checked)?,
    };
    if &actual != target { return Err(format!("State changed at {}.", target.path.display())); }
    Ok(actual)
}

impl Files<'_> {
    pub(super) fn recover(&self, id: Uuid, reconcile: bool) -> Result<(), String> {
        let replay = self.journal.read().map_err(blocked)?;
        if let Some(e) = replay.degraded.as_ref() { return Err(blocked(e.clone())); }
        let op = replay.operations.get(&id).ok_or("Unknown operation.")?;
        if op.plan.project != self.cfg.project.slug || !available(&replay, id) {
            return Err("Receipt expired or project changed.".into());
        }
        if reconcile {
            if !matches!(op.phase, Phase::Committed | Phase::Verified) {
                return Err("Review the current operation state.".into());
            }
            if matches!(op.plan.action, Action::Cleanup) && op.plan.expected != Some(EntryState::Missing) {
                return Err("Inspect this cleanup manually.".into());
            }
            let result = inspect(self.cfg, &Target {
                path: op.plan.destination.path.clone(),
                state: op.plan.expected.clone().ok_or("Missing planned identity.")?,
            })?;
            if let Some(u) = &op.undo {
                inspect(self.cfg, &u.restore_from)?;
                if u.restore_to.path != result.path {
                    if matches!(op.plan.action, Action::Create) {
                        let path = self.journal.copy_trash(&self.cfg.project.slug, id, &result.path)?;
                        if path != u.restore_to.path { return Err("Unexpected Trash receipt.".into()); }
                        let target = checked_target(RootClass::AideData, &data_dir(), &path, LinkPolicy::RejectLinks)?;
                        missing(&target)?;
                    } else {
                        inspect(self.cfg, &u.restore_to)?;
                    }
                }
            }
            if op.phase == Phase::Verified && op.verified.as_ref() != Some(&result) {
                return Err("Previously verified result changed.".into());
            }
            if op.phase == Phase::Committed { self.journal.append(id, Step::Verified(result))?; }
            return self.journal.append(id, Step::Recorded);
        }
        if !reversible(op) { return Err("Undo unavailable.".into()); }
        let u = op.undo.as_ref().ok_or("Missing receipt.")?;
        inspect(self.cfg, &u.restore_from)?;
        if matches!(op.plan.action, Action::Create) {
            let expected = self.journal.copy_trash(&self.cfg.project.slug, id, &u.restore_from.path)?;
            if expected != u.restore_to.path { return Err("Unexpected Trash destination.".into()); }
            self.app_directory(expected.parent().ok_or("Missing Trash parent.")?)?;
        }
        let src = resolve(self.cfg, &u.restore_from.path)?;
        let dst = resolve(self.cfg, &u.restore_to.path)?;
        if matches!(op.plan.action, Action::Edit) {
            inspect(self.cfg, &u.restore_to)?;
            let text = std::fs::read_to_string(&src.path).map_err(|e| e.to_string())?;
            let current = std::fs::read_to_string(&dst.path).map_err(|e| e.to_string())?;
            if workflows::content(current.as_bytes()) != u.restore_to.state {
                return Err("Edited file changed. Refresh before Undo.".into());
            }
            self.edit_target(dst, Some(&current), &text, Some(id), "history edit undo")?;
        } else {
            self.relocate(&src, &dst, Action::Undo, Some(id), "history undo")?;
        }
        Ok(())
    }

    pub(super) fn cleanup(&self, items: &[(Uuid, String)], now: OffsetDateTime) -> Result<(), String> {
        if items.is_empty() { return Err("Select recovery files first.".into()); }
        let replay = self.journal.read().map_err(blocked)?;
        if let Some(e) = replay.degraded.as_ref() { return Err(blocked(e.clone())); }
        let mut targets = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for (id, label) in items {
            let op = replay.operations.get(id).ok_or("Unknown operation.")?;
            if op.plan.project != self.cfg.project.slug || !available(&replay, *id) || !seen.insert(*id) {
                return Err("Cleanup selection changed.".into());
            }
            let file = candidate(self.cfg, op, now).ok_or("Recovery file changed or ineligible.")?;
            if file.path.display().to_string() != *label { return Err("Cleanup path changed.".into()); }
            let before = snapshot(&file)?;
            if before != op.undo.as_ref().ok_or("Missing recovery receipt.")?.restore_from {
                return Err("Recovery file changed. Review the selection again.".into());
            }
            targets.push((id, file, before));
        }
        for (index, (original, file, before)) in targets.into_iter().enumerate() {
            let result = (|| -> Result<(), String> {
                let id = self.journal.plan(Plan {
                    project: self.cfg.project.slug.clone(), artifact: Some(original.to_string()), revision: None,
                    action: Action::Cleanup, source: Some(before.clone()), destination: before.clone(),
                    expected: Some(EntryState::Missing), reverses: None, actor: Actor::default(),
                    authority: "confirmed selection".into(), reason: "remove recovery file".into(),
                    classification: "recovery".into(),
                })?;
                (|| {
                    if snapshot(&file)? != before { return Err("Recovery file changed.".into()); }
                    require(&file, LeafState::File)?;
                    std::fs::remove_file(&file.path).map_err(|e| e.to_string())
                })().map_err(|e| self.failed(id, e))?;
                self.complete(id, &file.path, None, || missing(&file))
            })();
            result.map_err(|e| format!("{index} earlier removals recorded. Check {}. {e}", file.path.display()))?;
        }
        Ok(())
    }
}

#[tauri::command]
pub(crate) fn recover_operation(slug: String, id: Uuid, reconcile: bool) -> Result<(), String> {
    let cfg = find_config(&slug)?;
    Files::open(&cfg)?.recover(id, reconcile)
}

#[tauri::command]
pub(crate) fn cleanup_operations(slug: String, items: Vec<(Uuid, String)>) -> Result<(), String> {
    let cfg = find_config(&slug)?;
    Files::open(&cfg)?.cleanup(&items, OffsetDateTime::now_utc())
}
