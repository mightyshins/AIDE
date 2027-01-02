//! Journal boundary for file commands and managed project workflows.
use super::*;
mod workflows;
pub(crate) mod history;
pub(crate) use workflows::Output;
use crate::filesystem::journal::Journal;
use crate::operations::{Action, Actor, EntryState, Identity, Plan, Step, Target, UndoReceipt};
use sha2::{Digest, Sha256};
use uuid::Uuid;

static FILE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(crate) struct Files<'a> {
    cfg: &'a Config,
    journal: Journal,
    provenance: Option<crate::provenance::Route>,
    _guard: std::sync::MutexGuard<'static, ()>,
}

fn snapshot(file: &CheckedTarget) -> Result<Target, String> {
    Ok(Target { path: file.path.clone(), state: EntryState::File(Identity::checked(file)?) })
}

fn missing(file: &CheckedTarget) -> Result<Target, String> {
    require(file, LeafState::Missing)?;
    Ok(Target { path: file.path.clone(), state: EntryState::Missing })
}

fn blocked(error: String) -> String {
    format!("File change blocked. Check the operation journal: {error}")
}

fn single(ids: Option<Vec<Uuid>>) -> Result<Option<Uuid>, String> {
    match ids {
        None => Ok(None),
        Some(v) if v.len() == 1 => Ok(Some(v[0])),
        _ => Err("Expected one Undo receipt.".into()),
    }
}

impl<'a> Files<'a> {
    pub fn open(cfg: &'a Config) -> Result<Self, String> {
        Self::begin(cfg, Journal::app_data())
    }

    fn begin(cfg: &'a Config, journal: Journal) -> Result<Self, String> {
        let guard = FILE_LOCK.lock().map_err(|_| "Restart AIDE before changing files.")?;
        let replay = journal.read().map_err(blocked)?;
        if let Some(error) = replay.degraded.as_ref() {
            return Err(blocked(error.clone()));
        }
        let provenance = crate::provenance::Route::open(cfg).map_err(blocked)?;
        if let Some(route) = &provenance { route.sync(&replay, &cfg.project.slug).map_err(blocked)?; }
        Ok(Self { cfg, journal, provenance, _guard: guard })
    }

    pub(crate) fn record_step(&self, id: Uuid, step: Step) -> Result<(), String> {
        self.journal.append(id, step)?;
        if let Some(route) = &self.provenance {
            route.sync(&self.journal.read()?, &self.cfg.project.slug)?;
        }
        Ok(())
    }

    fn record_plan(&self, plan: Plan) -> Result<Uuid, String> {
        let id = self.journal.plan(plan)?;
        if let Some(route) = &self.provenance {
            route.sync(&self.journal.read()?, &self.cfg.project.slug)?;
        }
        Ok(id)
    }

    pub(crate) fn deploy_operation(&self, source: Target, destination: Target,
            expected: EntryState, revision: String, reverses: Option<Uuid>, reason: &str) -> Result<Uuid, String> {
        self.record_plan(Plan {
            project: self.cfg.project.slug.clone(), artifact: None, revision: Some(revision),
            action: if reverses.is_some() { Action::Undo } else { Action::Deploy },
            source: Some(source), destination, reverses, expected: Some(expected),
            actor: Actor { kind: Some("user".into()), tool: Some("AIDE Deploy".into()),
                surface: Some("desktop".into()), ..Default::default() },
            authority: "confirmed deployment or history undo".into(),
            reason: reason.into(), classification: "remote recovery".into(),
        })
    }

    fn plan(&self, action: Action, source: Target, destination: Target,
            expected: EntryState, reverses: Option<Uuid>, reason: &str) -> Result<Uuid, String> {
        self.plan_item(action, Some(source), destination, expected, reverses, reason)
    }

    fn plan_item(&self, action: Action, source: Option<Target>, destination: Target,
            expected: EntryState, reverses: Option<Uuid>, reason: &str) -> Result<Uuid, String> {
        self.record_plan(Plan {
            project: self.cfg.project.slug.clone(), artifact: None, revision: None,
            action: if reverses.is_some() { Action::Undo } else { action },
            source, destination, reverses,
            expected: Some(expected),
            actor: Actor { id: None, kind: Some(if reason.ends_with("rollback") { "system" } else { "user" }.into()),
                tool: Some("AIDE managed files".into()), model: None, surface: Some("desktop".into()) }, authority: "file command".into(),
            reason: reason.into(), classification: "recovery".into(),
        }).map_err(blocked)
    }

