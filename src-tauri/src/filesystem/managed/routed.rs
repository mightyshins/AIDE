//! File commands only. Other workflows still use their existing managed primitives.
use super::*;
use crate::filesystem::journal::Journal;
use crate::operations::{Action, Actor, EntryState, Identity, Plan, Step, Target, UndoReceipt};
use sha2::{Digest, Sha256};
use uuid::Uuid;

static FILE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(crate) struct Files<'a> {
    cfg: &'a Config,
    journal: Journal,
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
        if let Some(error) = journal.read().map_err(blocked)?.degraded {
            return Err(blocked(error));
        }
        Ok(Self { cfg, journal, _guard: guard })
    }

    fn plan(&self, action: Action, source: Target, destination: Target,
            expected: EntryState, reverses: Option<Uuid>, reason: &str) -> Result<Uuid, String> {
        self.journal.plan(Plan {
            project: self.cfg.project.slug.clone(), artifact: None, revision: None,
            action: if reverses.is_some() { Action::Undo } else { action },
            source: Some(source), destination, reverses,
            expected: Some(expected),
            actor: Actor { id: None, kind: Some(if reason.ends_with("rollback") { "system" } else { "user" }.into()) }, authority: "file command".into(),
            reason: reason.into(), classification: "recovery".into(),
        }).map_err(blocked)
    }

    fn failed(&self, id: Uuid, error: String) -> String {
        let uncertain = error.starts_with("Check move state.") || error.starts_with("Saved ");
        let step = if uncertain { Step::Uncertain(error.clone()) } else { Step::Failed(error.clone()) };
        match self.journal.append(id, step) {
            Ok(()) if !uncertain => error,
            Ok(()) => format!("{error} Check operation {id}."),
            Err(e) => format!("Check move state. {error} Could not record outcome for {id}: {e}"),
        }
    }

    fn finish(&self, path: &Path, undo: UndoReceipt, verify: impl FnOnce() -> Result<Target, String>) -> Result<(), String> {
        let id = undo.original;

        let result = (|| -> Result<(), String> {
            self.journal.append(id, Step::Committed { path: path.to_path_buf(), undo: Some(undo) })?;
            self.journal.append(id, Step::Verified(verify()?))?;
            self.journal.append(id, Step::Recorded)
        })();
        result.map_err(|e| format!("Change committed. Check {} and operation {id} before retrying: {e}", path.display()))
    }

    pub fn save(&self, path: &Path, text: &str) -> Result<WriteReceipt, String> {
        let file = managed(self.cfg, path)?;
        let before = snapshot(&file)?;
        let expected = Target {
            path: file.path.clone(),
            state: EntryState::File(Identity {
                bytes: text.len() as u64, sha256: Sha256::digest(text.as_bytes()).into(),
            }),
        };
        let id = self.plan(Action::Edit, before.clone(), before.clone(), expected.state.clone(), None, "save file")?;
        let receipt = (|| {
            if snapshot(&file)? != before { return Err("File changed before save.".into()); }
            let EntryState::File(identity) = &before.state else { return Err("Missing edit identity.".into()); };
            publish_checked(file.clone(), text, LeafState::File, Some(identity))
        })().map_err(|e| self.failed(id, e))?;
        let backup = receipt.backup.as_ref().ok_or_else(|| format!("Change committed. Missing backup for {id}."))?;
        let previous = Target { path: backup.clone(), state: before.state };
        // For an edit, the backup supplies the previous bytes and the edited file is the destination.
        let undo = UndoReceipt { original: id, restore_from: previous.clone(), restore_to: expected.clone() };
        self.finish(&file.path, undo, || {
            let actual = snapshot(&file)?;
            if actual != expected || snapshot(&checked_target(file.class, &file.root, backup, file.link_policy)?)? != previous {
                return Err(format!("Saved file or backup differs from expected content. Check {}.", backup.display()));
            }
            Ok(actual)
        })?;
        Ok(receipt)
    }

    fn relocate(&self, src: &CheckedTarget, dst: &CheckedTarget, action: Action,
                reverses: Option<Uuid>, reason: &str) -> Result<(MoveReceipt, Uuid), String> {
        let before = snapshot(src)?;
        let id = self.plan(action, before.clone(), missing(dst)?, before.state.clone(), reverses, reason)?;
        self.commit_move(src, dst, before, id)
    }

    fn commit_move(&self, src: &CheckedTarget, dst: &CheckedTarget, before: Target,
                   id: Uuid) -> Result<(MoveReceipt, Uuid), String> {
        let receipt = (|| {
            if snapshot(src)? != before { return Err("Source changed before move.".into()); }
            transfer(src, dst)
        })().map_err(|e| self.failed(id, e))?;
        let expected = Target { path: dst.path.clone(), state: before.state };
        let undo = UndoReceipt {
            original: id, restore_from: expected.clone(),
            restore_to: Target { path: src.path.clone(), state: EntryState::Missing },
        };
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
            match self.plan(Action::Move, before.clone(), destination.clone(), before.state.clone(), original, "shared move") {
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
                        match self.relocate(new, old, Action::Undo, Some(id), "shared move rollback") {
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
            if let Err(e) = self.journal.append(id, Step::Failed("Batch stopped before transfer.".into())) {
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
    fn edit_records_verified_bytes_and_versioned_backup() {
        let f = Fixture::new();
        let path = f.root.join("note.md");
        fs::write(&path, "old").unwrap();
        fs::write(f.root.join("note.md.bak"), "keep").unwrap();
        let before = Identity::capture(&f.cfg, &path).unwrap();
        let receipt = f.files().save(&path, "new").unwrap();
        let replay = f.journal().read().unwrap();
        assert_eq!(replay.events.len(), 4);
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
