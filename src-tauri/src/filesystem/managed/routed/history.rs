use super::*;
use crate::operations::{Phase, Replay, Status};
use crate::storage::find_config;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::Read;
use time::OffsetDateTime;

#[derive(Serialize)]
pub(crate) struct History {
    warning: Option<String>,
    pub(super) rows: Vec<Row>,
}

#[derive(Serialize)]
pub(super) struct Row {
    pub(super) id: Uuid,
    when: String,
    reason: String,
    pub(super) path: String,
    phase: String,
    detail: String,
    pub(super) undo: bool,
    pub(super) reconcile: bool,
    pub(super) cleanup: Option<String>,
    pub(super) retire: bool,
}

fn available(replay: &Replay, id: Uuid) -> bool {
    !replay.operations.values().any(|s| s.phase != Phase::Failed &&
        (s.plan.reverses == Some(id) || (matches!(s.plan.action, Action::Cleanup)
            && s.plan.artifact.as_deref() == Some(id.to_string().as_str()))))
}

fn cleanup_available(replay: &Replay, id: Uuid) -> bool {
    !replay.operations.values().any(|status| {
        (matches!(status.plan.action, Action::Cleanup)
            && status.plan.artifact.as_deref() == Some(id.to_string().as_str())
            && status.phase != Phase::Failed)
            || (status.plan.reverses == Some(id)
                && !matches!(status.phase, Phase::Recorded | Phase::Failed))
    })
}

fn writable(cfg: &Config, path: &Path) -> bool {
    // Archive and Trash live in AIDE data, outside project tab permissions.
    if crate::filesystem::path_is_within(path, &data_dir()) { return true; }
    let mut match_tab: Option<(usize, bool)> = None;
    for tab in &cfg.tabs {
        let Ok(dir) = tab_dir(cfg, tab) else { return false; };
        let Ok((base, suffix)) = crate::filesystem::nearest_existing_parent(&dir) else { return false; };
        let checked = base.join(suffix);
        if !crate::filesystem::path_is_within(path, &checked) { continue; }
        let depth = checked.components().count();
        match match_tab {
            Some((prior, readonly)) if prior > depth || (prior == depth && readonly) => (),
            _ => match_tab = Some((depth, tab.readonly)),
        }
    }
    !match_tab.is_some_and(|(_, readonly)| readonly)
}

fn housekeeping_undo_allowed(cfg: &Config, op: &Status) -> bool {
    if !matches!(op.plan.action, Action::Housekeeping) { return true; }
    cfg.housekeeping.iter().any(|rule| {
        if !rule.undo { return false; }
        let base = Path::new(&cfg.project.root);
        let destination = Path::new(&rule.dest);
        let destination = if destination.is_absolute() {
            destination.to_path_buf()
        } else {
            base.join(destination)
        };
        destination.canonicalize().ok().as_deref() == op.plan.destination.path.parent()
    })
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
            let name = path.file_name().and_then(|s| s.to_str()).ok_or("Invalid config filename.")?;
            let owner = format!("project-{}.toml", cfg.project.slug);
            if name != owner && !name.starts_with(&format!("{owner}.bak")) {
                return Err("History cannot change another project's configuration.".into());
            }
            return checked_target(RootClass::AideData, &root, path, LinkPolicy::RejectLinks);
        }
    }
    managed(cfg, path)
}

fn backup_target(cfg: &Config, path: &Path, destination: &Path) -> Option<CheckedTarget> {
    let prefix = format!("{}.bak", destination.file_name()?.to_str()?);
    let suffix = path.file_name()?.to_str()?.strip_prefix(&prefix)?;
    if path.parent() != destination.parent() || (!suffix.is_empty()
        && !suffix.strip_prefix('.')?.parse::<u32>().is_ok_and(|n| (1..10000).contains(&n))) {
        return None;
    }
    resolve(cfg, path).ok()
}

fn recovery_artifact(cfg: &Config, op: &Status) -> Option<CheckedTarget> {
    let u = op.undo.as_ref()?;
    let path = &u.restore_from.path;
    let item = match op.plan.action {
        Action::Trash => bucket_target(cfg, "trash", path.file_name()?.to_str()?).ok()?,
        Action::Edit => backup_target(cfg, path, &op.plan.destination.path)?,
        Action::Undo => backup_target(cfg, path, &op.plan.destination.path)
            .or_else(|| bucket_target(cfg, "trash", path.file_name()?.to_str()?).ok())?,
        _ => return None,
    };
    (item.path == *path).then_some(item)
}

fn candidate(cfg: &Config, op: &Status, now: OffsetDateTime) -> Option<CheckedTarget> {
    if !op.eligible_for_review(now) { return None; }
    let item = recovery_artifact(cfg, op)?;
    (item.leaf == LeafState::File).then_some(item)
}