    fn failed(&self, id: Uuid, error: String) -> String {
        let uncertain = error.starts_with("Check move state.") || error.starts_with("Saved ")
            || error.starts_with("Published ") || error.starts_with("Folder created")
            || error.contains("Check staging file") || error.contains("Check move state.");
        let step = if uncertain { Step::Uncertain(error.clone()) } else { Step::Failed(error.clone()) };
        match self.record_step(id, step) {
            Ok(()) if !uncertain => error,
            Ok(()) => format!("{error} Check operation {id}."),
            Err(e) => format!("Check move state. {error} Could not record outcome for {id}: {e}"),
        }
    }

    pub(crate) fn prepare(&self, id: Uuid, undo: Option<UndoReceipt>) -> Result<(), String> {
        self.record_step(id, Step::Prepared { undo }).map_err(blocked)
    }

    fn finish(&self, path: &Path, undo: UndoReceipt, verify: impl FnOnce() -> Result<Target, String>) -> Result<(), String> {
        self.complete(undo.original, path, Some(undo), verify)
    }

    pub(crate) fn complete(&self, id: Uuid, path: &Path, undo: Option<UndoReceipt>,
                verify: impl FnOnce() -> Result<Target, String>) -> Result<(), String> {
        let result = (|| -> Result<(), String> {
            self.record_step(id, Step::Committed { path: path.to_path_buf(), undo })?;
            self.record_step(id, Step::Verified(verify()?))?;
            self.record_step(id, Step::Recorded)
        })();
        result.map_err(|e| format!("Change committed. Check {} and operation {id} before retrying: {e}", path.display()))
    }

    pub fn save(&self, path: &Path, text: &str) -> Result<WriteReceipt, String> {
        self.edit_target(managed(self.cfg, path)?, None, text, None, "save file").map(|(r, _)| r)
    }

    pub fn edit(&self, path: &Path, original: &str, text: &str, undo: Option<Uuid>, reason: &str) -> Result<Uuid, String> {
        self.edit_target(managed(self.cfg, path)?, Some(original), text, undo, reason).map(|(_, id)| id)
    }

    fn edit_target(&self, file: CheckedTarget, original: Option<&str>, text: &str,
                   undo: Option<Uuid>, reason: &str) -> Result<(WriteReceipt, Uuid), String> {
        let before = snapshot(&file)?;
        if original.is_some_and(|s| workflows::content(s.as_bytes()) != before.state) {
            return Err("File changed. Refresh before editing.".into());
        }
        let expected = Target {
            path: file.path.clone(),
            state: EntryState::File(Identity {
                bytes: text.len() as u64, sha256: Sha256::digest(text.as_bytes()).into(),
            }),
        };
        let source = if let Some(id) = undo {
            let replay = self.journal.read().map_err(blocked)?;
            let prior = replay.operations.get(&id).and_then(|s| s.undo.as_ref()).ok_or("Edit Undo expired.")?;
            let backup = checked_target(file.class, &file.root, &prior.restore_from.path, file.link_policy)?;
            let source = snapshot(&backup)?;
            if source.state != expected.state { return Err("Undo backup changed.".into()); }
            source
        } else { before.clone() };
        let id = self.plan(Action::Edit, source, before.clone(), expected.state.clone(), undo, reason)?;
        let (backup_path, backup_handle) = reserve_backup(&file.path)
            .map_err(|e| self.failed(id, e))?;
        let previous = Target { path: backup_path.clone(), state: before.state.clone() };
        let undo_receipt = UndoReceipt {
            original: id, restore_from: previous.clone(), restore_to: expected.clone(),
        };
        self.prepare(id, Some(undo_receipt.clone()))?;
        let receipt = (|| {
            if snapshot(&file)? != before { return Err("File changed before save.".into()); }
            let EntryState::File(identity) = &before.state else { return Err("Missing edit identity.".into()); };
            publish_checked(file.clone(), text, LeafState::File, Some(identity),
                Some((backup_path.clone(), backup_handle)))
        })().map_err(|e| self.failed(id, e))?;
        let backup = receipt.backup.as_ref().ok_or_else(|| format!("Change committed. Missing backup for {id}."))?;
        self.finish(&file.path, undo_receipt, || {
            let actual = snapshot(&file)?;
            if actual != expected || snapshot(&checked_target(file.class, &file.root, backup, file.link_policy)?)? != previous {
                return Err(format!("Saved file or backup differs from expected content. Check {}.", backup.display()));
            }
            Ok(actual)
        })?;
        Ok((receipt, id))
    }

