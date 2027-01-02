use crate::filesystem::journal::single_link;
use crate::filesystem::{checked_target, LeafState, LinkPolicy, RootClass};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{File, OpenOptions},
    io::{BufRead, BufReader, Seek, Write},
    path::{Path, PathBuf},
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use uuid::Uuid;
const NAME: &str = "provenance-v1.jsonl";
const LOCK: &str = "provenance-v1.lock";
const LIMIT: usize = 1024 * 1024;
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Policy {
    pub exclusions: Vec<String>,
    pub authority: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) enum Change {
    Genesis(Policy),
    Policy(Policy),
    Operation,
    Correction { event: Uuid },
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Event {
    pub id: Uuid,
    pub project: Uuid,
    pub artifact: Option<Uuid>,
    pub operation: Option<Uuid>,
    pub utc: String,
    pub actor: String,
    pub tool: Option<String>,
    pub model: Option<String>,
    pub surface: String,
    pub action: String,
    pub paths: Vec<PathBuf>,
    pub hashes: Vec<String>,
    pub status: String,
    pub authority: String,
    pub change: Change,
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
    Sha256::new()
        .chain_update(previous)
        .chain_update(payload.as_bytes())
        .finalize()
        .into()
}
#[derive(Default)]
pub(crate) struct History {
    pub projects: BTreeMap<Uuid, Policy>,
    pub events: BTreeMap<Uuid, Event>,
}
impl History {
    fn apply(&mut self, event: Event) -> Result<(), String> {
        if self.events.contains_key(&event.id)
            || event.actor.trim().is_empty()
            || event.surface.trim().is_empty()
            || event.authority.trim().is_empty()
            || event.action.trim().is_empty()
            || event.status.trim().is_empty()
        {
            return Err("Missing provenance fields or duplicate event.".into());
        }
        let utc = OffsetDateTime::parse(&event.utc, &Rfc3339).map_err(|e| e.to_string())?;
        if utc.offset() != time::UtcOffset::UTC {
            return Err("UTC required.".into());
        }
        match &event.change {
            Change::Genesis(policy) => {
                if self.projects.contains_key(&event.project) {
                    return Err("Provenance already enabled.".into());
                }
                if policy.authority.trim().is_empty() {
                    return Err("Policy authority required.".into());
                }
                self.projects.insert(event.project, policy.clone());
            }
            change => {
                if !self.projects.contains_key(&event.project) {
                    return Err("Genesis required.".into());
                }
                match change {
                    Change::Policy(policy) => {
                        if policy.authority.trim().is_empty() {
                            return Err("Policy authority required.".into());
                        }
                        self.projects.insert(event.project, policy.clone());
                    }
                    Change::Operation if event.operation.is_none() => {
                        return Err("Operation identity required.".into())
                    }
                    Change::Correction { event: prior } => {
                        if self.events.get(prior).map(|e| e.project) != Some(event.project) {
                            return Err("Correction target missing.".into());
                        }
                    }
                    _ => {}
                }
            }
        }
        self.events.insert(event.id, event);
        Ok(())
    }
}
pub(crate) struct Store {
    root: PathBuf,
}
impl Store {
    pub fn app_data() -> Self {
        Self {
            root: crate::storage::data_dir(),
        }
    }
    fn open(&self, append: bool) -> Result<Option<(File, PathBuf, File)>, String> {
        if !self.root.is_absolute() {
            return Err("Journal requires an absolute AIDE data root.".into());
        }
        crate::filesystem::reject_link_components(&self.root)?;
        if !append && !self.root.try_exists().map_err(|e| e.to_string())? {
            return Ok(None);
        }
        let root = if append {
            crate::filesystem::managed::prepare_directory(&self.root, false)?
        } else {
            self.root.canonicalize().map_err(|e| e.to_string())?
        };
        let gate_path = checked_target(
            RootClass::AideData,
            &root,
            &root.join(LOCK),
            LinkPolicy::RejectLinks,
        )?;
        let mut gate_options = OpenOptions::new();
        gate_options.read(true).write(true);
        if gate_path.leaf == LeafState::Missing {
            gate_options.create_new(true);
        }
        if gate_path.leaf == LeafState::Directory {
            return Err("Journal lock path is a directory.".into());
        }
        let gate = match gate_options.open(&gate_path.path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                let checked = checked_target(
                    RootClass::AideData,
                    &root,
                    &root.join(LOCK),
                    LinkPolicy::RejectLinks,
                )?;
                if checked.leaf != LeafState::File {
                    return Err("Journal lock changed.".into());
                }
                OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open(&checked.path)
                    .map_err(|error| format!("Cannot open journal lock: {error}"))?
            }
            Err(e) => return Err(format!("Cannot open journal lock: {e}")),
        };
        single_link(&gate)?;
        gate.lock()
            .map_err(|e| format!("Cannot lock journal: {e}"))?;
        let current = checked_target(
            RootClass::AideData,
            &root,
            &root.join(LOCK),
            LinkPolicy::RejectLinks,
        )?;
        if current.leaf != LeafState::File
            || same_file::Handle::from_file(gate.try_clone().map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?
                != same_file::Handle::from_path(&current.path).map_err(|e| e.to_string())?
        {
            return Err("Journal lock changed.".into());
        }
        let target = checked_target(
            RootClass::AideData,
            &root,
            &root.join(NAME),
            LinkPolicy::RejectLinks,
        )?;
        let mut options = OpenOptions::new();
        options.read(true).append(append);
        match target.leaf {
            LeafState::Missing if !append => return Ok(None),
            LeafState::Missing => {
                options.create_new(true);
            }
            LeafState::Directory => return Err("Journal path is a directory.".into()),
            LeafState::File => (),
        }
        let file = options
            .open(&target.path)
            .map_err(|e| format!("Cannot open journal: {e}"))?;
        // The lock covers replay, transition validation, append and sync across processes.
        file.lock()
            .map_err(|e| format!("Cannot lock journal: {e}"))?;
        self.check_handle(&file, &target.path)?;
        Ok(Some((file, target.path, gate)))
    }

    fn check_handle(&self, file: &File, path: &Path) -> Result<(), String> {
        single_link(file)?;
        let now = checked_target(
            RootClass::AideData,
            &self.root,
            &self.root.join(NAME),
            LinkPolicy::RejectLinks,
        )?;
        let handle = same_file::Handle::from_file(file.try_clone().map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        if now.leaf != LeafState::File
            || now.path != path
            || handle != same_file::Handle::from_path(path).map_err(|e| e.to_string())?
        {
            return Err("Journal changed while open.".into());
        }
        Ok(())
    }

    fn scan(file: &File) -> Result<(History, [u8; 32]), String> {
        let mut history = History::default();
        let mut previous = [0; 32];
        let mut reader = BufReader::new(file);
        loop {
            let mut bytes = Vec::new();
            let count = std::io::Read::take(&mut reader, (LIMIT + 1) as u64)
                .read_until(b'\n', &mut bytes)
                .map_err(|e| e.to_string())?;
            if count == 0 {
                break;
            }
            if count > LIMIT || !bytes.ends_with(b"\n") {
                return Err("Incomplete or oversized provenance entry.".into());
            }
            let line: Line = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
            if line.version != 1
                || line.previous != previous
                || line.digest != digest(&previous, &line.payload)
            {
                return Err("Broken provenance chain.".into());
            }
            history.apply(serde_json::from_str(&line.payload).map_err(|e| e.to_string())?)?;
            previous = line.digest;
        }
        Ok((history, previous))
    }
    pub fn read(&self) -> Result<History, String> {
        let Some((file, path, _gate)) = self.open(false)? else {
            return Ok(History::default());
        };
        let (history, _) = Self::scan(&file)?;
        self.check_handle(&file, &path)?;
        Ok(history)
    }
    pub fn append(&self, mut event: Event) -> Result<(), String> {
        let (mut file, path, _gate) = self.open(true)?.ok_or("Provenance unavailable.")?;
        let (mut history, previous) = Self::scan(&file)?;
        event.utc = OffsetDateTime::now_utc()
            .format(&Rfc3339)
            .map_err(|e| e.to_string())?;
        history.apply(event.clone())?;
        let payload = serde_json::to_string(&event).map_err(|e| e.to_string())?;
        let line = Line {
            version: 1,
            previous,
            digest: digest(&previous, &payload),
            payload,
        };
        let mut bytes = serde_json::to_vec(&line).map_err(|e| e.to_string())?;
        bytes.push(b'\n');
        if bytes.len() > LIMIT {
            return Err("Provenance entry too large.".into());
        }
        self.check_handle(&file, &path)?;
        file.write_all(&bytes)
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())?;
        file.rewind().map_err(|e| e.to_string())?;
        Self::scan(&file)?;
        self.check_handle(&file, &path)
    }
}