fn retirement_safe(cfg: &Config, op: &Status, now: OffsetDateTime) -> bool {
    if !op.eligible_for_review(now) { return false; }
    if recovery_artifact(cfg, op).is_some_and(|file| file.leaf != LeafState::Missing) {
        return false;
    }
    if matches!(op.plan.action, Action::Archive | Action::Trash)
        && resolve(cfg, &op.plan.destination.path).is_ok_and(|file| file.leaf != LeafState::Missing) {
        return false;
    }
    true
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
        let Some(op) = replay.operations.get(&event.id) else { continue; };
        if op.plan.project != cfg.project.slug || !seen.insert(event.id) { continue; }
        let ready = replay.degraded.is_none() && !consumed.contains(&event.id);
        let (phase, detail) = match op.phase {
            Phase::Planned => ("Planned", "Check both locations before retrying."),
            Phase::Prepared => ("Prepared, awaiting reconciliation", "Check source, destination and recovery copy."),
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
            undo: ready && matches!(op.plan.action, Action::Deploy) && op.phase == Phase::Recorded && op.undo.is_some()
                || ready && reversible(op) && housekeeping_undo_allowed(cfg, op)
                && writable(cfg, &op.plan.destination.path) && op.undo.as_ref().is_some_and(|u| {
                inspect(cfg, &u.restore_from).is_ok() && (matches!(op.plan.action, Action::Create)
                    || inspect(cfg, &u.restore_to).is_ok())
            }),
            reconcile: ready && matches!(op.phase, Phase::Prepared | Phase::Uncertain | Phase::Committed | Phase::Verified)
                && op.plan.expected.is_some(),
            cleanup: if replay.degraded.is_none() && cleanup_available(replay, event.id)
                && writable(cfg, &op.plan.destination.path) {
                candidate(cfg, op, now).filter(|file| snapshot(file).ok().as_ref() ==
                    op.undo.as_ref().map(|u| &u.restore_from)).map(|t| t.path.display().to_string())
            } else { None },
            retire: replay.degraded.is_none() && retirement_safe(cfg, op, now),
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

#[cfg(windows)]
fn remove_confirmed(file: &CheckedTarget, before: &Target) -> Result<(), String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            DELETE, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_READ_DATA,
            FILE_DISPOSITION_INFO, FileDispositionInfo, GetFileInformationByHandle,
            SetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        },
    };
    require(file, LeafState::File)?;
    let EntryState::File(identity) = &before.state else { return Err("Expected a file receipt.".into()); };
    let mut options = std::fs::OpenOptions::new();
    options.access_mode(DELETE.0 | FILE_READ_ATTRIBUTES.0 | FILE_READ_DATA.0)
        .share_mode(0).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
    let mut handle = options.open(&file.path).map_err(|e| format!("Cannot exclusively claim recovery file: {e}"))?;
    let metadata = handle.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("Recovery entry changed type.".into());
    }
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(handle.as_raw_handle()), &mut info) }
        .map_err(|e| e.to_string())?;
    if info.nNumberOfLinks != 1 { return Err("Recovery file has another hard link.".into()); }
    let mut hash = Sha256::new();
    let mut bytes = 0u64;
    let mut buf = [0u8; 32768];
    loop {
        let n = handle.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        hash.update(&buf[..n]);
        bytes += n as u64;
    }
    if bytes != identity.bytes || <[u8; 32]>::from(hash.finalize()) != identity.sha256 {
        return Err("Recovery file changed after selection.".into());
    }
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    unsafe {
        SetFileInformationByHandle(
            HANDLE(handle.as_raw_handle()), FileDispositionInfo,
            &disposition as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    }.map_err(|e| format!("Cannot remove confirmed recovery file: {e}"))?;
    drop(handle);
    Ok(())
}

#[cfg(not(windows))]
fn remove_confirmed(_file: &CheckedTarget, _before: &Target) -> Result<(), String> {
    Err("Confirmed recovery cleanup requires handle-bound deletion on this platform.".into())
}