    fn relocate(&self, src: &CheckedTarget, dst: &CheckedTarget, action: Action,
                reverses: Option<Uuid>, reason: &str) -> Result<(MoveReceipt, Uuid), String> {
        let before = snapshot(src)?;
        let id = self.plan(action, before.clone(), missing(dst)?, before.state.clone(), reverses, reason)?;
        self.commit_move(src, dst, before, id)
    }

    fn commit_move(&self, src: &CheckedTarget, dst: &CheckedTarget, before: Target,
                   id: Uuid) -> Result<(MoveReceipt, Uuid), String> {
        let expected = Target { path: dst.path.clone(), state: before.state.clone() };
        let undo = UndoReceipt {
            original: id, restore_from: expected.clone(),
            restore_to: Target { path: src.path.clone(), state: EntryState::Missing },
        };
        self.prepare(id, Some(undo.clone()))?;
        let receipt = (|| {
            if snapshot(src)? != before { return Err("Source changed before move.".into()); }
            transfer(src, dst)
        })().map_err(|e| self.failed(id, e))?;
        self.finish(&dst.path, undo, || {
            missing(src)?;
            let actual = snapshot(dst)?;
            if actual != expected { return Err("Moved file content changed.".into()); }
            Ok(actual)
        })?;
        Ok((receipt, id))
    }

    pub fn move_file(&self, src: &Path, dst: &Path, action: Action,
                     ids: Option<Vec<Uuid>>) -> Result<(MoveReceipt, Uuid), String> {
        self.relocate(&managed(self.cfg, src)?, &managed(self.cfg, dst)?, action, single(ids)?, "move or rename")
    }

    pub fn store(&self, src: &Path, bucket: &str, name: &str) -> Result<(MoveReceipt, Uuid), String> {
        if !matches!(bucket, "archive" | "trash") { return Err("Unknown storage bucket.".into()); }
        plain_filename(&self.cfg.project.slug)?;
        plain_filename(name)?;
        self.app_directory(&data_dir().join(bucket).join(&self.cfg.project.slug))?;
        let dst = prepare_store(self.cfg, src, bucket, name)?;
        let action = if bucket == "archive" { Action::Archive } else { Action::Trash };
        self.relocate(&managed(self.cfg, src)?, &dst, action, None, bucket)
    }

    pub fn restore(&self, bucket: &str, name: &str, dst: &Path, ids: Option<Vec<Uuid>>) -> Result<MoveReceipt, String> {
        let src = bucket_target(self.cfg, bucket, name)?;
        let original = single(ids)?.ok_or("Restore requires an Undo receipt.")?;
        self.relocate(&src, &managed(self.cfg, dst)?, Action::Restore, Some(original), "restore stored file")
            .map(|(receipt, _)| receipt)
    }

    pub fn batch(&self, moves: &[(PathBuf, PathBuf)], ids: Option<Vec<Uuid>>,
                 prepare_folder: impl FnOnce() -> Result<(), String>) -> Result<Vec<Uuid>, String> {
        self.move_items(moves, ids, false, prepare_folder)
    }

    pub fn move_items(&self, moves: &[(PathBuf, PathBuf)], ids: Option<Vec<Uuid>>, housekeeping: bool,
                      prepare_folder: impl FnOnce() -> Result<(), String>) -> Result<Vec<Uuid>, String> {
        if ids.as_ref().is_some_and(|v| v.len() != moves.len()) {
            return Err("Undo receipt count differs from file count.".into());
        }
        let mut items = Vec::new();
        for (from, to) in moves {
            let src = managed(self.cfg, from)?;
            let dst = managed(self.cfg, to)?;
            let before = snapshot(&src)?;
            let destination = missing(&dst)?;
            items.push((src, dst, before, destination));
        }
        // Validate all Undo receipts and persist all preconditions before the first transfer.
        let mut plans = Vec::new();
        for (i, (_, _, before, destination)) in items.iter().enumerate() {
            let original = ids.as_ref().map(|v| v[i]);
            let (action, reason) = if housekeeping { (Action::Housekeeping, "housekeeping") } else { (Action::Move, "shared move") };
            match self.plan(action, before.clone(), destination.clone(), before.state.clone(), original, reason) {
                Ok(id) => plans.push(id),
                Err(mut error) => {
                    self.cancel(&plans, &mut error);
                    return Err(error);
                }
            }
        }
        if let Err(mut error) = prepare_folder() {
            self.cancel(&plans, &mut error);
            return Err(error);
        }
        for (i, (src, dst, before, _)) in items.iter().enumerate() {
            match self.commit_move(src, dst, before.clone(), plans[i]) {
                Ok(_) => continue,
                Err(error) => {
                    let mut uncertain = error.starts_with("Check move state.") || error.starts_with("Change committed.");
                    let mut message = format!("Move failed for {} to {}: {error}", src.path.display(), dst.path.display());
                    self.cancel(&plans[i + 1..], &mut message);
                    if ids.is_some() && i > 0 {
                        uncertain = true;
                        message.push_str(" Some Undo receipts have been used. Refresh before continuing.");
                    }
                    for ((old, new, _, _), &id) in items.iter().zip(&plans[..i]).rev() {
                        match self.relocate(new, old, Action::Undo, Some(id), if housekeeping { "housekeeping rollback" } else { "shared move rollback" }) {
                            Ok(_) => message.push_str(&format!("\nRestored {}.", old.path.display())),
                            Err(e) => {
                                uncertain = true;
                                message.push_str(&format!("\nRollback failed for {} to {}: {e}", new.path.display(), old.path.display()));
                            }
                        }
                    }
                    if uncertain { message.insert_str(0, "Check move state. "); }
                    return Err(message);
                }
            }
        }
        Ok(plans)
    }

