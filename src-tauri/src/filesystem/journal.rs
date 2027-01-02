//! Fixed AIDE-data file. No caller-supplied paths or repair-on-open behavior.
use super::{checked_target, managed, reject_link_components, LeafState, LinkPolicy, RootClass};
use crate::operations::{Event, Plan, Replay, Step};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::collections::HashSet;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use uuid::Uuid;

const NAME: &str = "operations-v1.jsonl";
const LOCK: &str = "operations-v1.lock";
const LIMIT: usize = 1024 * 1024;

pub(crate) fn single_link(file: &File) -> Result<(), String> {
    #[cfg(windows)]
    let count = {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{Foundation::HANDLE, Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        }};
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // The borrowed handle stays live and the output is writable for this call.
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
            .map_err(|e| format!("Cannot check journal link count: {e}"))?;
        info.nNumberOfLinks
    };
    #[cfg(unix)]
    let count = {
        use std::os::unix::fs::MetadataExt;
        file.metadata().map_err(|e| e.to_string())?.nlink()
    };
    #[cfg(not(any(unix, windows)))]
    let count = 0;
    if count != 1 { return Err("Journal must have exactly one file link.".into()); }
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Line {
    version: u8,
    previous: [u8; 32],
    payload: String,
    digest: [u8; 32],
}

fn digest(previous: &[u8; 32], payload: &str) -> [u8; 32] {
    Sha256::new().chain_update(previous).chain_update(payload.as_bytes()).finalize().into()
}

fn decode(bytes: &[u8], previous: [u8; 32], replay: &mut Replay) -> Result<[u8; 32], String> {
    if bytes.len() > LIMIT || !bytes.ends_with(b"\n") {
        return Err("Oversized or incomplete journal entry.".into());
    }
    let line: Line = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    if line.version != 1 || line.previous != previous || line.digest != digest(&previous, &line.payload) {
        return Err("Unsupported version or broken journal checksum chain.".into());
    }
    replay.apply(serde_json::from_str(&line.payload).map_err(|e| e.to_string())?)?;
    Ok(line.digest)
}

fn scan(file: &mut File) -> Result<(Replay, [u8; 32]), String> {
    file.rewind().map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(file);
    let mut replay = Replay::default();
    let mut previous = [0; 32];
    let mut bytes = Vec::new();
    loop {
        bytes.clear();
        let n = reader.by_ref().take(LIMIT as u64 + 1).read_until(b'\n', &mut bytes)
            .map_err(|e| format!("Journal read failed: {e}"))?;
        if n == 0 { break; }
        match decode(&bytes, previous, &mut replay) {
            Ok(hash) => previous = hash,
            Err(reason) => {
                replay.degraded = Some(format!("Journal entry {}: {reason} Later state is unknown. Appends blocked.",
                    replay.events.len() + 1));
                break;
            }
        }
    }
    Ok((replay, previous))
}

pub(crate) struct Journal {
    root: PathBuf,
}

impl Journal {
    #[cfg(test)]
    pub(crate) fn isolated(root: PathBuf) -> Self { Self { root } }

    pub fn app_data() -> Self { Self { root: crate::storage::data_dir() } }

    pub(crate) fn copy_trash(&self, slug: &str, id: Uuid, original: &Path) -> Result<PathBuf, String> {
        super::plain_filename(slug)?;
        let name = original.file_name().and_then(|s| s.to_str()).ok_or("Missing copy name.")?;
        super::plain_filename(name)?;
        reject_link_components(&self.root)?;
        let root = self.root.canonicalize().map_err(|e| e.to_string())?;
        let path = root.join("trash").join(slug).join(format!("{id}-{name}"));
        checked_target(RootClass::AideData, &root, &path, LinkPolicy::RejectLinks).map(|t| t.path)
    }