impl Files<'_> {
    pub(super) fn retire_history(&self, items: &[(Uuid, String)], now: OffsetDateTime) -> Result<usize, String> {
        if items.is_empty() { return Err("Select old operations first.".into()); }
        let replay = self.journal.read().map_err(blocked)?;
        if let Some(reason) = &replay.degraded { return Err(blocked(reason.clone())); }
        let view = history(self.cfg, &replay, now);
        let mut seen = std::collections::HashSet::new();
        for (id, label) in items {
            if !seen.insert(*id) { return Err("Duplicate operation selection.".into()); }
            let row = view.rows.iter().find(|row| row.id == *id)
                .ok_or("Operation was removed or belongs to another project.")?;
            if !row.retire || row.path != *label {
                return Err("History selection changed. Review it again.".into());
            }
        }
        self.journal.retire(&self.cfg.project.slug, &items.iter().map(|(id, _)| *id).collect::<Vec<_>>())
    }

    pub(super) fn recover(&self, id: Uuid, reconcile: bool) -> Result<(), String> {
        let replay = self.journal.read().map_err(blocked)?;
        if let Some(e) = replay.degraded.as_ref() { return Err(blocked(e.clone())); }
        let op = replay.operations.get(&id).ok_or("Unknown operation.")?;
        if op.plan.project != self.cfg.project.slug || !available(&replay, id) {
            return Err("Receipt expired or project changed.".into());
        }
        if op.plan.classification == "remote recovery" {
            return crate::services::deploy_plan::recover(self, self.cfg, id, op, reconcile);
        }
        if reconcile {
            if !matches!(op.phase, Phase::Prepared | Phase::Uncertain | Phase::Committed | Phase::Verified) {
                return Err("Review the current operation state.".into());
            }
            if matches!(op.plan.action, Action::Cleanup) && op.plan.expected != Some(EntryState::Missing) {
                return Err("Inspect this cleanup manually.".into());
            }
            let expected = Target {
                path: op.plan.destination.path.clone(),
                state: op.plan.expected.clone().ok_or("Missing planned identity.")?,
            };
            if matches!(op.phase, Phase::Prepared | Phase::Uncertain) {
                if inspect(self.cfg, &expected).is_err() {
                    let original = op.plan.source.as_ref().unwrap_or(&op.plan.destination);
                    if inspect(self.cfg, original).is_ok()
                        && inspect(self.cfg, &op.plan.destination).is_ok() {
                        self.record_step(id, Step::Failed("No publication observed.".into()))?;
                        return Ok(());
                    }
                    return Err("Result differs from the plan. Inspect both locations.".into());
                }
                if let Some(u) = &op.undo {
                    if u.restore_from.path != expected.path { inspect(self.cfg, &u.restore_from)?; }
                    if u.restore_to.path != expected.path { inspect(self.cfg, &u.restore_to)?; }
                } else if !matches!(op.plan.action, Action::Cleanup | Action::Undo) {
                    return Err("Prepared operation has no recovery receipt.".into());
                }
                self.record_step(id, Step::Committed {
                    path: op.plan.destination.path.clone(),
                    undo: op.undo.clone(),
                })?;
            }
            let result = inspect(self.cfg, &expected)?;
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
            if op.phase != Phase::Verified { self.record_step(id, Step::Verified(result))?; }
            return self.record_step(id, Step::Recorded);
        }
        if !reversible(op) { return Err("Undo unavailable.".into()); }
        let u = op.undo.as_ref().ok_or("Missing receipt.")?;
        if !housekeeping_undo_allowed(self.cfg, op)
            || !writable(self.cfg, &op.plan.destination.path)
            || !writable(self.cfg, &u.restore_to.path) {
            return Err("Location is read-only or Undo is disabled.".into());
        }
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
            if op.plan.project != self.cfg.project.slug || !cleanup_available(&replay, *id) || !seen.insert(*id)
                || !writable(self.cfg, &op.plan.destination.path) {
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
                let id = self.record_plan(Plan {
                    project: self.cfg.project.slug.clone(), artifact: Some(original.to_string()), revision: None,
                    action: Action::Cleanup, source: Some(before.clone()), destination: before.clone(),
                    expected: Some(EntryState::Missing), reverses: None, actor: Actor::default(),
                    authority: "confirmed selection".into(), reason: "remove recovery file".into(),
                    classification: "recovery".into(),
                })?;
                self.prepare(id, None)?;
                (|| {
                    remove_confirmed(&file, &before)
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

#[tauri::command]
pub(crate) fn retire_operations(slug: String, items: Vec<(Uuid, String)>) -> Result<usize, String> {
    let cfg = find_config(&slug)?;
    Files::open(&cfg)?.retire_history(&items, OffsetDateTime::now_utc())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aide_archive_destination_is_outside_project_tab_permissions() {
        let mut cfg = Config::default();
        cfg.project.slug = "history-archive-test".into();
        cfg.tabs.push(crate::config::Tab {
            name: "Archive".into(), path: "archive".into(), kind: "markdown".into(),
            readonly: true, sort: None, watch: false,
        });
        let stored = data_dir().join("archive").join(&cfg.project.slug).join("M4.md");
        assert!(writable(&cfg, &stored));
    }
}