    fn cancel(&self, plans: &[Uuid], message: &mut String) {
        for &id in plans {
            if let Err(e) = self.record_step(id, Step::Failed("Batch stopped before transfer.".into())) {
                message.push_str(&format!(" Check pending journal operation {id}: {e}"));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::operations::Phase;
    use std::fs;

    struct Fixture {
        root: PathBuf,
        cfg: Config,
    }

    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("aide-files-{}", Uuid::new_v4()));
            fs::create_dir(&root).unwrap();
            let mut cfg = Config::default();
            cfg.project.root = root.to_str().unwrap().into();
            cfg.project.slug = "sample".into();
            Self { root, cfg }
        }

        fn journal(&self) -> Journal { Journal::isolated(self.root.join("data")) }

        fn files(&self) -> Files<'_> { Files::begin(&self.cfg, self.journal()).unwrap() }
    }

    impl Drop for Fixture {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.root); }
    }

    #[test]
    fn history_reopens_edit_and_consumes_receipt_once() {
        let f = Fixture::new();
        let path = f.root.join("note.md");
        fs::write(&path, "before").unwrap();
        let id = f.files().edit(&path, "before", "after", None, "task").unwrap();
        let replay = f.journal().read().unwrap();
        assert!(history::history(&f.cfg, &replay, time::OffsetDateTime::now_utc()).rows[0].undo);
        f.files().recover(id, false).unwrap();
        assert_eq!(fs::read(path).unwrap(), b"before");
        assert!(f.files().recover(id, false).is_err());
    }

    #[test]
    fn created_file_has_durable_undo_receipt() {
        let f = Fixture::new();
        let path = f.root.join("created.md");
        let id = f.files().create(&path, "draft", "capture").unwrap();
        let replay = f.journal().read().unwrap();
        let receipt = replay.operations[&id].undo.as_ref().unwrap();
        assert_eq!(receipt.restore_from.path.canonicalize().unwrap(), path.canonicalize().unwrap());
        assert!(matches!(receipt.restore_from.state, EntryState::File(_)));
        assert_eq!(receipt.restore_to.state, EntryState::Missing);
    }

    #[test]
    fn created_file_undo_reopens_and_moves_to_recovery_trash() {
        let f = Fixture::new();
        let path = f.root.join("created.md");
        let id = f.files().create(&path, "draft", "capture").unwrap();
        let receipt = f.journal().read().unwrap().operations[&id].undo.clone().unwrap();
        f.files().recover(id, false).unwrap();
        assert!(!path.exists());
        assert_eq!(fs::read(&receipt.restore_to.path).unwrap(), b"draft");
        assert!(f.files().recover(id, false).is_err());
    }

    #[test]
    fn prepared_move_recovers_after_publication_and_rejects_untouched_plan() {
        let f = Fixture::new();
        let files = f.files();
        let source = f.root.join("source.md");
        let destination = f.root.join("destination.md");
        fs::write(&source, "same bytes").unwrap();
        let src = managed(&f.cfg, &source).unwrap();
        let dst = managed(&f.cfg, &destination).unwrap();
        let before = snapshot(&src).unwrap();
        let id = files.plan(Action::Move, before.clone(), missing(&dst).unwrap(),
            before.state.clone(), None, "move").unwrap();
        let receipt = UndoReceipt {
            original: id,
            restore_from: Target { path: dst.path.clone(), state: before.state.clone() },
            restore_to: Target { path: src.path.clone(), state: EntryState::Missing },
        };
        files.prepare(id, Some(receipt)).unwrap();
        fs::rename(&src.path, &dst.path).unwrap();
        files.recover(id, true).unwrap();
        assert_eq!(f.journal().read().unwrap().operations[&id].phase, Phase::Recorded);
        assert!(files.recover(id, false).is_ok());

        let next = f.root.join("never.md");
        let target = managed(&f.cfg, &next).unwrap();
        let planned = files.plan_item(Action::Create, None, missing(&target).unwrap(),
            workflows::content(b"unpublished"), None, "capture").unwrap();
        let trash = files.journal.copy_trash(&f.cfg.project.slug, planned, &target.path).unwrap();
        files.prepare(planned, Some(UndoReceipt {
            original: planned,
            restore_from: Target { path: target.path.clone(), state: workflows::content(b"unpublished") },
            restore_to: Target { path: trash, state: EntryState::Missing },
        })).unwrap();
        files.recover(planned, true).unwrap();
        assert_eq!(f.journal().read().unwrap().operations[&planned].phase, Phase::Failed);
        assert!(!next.exists());
    }

    #[test]
    fn history_rejects_read_only_tab_after_move() {
        let mut f = Fixture::new();
        let source = f.root.join("source.md");
        let destination = f.root.join("destination.md");
        fs::write(&source, "content").unwrap();
        let (_, id) = f.files().move_file(&source, &destination, Action::Move, None).unwrap();
        f.cfg.tabs.push(crate::config::Tab {
            name: "Files".into(),
            path: f.root.to_string_lossy().to_string(),
            kind: "files".into(),
            readonly: true,
            sort: None,
            watch: false,
        });
        assert!(f.files().recover(id, false).is_err());
        assert_eq!(fs::read(destination).unwrap(), b"content");
    }

    #[test]
    fn history_undo_uses_specific_writable_milestones_tab() {
        let mut f = Fixture::new();
        let milestones = f.root.join("context").join("milestones");
        let outbox = f.root.join("outbox");
        fs::create_dir_all(&milestones).unwrap();
        fs::create_dir(&outbox).unwrap();
        let source = milestones.join("M4.md");
        let destination = outbox.join("M4.md");
        fs::write(&source, "milestone").unwrap();
        let (_, id) = f.files().move_file(&source, &destination, Action::Move, None).unwrap();
        for (name, path, readonly) in [
            ("Context", "context", true),
            ("Milestones", "context/milestones", false),
            ("Archive", "archive", true),
        ] {
            f.cfg.tabs.push(crate::config::Tab {
                name: name.into(), path: path.into(), kind: "markdown".into(), readonly,
                sort: None, watch: false,
            });
        }
        f.files().recover(id, false).unwrap();
        assert_eq!(fs::read(source).unwrap(), b"milestone");
        assert!(!destination.exists());
    }

    #[test]
    fn consumed_edit_receipts_still_list_existing_recovery_backups() {
        let f = Fixture::new();
        let path = f.root.join("TODO.md");
        fs::write(&path, "before").unwrap();
        let original = f.files().edit(&path, "before", "after", None, "task").unwrap();
        let reverse = f.files().edit(&path, "after", "before", Some(original), "task undo").unwrap();
        let replay = f.journal().read().unwrap();
        let future = time::OffsetDateTime::now_utc() + time::Duration::days(31);
        let view = history::history(&f.cfg, &replay, future);
        assert!(view.rows.iter().any(|row| row.id == original && row.cleanup.is_some()));
        assert!(view.rows.iter().any(|row| row.id == reverse && row.cleanup.is_some()));
    }

    #[test]
    fn review_boundary_requires_confirmation_and_rechecks_content() {
        let f = Fixture::new();
        let path = f.root.join("draft.md");
        fs::write(&path, "old").unwrap();
        let id = f.files().edit(&path, "old", "new", None, "edit").unwrap();
        let mut replay = f.journal().read().unwrap();
        let threshold = replay.operations[&id].updated + time::Duration::days(30);
        let early = threshold - time::Duration::seconds(1);
        assert!(history::history(&f.cfg, &replay, early).rows[0].cleanup.is_none());
        let label = history::history(&f.cfg, &replay, threshold).rows[0].cleanup.clone().unwrap();
        let items = [(id, label.clone())];
        assert!(f.files().cleanup(&items, early).is_err());
        assert!(f.files().cleanup(&[], threshold).is_err());
        assert!(f.files().cleanup(&[(id, "other".into())], threshold).is_err());
        fs::write(&label, "bad").unwrap();
        assert!(f.files().cleanup(&items, threshold).is_err());
        assert_eq!(fs::read(&label).unwrap(), b"bad");
        fs::write(&label, "old").unwrap();
        // The durable append checks real UTC independently of a simulated review date.
        assert!(f.files().cleanup(&items, threshold).is_err());
        assert_eq!(fs::read(&label).unwrap(), b"old");
        assert_eq!(fs::read(path).unwrap(), b"new");
        replay.operations.get_mut(&id).unwrap().updated = time::OffsetDateTime::now_utc() - time::Duration::days(31);
        let mut plan = replay.operations[&id].plan.clone();
        let backup = replay.operations[&id].undo.as_ref().unwrap().restore_from.clone();
        plan.action = Action::Cleanup;
        plan.artifact = Some(id.to_string());
        plan.source = Some(backup.clone());
        plan.destination = backup;
        plan.expected = Some(EntryState::Missing);
        plan.reason = "remove recovery file".into();
        let cleanup = Uuid::new_v4();
        let mut event = replay.events[0].clone();
        event.id = cleanup;
        event.step = Step::Planned(plan);
        replay.apply(event).unwrap();
        assert!(history::history(&f.cfg, &replay, threshold).rows.iter().all(|row| !row.undo));
    }

    #[test]
    fn reconciliation_requires_matching_content_and_preserves_degraded_prefix() {
        let f = Fixture::new();
        let files = f.files();
        let path = f.root.join("capture.md");
        let dst = managed(&f.cfg, &path).unwrap();
        let id = files.plan_item(Action::Create, None, missing(&dst).unwrap(),
            workflows::content(b"yes"), None, "capture").unwrap();
        fs::write(&path, "bad").unwrap();
        files.journal.append(id, Step::Committed { path: dst.path.clone(), undo: None }).unwrap();
        assert!(files.recover(id, true).is_err());
        fs::write(&path, "yes").unwrap();
        files.recover(id, true).unwrap();
        let mut replay = f.journal().read().unwrap();
        assert_eq!(replay.operations[&id].phase, Phase::Recorded);
        replay.degraded = Some("damaged tail".into());
        let view = history::history(&f.cfg, &replay, time::OffsetDateTime::now_utc());
        assert_eq!(view.rows.len(), 1);
        assert!(!view.rows[0].undo && !view.rows[0].reconcile && view.rows[0].cleanup.is_none());
    }

    #[test]
    fn checklist_undo_requires_the_recorded_backup() {
        let f = Fixture::new();
        let path = f.root.join("TODO.md");
        let files = f.files();
        files.create(&path, "one", "capture").unwrap();
        let id = files.edit(&path, "one", "two", None, "task").unwrap();
        assert!(files.edit(&path, "one", "bad", None, "stale").is_err());
        let backup = f.root.join("TODO.md.bak");
        fs::write(&backup, "bad").unwrap();
        assert!(files.edit(&path, "two", "one", Some(id), "undo").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"two");
        fs::write(&backup, "one").unwrap();
        let undo = files.edit(&path, "two", "one", Some(id), "undo").unwrap();
        assert_eq!(f.journal().read().unwrap().operations[&undo].plan.reverses, Some(id));
        assert_eq!(fs::read(path).unwrap(), b"one");
    }

    #[test]
    fn copy_recovery_preserves_changed_output_and_links_trash() {
        let f = Fixture::new();
        let files = f.files();
        let a = f.root.join("first.md");
        let b = f.root.join("second.md");
        let first = files.copy_bytes(&a, b"abc").unwrap();
        let second = files.copy_file(&b, &a, File::open(&a).unwrap()).unwrap();
        fs::write(&b, "xyz").unwrap();
        assert!(files.trash_copy(&second, false).is_err());
        let moved = files.trash_copy(&first, true).unwrap();
        assert!(!a.exists());
        assert_eq!(fs::read(b).unwrap(), b"xyz");
        assert_eq!(fs::read(moved.destination).unwrap(), b"abc");
        let replay = f.journal().read().unwrap();
        assert!(replay.operations.values().any(|s| s.plan.reason == "handoff rollback"
            && s.plan.reverses.is_some() && s.phase == Phase::Recorded));
    }

    #[test]
    fn settings_rollback_never_removes_nonempty_folder() {
        let f = Fixture::new();
        let files = f.files();
        let dir = f.root.join("tab");
        let created = files.new_folder(&dir).unwrap();
        let id = created.1;
        fs::write(dir.join("keep"), "safe").unwrap();
        assert!(files.rollback_folder(created).is_err());
        assert_eq!(fs::read(dir.join("keep")).unwrap(), b"safe");
        assert!(f.journal().read().unwrap().operations.values().any(|s|
            s.plan.reverses == Some(id) && s.phase == Phase::Failed));
    }

    #[test]
    fn workspace_provisioning_records_starters_and_linked_rename_rollback() {
        let mut f = Fixture::new();
        let root = f.root.join("workspace");
        f.cfg.project.root = root.to_str().unwrap().into();
        let files = f.files();
        let scope = files.workspace(&root, true).unwrap();
        files.layout_folder(&scope, "context/milestones").unwrap();
        let old = root.join("PROJECT.md");
        let new = root.join("saved.md");
        files.starter(&scope, &old, "old").unwrap();
        files.intro(&scope, "old", "new").unwrap();
        let id = files.layout_rename(&scope, &old, &new, None).unwrap();
        let undo = files.layout_rename(&scope, &new, &old, Some(id)).unwrap();
        assert_eq!(fs::read(old).unwrap(), b"new");
        let replay = f.journal().read().unwrap();
        assert_eq!(replay.operations[&undo].plan.reverses, Some(id));
        assert!(replay.operations.values().all(|s| s.phase == Phase::Recorded));
    }

    #[test]
    fn housekeeping_preflights_all_receipts_before_undo() {
        let f = Fixture::new();
        let files = f.files();
        let a = f.root.join("a");
        let b = f.root.join("b");
        let dir = f.root.join("archive");
        let x = dir.join("a");
        let y = dir.join("b");
        fs::write(&a, "one").unwrap();
        fs::write(&b, "two").unwrap();
        let ids = files.move_items(&[(a.clone(), x.clone()), (b.clone(), y.clone())],
            None, true, || files.ensure_directory(&dir)).unwrap();
        let reverse = [(x.clone(), a.clone()), (y.clone(), b.clone())];
        fs::write(&y, "bad").unwrap();
        assert!(files.move_items(&reverse, Some(ids.clone()), true, || Ok(())).is_err());
        assert!(x.exists() && !a.exists());
        fs::write(&y, "two").unwrap();
        let undone = files.move_items(&reverse, Some(ids.clone()), true, || Ok(())).unwrap();
        let replay = f.journal().read().unwrap();
        for (id, undo) in ids.into_iter().zip(undone) {
            assert!(matches!(replay.operations[&id].plan.action, Action::Housekeeping));
            assert_eq!(replay.operations[&undo].plan.reverses, Some(id));
        }
        assert!(a.exists() && b.exists());
    }

    #[test]
    fn edit_records_verified_bytes_and_versioned_backup() {
        let f = Fixture::new();
        let path = f.root.join("note.md");
        fs::write(&path, "old").unwrap();
        fs::write(f.root.join("note.md.bak"), "keep").unwrap();
        let before = Identity::capture(&f.cfg, &path).unwrap();
        let receipt = f.files().save(&path, "new").unwrap();
        let replay = f.journal().read().unwrap();
        assert_eq!(replay.events.len(), 5);
        let op = &replay.operations[&replay.events[0].id];
        assert_eq!(op.phase, Phase::Recorded);
        assert!(matches!(op.plan.action, Action::Edit));
        let undo = op.undo.as_ref().unwrap();
        assert_eq!(undo.restore_from.path, receipt.backup.unwrap());
        assert_eq!(undo.restore_from.state, EntryState::File(before));
        assert_eq!(fs::read(&undo.restore_from.path).unwrap(), b"old");
        assert_eq!(fs::read(f.root.join("note.md.bak")).unwrap(), b"keep");
        assert_eq!(op.verified.as_ref(), Some(&undo.restore_to));
        assert_eq!(undo.restore_to.state, EntryState::File(Identity::capture(&f.cfg, &path).unwrap()));
    }

    #[test]
    fn reopened_undo_checks_identity_and_cannot_be_reused() {
        let f = Fixture::new();
        let a = f.root.join("one");
        let b = f.root.join("two");
        fs::write(&a, "abc").unwrap();
        let (_, id) = f.files().move_file(&a, &b, Action::Rename, None).unwrap();
        fs::write(&b, "xyz").unwrap();
        assert!(f.files().move_file(&b, &a, Action::Rename, Some(vec![id])).is_err());
        assert!(!a.exists());
        fs::write(&b, "abc").unwrap();
        let (_, undo) = f.files().move_file(&b, &a, Action::Rename, Some(vec![id])).unwrap();
        let replay = f.journal().read().unwrap();
        assert_eq!(replay.operations[&undo].plan.reverses, Some(id));
        assert_eq!(replay.operations[&undo].phase, Phase::Recorded);
        fs::rename(&a, &b).unwrap();
        assert!(f.files().move_file(&b, &a, Action::Rename, Some(vec![id])).is_err());
        assert_eq!(fs::read(b).unwrap(), b"abc");
    }

    #[test]
    fn collision_after_first_transfer_records_failure_rollback_and_unstarted_item() {
        let f = Fixture::new();
        let a = f.root.join("a");
        let b = f.root.join("b");
        let c = f.root.join("c");
        let dst = f.root.join("collision");
        for path in [&a, &b, &c] { fs::write(path, "keep").unwrap(); }
        let error = f.files().batch(&[
            (a.clone(), dst.clone()), (b.clone(), dst.clone()), (c.clone(), f.root.join("last")),
        ], None, || Ok(())).unwrap_err();
        assert!(error.contains("Restored"));
        assert!(!dst.exists());
        for path in [a, b, c] { assert_eq!(fs::read(path).unwrap(), b"keep"); }
        let replay = f.journal().read().unwrap();
        assert_eq!(replay.operations.len(), 4);
        assert_eq!(replay.operations.values().filter(|s| s.phase == Phase::Failed).count(), 2);
        let original = replay.events[0].id;
        assert!(replay.operations.values().any(|s| s.phase == Phase::Recorded
            && s.plan.reverses == Some(original) && s.plan.reason == "shared move rollback"));
    }

    #[test]
    fn archive_and_trash_restore_only_matching_bytes_from_checked_data_root() {
        let f = Fixture::new();
        let files = f.files();
        for (name, action) in [("archive", Action::Archive), ("trash", Action::Trash)] {
            let dir = f.root.join(name);
            fs::create_dir(&dir).unwrap();
            let path = f.root.join("note");
            fs::write(&path, "old").unwrap();
            let src = managed(&f.cfg, &path).unwrap();
            let stored = checked_target(RootClass::AideData, &dir, &dir.join("stored"), LinkPolicy::RejectLinks).unwrap();
            let (_, id) = files.relocate(&src, &stored, action, None, name).unwrap();
            fs::write(&stored.path, "bad").unwrap();
            assert!(files.relocate(&stored, &src, Action::Restore, Some(id), "restore").is_err());
            assert!(!path.exists());
            fs::write(&stored.path, "old").unwrap();
            let (_, undo) = files.relocate(&stored, &src, Action::Restore, Some(id), "restore").unwrap();
            assert_eq!(f.journal().read().unwrap().operations[&undo].plan.reverses, Some(id));
            assert_eq!(fs::read(path).unwrap(), b"old");
        }
    }

    #[test]
    fn torn_journal_blocks_changes_and_leaves_reads_available() {
        let f = Fixture::new();
        let path = f.root.join("note.md");
        fs::write(&path, "readable").unwrap();
        fs::create_dir(f.root.join("data")).unwrap();
        fs::write(f.root.join("data/operations-v1.jsonl"), b"{").unwrap();
        let error = Files::begin(&f.cfg, f.journal()).err().unwrap();
        assert!(error.contains("journal"));
        assert!(Identity::capture(&f.cfg, &path).is_ok());
        assert_eq!(fs::read(path).unwrap(), b"readable");
    }

    #[test]
    fn uncertain_transfer_is_preserved_and_never_recorded_as_success() {
        let f = Fixture::new();
        let files = f.files();
        let a = f.root.join("a");
        fs::write(&a, "keep").unwrap();
        let source = snapshot(&managed(&f.cfg, &a).unwrap()).unwrap();
        let dst = missing(&managed(&f.cfg, &f.root.join("b")).unwrap()).unwrap();
        let id = files.plan(Action::Move, source.clone(), dst, source.state, None, "move").unwrap();
        let message = files.failed(id, "Check move state. Simulated uncertain publication.".into());
        assert!(message.starts_with("Check move state."));
        assert_eq!(f.journal().read().unwrap().operations[&id].phase, Phase::Uncertain);
        assert!(files.journal.append(id, Step::Recorded).is_err());
    }
}