    fn open(&self, append: bool) -> Result<Option<(File, PathBuf, File)>, String> {
        if !self.root.is_absolute() { return Err("Journal requires an absolute AIDE data root.".into()); }
        reject_link_components(&self.root)?;
        if !append && !self.root.try_exists().map_err(|e| e.to_string())? { return Ok(None); }
        let root = if append {
            managed::prepare_directory(&self.root, false)?
        } else {
            self.root.canonicalize().map_err(|e| e.to_string())?
        };
        let gate_path = checked_target(RootClass::AideData, &root, &root.join(LOCK), LinkPolicy::RejectLinks)?;
        let mut gate_options = OpenOptions::new();
        gate_options.read(true).write(true);
        if gate_path.leaf == LeafState::Missing { gate_options.create_new(true); }
        if gate_path.leaf == LeafState::Directory { return Err("Journal lock path is a directory.".into()); }
        let gate = match gate_options.open(&gate_path.path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                let checked = checked_target(RootClass::AideData, &root, &root.join(LOCK), LinkPolicy::RejectLinks)?;
                if checked.leaf != LeafState::File { return Err("Journal lock changed.".into()); }
                OpenOptions::new().read(true).write(true).open(&checked.path)
                    .map_err(|error| format!("Cannot open journal lock: {error}"))?
            }
            Err(e) => return Err(format!("Cannot open journal lock: {e}")),
        };
        single_link(&gate)?;
        gate.lock().map_err(|e| format!("Cannot lock journal: {e}"))?;
        let current = checked_target(RootClass::AideData, &root, &root.join(LOCK), LinkPolicy::RejectLinks)?;
        if current.leaf != LeafState::File ||
            same_file::Handle::from_file(gate.try_clone().map_err(|e| e.to_string())?).map_err(|e| e.to_string())?
                != same_file::Handle::from_path(&current.path).map_err(|e| e.to_string())? {
            return Err("Journal lock changed.".into());
        }
        let target = checked_target(RootClass::AideData, &root, &root.join(NAME), LinkPolicy::RejectLinks)?;
        let mut options = OpenOptions::new();
        options.read(true).append(append);
        match target.leaf {
            LeafState::Missing if !append => return Ok(None),
            LeafState::Missing => { options.create_new(true); }
            LeafState::Directory => return Err("Journal path is a directory.".into()),
            LeafState::File => (),
        }
        let file = options.open(&target.path).map_err(|e| format!("Cannot open journal: {e}"))?;
        // The lock covers replay, transition validation, append and sync across processes.
        file.lock().map_err(|e| format!("Cannot lock journal: {e}"))?;
        self.check_handle(&file, &target.path)?;
        Ok(Some((file, target.path, gate)))
    }

    fn check_handle(&self, file: &File, path: &Path) -> Result<(), String> {
        single_link(file)?;
        let now = checked_target(RootClass::AideData, &self.root, &self.root.join(NAME), LinkPolicy::RejectLinks)?;
        let handle = same_file::Handle::from_file(file.try_clone().map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        if now.leaf != LeafState::File || now.path != path
            || handle != same_file::Handle::from_path(path).map_err(|e| e.to_string())? {
            return Err("Journal changed while open.".into());
        }
        Ok(())
    }

    pub fn read(&self) -> Result<Replay, String> {
        let Some((mut file, path, _gate)) = self.open(false)? else { return Ok(Replay::default()); };
        let (replay, _) = scan(&mut file)?;
        self.check_handle(&file, &path)?;
        Ok(replay)
    }

    pub fn plan(&self, plan: Plan) -> Result<Uuid, String> {
        let id = Uuid::new_v4();
        self.append(id, Step::Planned(plan))?;
        Ok(id)
    }

    pub fn append(&self, id: Uuid, step: Step) -> Result<(), String> {
        let (mut file, path, _gate) = self.open(true)?.ok_or("Journal unavailable.")?;
        let (mut replay, previous) = scan(&mut file)?;
        if let Some(reason) = &replay.degraded { return Err(reason.clone()); }
        let utc = OffsetDateTime::now_utc().format(&Rfc3339).map_err(|e| e.to_string())?;
        let event = Event { id, utc, step };
        let payload = serde_json::to_string(&event).map_err(|e| e.to_string())?;
        replay.apply(event)?;
        let line = Line { version: 1, previous, digest: digest(&previous, &payload), payload };
        let mut bytes = serde_json::to_vec(&line).map_err(|e| e.to_string())?;
        bytes.push(b'\n');
        if bytes.len() > LIMIT { return Err("Operation exceeds journal entry limit.".into()); }
        self.check_handle(&file, &path)?;
        file.write_all(&bytes).and_then(|_| file.sync_all())
            .map_err(|e| format!("Journal write uncertain for {id}. Reconcile before retrying: {e}"))?;
        #[cfg(unix)]
        File::open(path.parent().ok_or("Missing journal parent.")?).and_then(|dir| dir.sync_all())
            .map_err(|e| format!("Journal directory sync uncertain for {id}: {e}"))?;
        self.check_handle(&file, &path).map_err(|e| format!("Reconcile journal operation {id}: {e}"))
    }

    /// Compact only an explicitly confirmed, closed set of old recorded operations.
    /// The checkpoint preserves the previous chain digest and a cumulative count.
    pub fn retire(&self, project: &str, selected: &[Uuid]) -> Result<usize, String> {
        self.retire_at(project, selected, OffsetDateTime::now_utc())
    }

    fn retire_at(&self, project: &str, selected: &[Uuid], now: OffsetDateTime) -> Result<usize, String> {
        if selected.is_empty() { return Err("Select old operations to retire.".into()); }
        let ids: HashSet<Uuid> = selected.iter().copied().collect();
        if ids.len() != selected.len() { return Err("Duplicate retirement selection.".into()); }
        let (mut file, path, _gate) = self.open(true)?.ok_or("Journal unavailable.")?;
        let (replay, prior_digest) = scan(&mut file)?;
        if let Some(reason) = replay.degraded { return Err(reason); }
        for id in &ids {
            let status = replay.operations.get(id).ok_or("Unknown operation.")?;
            if status.plan.project != project || !status.eligible_for_review(now) {
                return Err("Operation is not eligible for retirement.".into());
            }
        }
        for (id, status) in &replay.operations {
            let linked = status.plan.reverses.or_else(|| {
                if matches!(status.plan.action, crate::operations::Action::Cleanup) {
                    status.plan.artifact.as_ref()?.parse::<Uuid>().ok()
                } else { None }
            });
            if linked.is_some_and(|prior| ids.contains(id) != ids.contains(&prior)) {
                return Err("Select all linked operations together.".into());
            }
        }
        let previous_total = replay.events.first().and_then(|event| match &event.step {
            Step::Retirement { total, .. } => Some(*total),
            _ => None,
        }).unwrap_or(0);
        let checkpoint = Event {
            id: Uuid::new_v4(),
            utc: now.format(&Rfc3339).map_err(|e| e.to_string())?,
            step: Step::Retirement {
                total: previous_total + ids.len() as u64,
                prior_digest,
            },
        };
        let retained: Vec<Event> = std::iter::once(checkpoint)
            .chain(replay.events.into_iter().filter(|event|
                !ids.contains(&event.id) && !matches!(&event.step, Step::Retirement { .. })))
            .collect();
        let mut checked = Replay::default();
        for event in &retained { checked.apply(event.clone())?; }
        let root = path.parent().ok_or("Missing journal folder.")?;
        let temporary = root.join(format!("operations-{}.tmp", Uuid::new_v4()));
        let target = checked_target(RootClass::AideData, root, &temporary, LinkPolicy::RejectLinks)?;
        let mut staged = OpenOptions::new().read(true).write(true).create_new(true)
            .open(&target.path).map_err(|e| e.to_string())?;
        let mut previous = [0; 32];
        for event in retained {
            let payload = serde_json::to_string(&event).map_err(|e| e.to_string())?;
            let hash = digest(&previous, &payload);
            let line = Line { version: 1, previous, payload, digest: hash };
            let mut bytes = serde_json::to_vec(&line).map_err(|e| e.to_string())?;
            bytes.push(b'\n');
            if bytes.len() > LIMIT { return Err("Retained journal entry is too large.".into()); }
            staged.write_all(&bytes).map_err(|e| e.to_string())?;
            previous = hash;
        }
        staged.sync_all().map_err(|e| e.to_string())?;
        let (validated, _) = scan(&mut staged)?;
        if validated.degraded.is_some() { return Err("Staged journal failed validation.".into()); }
        self.check_handle(&file, &path)?;
        drop(staged);
        drop(file);
        super::replace_file_atomic(&target.path, &path)
            .map_err(|e| format!("Retirement did not publish. Check {}: {e}", target.path.display()))?;
        Ok(ids.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::operations::{Action, Actor, EntryState, Identity, Phase, Target, UndoReceipt};
    use std::fs;

    struct Fixture(Journal);
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("aide-journal-{}", Uuid::new_v4()));
            fs::create_dir(&root).unwrap();
            Self(Journal { root })
        }

        fn plan(&self) -> Plan {
            Plan {
                project: "sample".into(), artifact: None, revision: None, action: Action::Create,
                source: None, expected: None, destination: Target {
                    path: self.0.root.join("note.md"), state: EntryState::Missing,
                },
                actor: Actor::default(), authority: "user".into(), reason: "capture".into(),
                classification: "private".into(), reverses: None,
            }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0.root); }
    }

    #[test]
    fn retirement_keeps_checkpoint_and_live_operations() {
        let fixture = Fixture::new();
        let journal = &fixture.0;
        let first = fixture.plan();
        let first_id = journal.plan(first.clone()).unwrap();
        let result = Target {
            path: first.destination.path.clone(),
            state: EntryState::File(Identity { bytes: 3, sha256: Sha256::digest(b"abc").into() }),
        };
        journal.append(first_id, Step::Committed {
            path: result.path.clone(), undo: Some(UndoReceipt {
                original: first_id, restore_from: result.clone(), restore_to: first.destination.clone(),
            }),
        }).unwrap();
        journal.append(first_id, Step::Verified(result.clone())).unwrap();
        journal.append(first_id, Step::Recorded).unwrap();
        let second_id = journal.plan(Plan {
            destination: Target { path: journal.root.join("other.md"), state: EntryState::Missing },
            ..fixture.plan()
        }).unwrap();
        let before = journal.read().unwrap();
        let old_digest = scan(&mut OpenOptions::new().read(true).open(journal.root.join(NAME)).unwrap()).unwrap().1;
        let future = before.operations[&first_id].updated + time::Duration::days(31);
        assert_eq!(journal.retire_at("sample", &[first_id], future).unwrap(), 1);
        let after = journal.read().unwrap();
        assert!(!after.operations.contains_key(&first_id));
        assert_eq!(after.operations[&second_id].phase, Phase::Planned);
        assert!(matches!(&after.events[0].step, Step::Retirement { total: 1, prior_digest }
            if *prior_digest == old_digest));
        assert_eq!(after.events.len(), 2);
    }

    #[test]
    fn retirement_refuses_to_separate_linked_undo() {
        let fixture = Fixture::new();
        let journal = &fixture.0;
        let first = fixture.plan();
        let first_id = journal.plan(first.clone()).unwrap();
        let result = Target {
            path: first.destination.path.clone(),
            state: EntryState::File(Identity { bytes: 3, sha256: Sha256::digest(b"abc").into() }),
        };
        journal.append(first_id, Step::Committed {
            path: result.path.clone(), undo: Some(UndoReceipt {
                original: first_id, restore_from: result.clone(), restore_to: first.destination.clone(),
            }),
        }).unwrap();
        journal.append(first_id, Step::Verified(result.clone())).unwrap();
        journal.append(first_id, Step::Recorded).unwrap();
        let undo_id = journal.plan(Plan {
            action: Action::Undo, source: Some(result), reverses: Some(first_id), ..first
        }).unwrap();
        let future = journal.read().unwrap().operations[&first_id].updated + time::Duration::days(31);
        assert!(journal.retire_at("sample", &[first_id], future).is_err());
        assert!(journal.read().unwrap().operations.contains_key(&undo_id));
    }

    #[test]
    fn replay_surfaces_both_unrecorded_phases_and_links_undo() {
        let fixture = Fixture::new();
        let journal = &fixture.0;
        assert!(journal.read().unwrap().events.is_empty());
        assert!(!journal.root.join(NAME).exists());
        let plan = fixture.plan();
        let id = journal.plan(plan.clone()).unwrap();
        assert!(journal.append(id, Step::Recorded).is_err());
        let path = plan.destination.path.clone();
        let result = Target {
            path: path.clone(),
            state: EntryState::File(Identity { bytes: 3, sha256: Sha256::digest(b"abc").into() }),
        };
        let receipt = UndoReceipt {
            original: id, restore_from: result.clone(), restore_to: plan.destination.clone(),
        };
        journal.append(id, Step::Committed { path, undo: Some(receipt) }).unwrap();
        let reopened = Journal { root: journal.root.clone() };
        let replay = reopened.read().unwrap();
        assert_eq!(replay.committed_unrecorded().count(), 1);
        assert_eq!(replay.operations[&id].phase, Phase::Committed);
        reopened.append(id, Step::Verified(result.clone())).unwrap();
        assert_eq!(journal.read().unwrap().committed_unrecorded().count(), 1);
        journal.append(id, Step::Recorded).unwrap();
        let replay = journal.read().unwrap();
        assert_eq!(replay.committed_unrecorded().count(), 0);
        let status = &replay.operations[&id];
        assert!(!status.eligible_for_review(status.updated + time::Duration::days(29)));
        assert!(status.eligible_for_review(status.updated + time::Duration::days(30)));
        assert!(replay.events.iter().all(|e| e.utc.ends_with('Z')));
        let undo = Plan { action: Action::Undo, source: Some(result), reverses: Some(id), ..plan };
        let mut invalid = undo.clone();
        invalid.project = "other".into();
        assert!(journal.plan(invalid).is_err());
        let undo_id = journal.plan(undo).unwrap();
        let replay = journal.read().unwrap();
        assert_ne!(undo_id, id);
        assert_eq!(replay.operations[&undo_id].plan.reverses, Some(id));
        assert_eq!(replay.operations[&id].phase, Phase::Recorded);
        assert_eq!(replay.events.len(), 5);
    }

    #[test]
    fn torn_tail_preserves_valid_prefix_and_blocks_writes() {
        let fixture = Fixture::new();
        let id = fixture.0.plan(fixture.plan()).unwrap();
        let file = fixture.0.root.join(NAME);
        OpenOptions::new().append(true).open(&file).unwrap().write_all(b"{").unwrap();
        let before = fs::read(&file).unwrap();
        let replay = fixture.0.read().unwrap();
        assert!(replay.degraded.unwrap().contains("entry 2"));
        assert_eq!(replay.operations[&id].phase, Phase::Planned);
        assert!(fixture.0.plan(fixture.plan()).is_err());
        assert_eq!(before, fs::read(file).unwrap());
    }

    #[test]
    fn refuses_hard_link_to_another_file() {
        let fixture = Fixture::new();
        let other = fixture.0.root.join("other");
        fs::write(&other, b"").unwrap();
        fs::hard_link(&other, fixture.0.root.join(NAME)).unwrap();
        assert!(fixture.0.plan(fixture.plan()).is_err());
        assert_eq!(fs::metadata(other).unwrap().len(), 0);
    }

    #[test]
    fn modified_complete_entry_is_degraded() {
        let fixture = Fixture::new();
        fixture.0.plan(fixture.plan()).unwrap();
        let file = fixture.0.root.join(NAME);
        let text = fs::read_to_string(&file).unwrap();
        fs::write(file, text.replace("sample", "edited")).unwrap();
        let replay = fixture.0.read().unwrap();
        assert!(replay.degraded.is_some());
        assert!(replay.events.is_empty());
    }

    #[test]
    fn captured_identity_checks_root_and_distinguishes_equal_lengths() {
        let fixture = Fixture::new();
        let mut cfg = crate::config::Config::default();
        cfg.project.root = fixture.0.root.to_str().unwrap().into();
        let file = fixture.plan().destination.path;
        fs::write(&file, b"abc").unwrap();
        let first = Identity::capture(&cfg, &file).unwrap();
        assert_eq!(first.bytes, 3);
        fs::write(&file, b"xyz").unwrap();
        assert_ne!(first, Identity::capture(&cfg, &file).unwrap());
        assert!(Identity::capture(&cfg, &fixture.0.root.join("../outside")).is_err());
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn refuses_linked_journal() {
        let fixture = Fixture::new();
        let other = fixture.0.root.join("unrelated");
        fs::write(&other, b"").unwrap();
        let path = fixture.0.root.join(NAME);
        #[cfg(unix)]
        std::os::unix::fs::symlink(&other, &path).unwrap();
        #[cfg(windows)]
        if let Err(e) = std::os::windows::fs::symlink_file(&other, &path) {
            if e.raw_os_error() == Some(1314) { return; }
            panic!("Cannot create test link: {e}");
        }
        assert!(fixture.0.plan(fixture.plan()).is_err());
        assert!(fixture.0.read().is_err());
        assert_eq!(fs::metadata(other).unwrap().len(), 0);
    }
}
