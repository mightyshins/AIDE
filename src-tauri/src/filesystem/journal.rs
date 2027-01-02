//! Fixed AIDE-data file. No caller-supplied paths or repair-on-open behavior.
use super::{checked_target, managed, reject_link_components, LeafState, LinkPolicy, RootClass};
use crate::operations::{Event, Plan, Replay, Step};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, Write};
use std::path::{Path, PathBuf};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use uuid::Uuid;

const NAME: &str = "operations-v1.jsonl";
const LIMIT: usize = 1024 * 1024;

fn single_link(file: &File) -> Result<(), String> {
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

    fn open(&self, append: bool) -> Result<Option<(File, PathBuf)>, String> {
        if !self.root.is_absolute() { return Err("Journal requires an absolute AIDE data root.".into()); }
        reject_link_components(&self.root)?;
        if !append && !self.root.try_exists().map_err(|e| e.to_string())? { return Ok(None); }
        let root = if append {
            managed::prepare_directory(&self.root, false)?
        } else {
            self.root.canonicalize().map_err(|e| e.to_string())?
        };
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
        Ok(Some((file, target.path)))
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
        let Some((mut file, path)) = self.open(false)? else { return Ok(Replay::default()); };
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
        let (mut file, path) = self.open(true)?.ok_or("Journal unavailable.")?;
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
