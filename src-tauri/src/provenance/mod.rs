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
use crate::storage::find_config;
use crate::{config::Config, operations::{EntryState, Replay, Step, Target}};
const NAME: &str = "provenance-v1.jsonl";
const LOCK: &str = "provenance-v1.lock";
const ANCHOR: &str = "provenance-anchor-v1.json";
const LIMIT: usize = 1024 * 1024;
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Anchor {
    digest: [u8; 32],
    projects: BTreeMap<Uuid, PathBuf>,
}

fn read_anchor() -> Result<Option<Anchor>, String> {
    let root = crate::storage::config_dir();
    if !root.exists() { return Ok(None); }
    let target = checked_target(RootClass::AideData, &root, &root.join(ANCHOR), LinkPolicy::RejectLinks)?;
    match target.leaf {
        LeafState::Missing => Ok(None),
        LeafState::File => serde_json::from_slice(&std::fs::read(&target.path).map_err(|e| e.to_string())?)
            .map(Some).map_err(|e| e.to_string()),
        _ => Err("Provenance anchor is not a regular file.".into()),
    }
}

fn write_anchor(anchor: &Anchor) -> Result<(), String> {
    let root = crate::storage::config_dir().canonicalize().map_err(|e| e.to_string())?;
    let target = checked_target(RootClass::AideData, &root, &root.join(ANCHOR), LinkPolicy::RejectLinks)?;
    let temporary = root.join(format!(".provenance-anchor-{}.tmp", Uuid::new_v4()));
    let temporary = checked_target(RootClass::AideData, &root, &temporary, LinkPolicy::RejectLinks)?;
    let mut file = OpenOptions::new().write(true).create_new(true).open(&temporary.path)
        .map_err(|e| e.to_string())?;
    file.write_all(&serde_json::to_vec(anchor).map_err(|e| e.to_string())?)
        .and_then(|_| file.sync_all()).map_err(|e| e.to_string())?;
    drop(file);
    let current = checked_target(RootClass::AideData, &root, &target.path, LinkPolicy::RejectLinks)?;
    if current.leaf != target.leaf { return Err("Provenance anchor changed.".into()); }
    if target.leaf == LeafState::Missing {
        crate::filesystem::move_no_replace(&temporary.path, &target.path).map_err(|e| e.to_string())
    } else {
        crate::filesystem::replace_file_atomic(&temporary.path, &target.path)
    }
}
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
                        let prior = self.projects.get(&event.project).ok_or("Genesis required.")?;
                        if !prior.exclusions.iter().all(|item| policy.exclusions.contains(item)) {
                            return Err("Provenance policy cannot remove a recorded exclusion.".into());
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
    fn verified_prefix(&self) -> (History, Option<String>) {
        let Some((file, path, _gate)) = self.open(false).ok().flatten() else {
            return (History::default(), read_anchor().ok().flatten().map(|_| "Provenance log is missing but its anchor remains.".into()));
        };
        let mut history = History::default();
        let mut previous = [0; 32];
        let mut reader = BufReader::new(file.try_clone().unwrap_or(file));
        loop {
            let mut bytes = Vec::new();
            let count = match std::io::Read::take(&mut reader, (LIMIT + 1) as u64).read_until(b'\n', &mut bytes) {
                Ok(count) => count, Err(error) => return (history, Some(error.to_string())),
            };
            if count == 0 { break; }
            let result = (|| -> Result<[u8; 32], String> {
                if count > LIMIT || !bytes.ends_with(b"\n") { return Err("Incomplete or oversized provenance entry.".into()); }
                let line: Line = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
                if line.version != 1 || line.previous != previous || line.digest != digest(&previous, &line.payload) {
                    return Err("Broken provenance chain.".into());
                }
                history.apply(serde_json::from_str(&line.payload).map_err(|error| error.to_string())?)?;
                Ok(line.digest)
            })();
            match result { Ok(head) => previous = head, Err(error) => return (history, Some(error)) }
        }
        let warning = match read_anchor() {
            Ok(Some(anchor)) if anchor.digest == previous => None,
            Ok(_) => Some("Provenance log and independent anchor disagree.".into()),
            Err(error) => Some(error),
        };
        (history, warning)
    }
    pub fn read(&self) -> Result<History, String> {
        let Some((file, path, _gate)) = self.open(false)? else {
            if read_anchor()?.is_some() { return Err("Provenance log is missing but its anchor remains.".into()); }
            return Ok(History::default());
        };
        let (history, head) = Self::scan(&file)?;
        match read_anchor()? {
            Some(anchor) if anchor.digest == head => (),
            _ => return Err("Provenance log and independent anchor disagree.".into()),
        }
        self.check_handle(&file, &path)?;
        Ok(history)
    }
    pub fn append(&self, mut event: Event) -> Result<(), String> {
        let (mut file, path, _gate) = self.open(true)?.ok_or("Provenance unavailable.")?;
        let (mut history, previous) = Self::scan(&file)?;
        let mut anchor = match read_anchor()? {
            Some(anchor) if anchor.digest == previous => anchor,
            None if history.events.is_empty() => Anchor::default(),
            _ => return Err("Provenance log and independent anchor disagree.".into()),
        };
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
        if matches!(&event.change, Change::Genesis(_)) {
            let root = event.paths.first().ok_or("Genesis requires a project root.")?;
            if anchor.projects.values().any(|prior| prior == root
                || same_file::is_same_file(prior, root).unwrap_or(false)) {
                return Err("Project root is already bound to provenance.".into());
            }
            anchor.projects.insert(event.project, root.clone());
        }
        anchor.digest = line.digest;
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
        let (_, validated_head) = Self::scan(&file)?;
        if validated_head != anchor.digest { return Err("Provenance append did not verify.".into()); }
        self.check_handle(&file, &path)?;
        write_anchor(&anchor)
    }
}

pub(crate) struct Route {
    project: Uuid,
    store: Store,
}

impl Route {
    pub fn open(cfg: &Config) -> Result<Option<Self>, String> {
        let store = Store::app_data();
        let history = store.read()?;
        let root = PathBuf::from(&cfg.project.root);
        if let Some(anchor) = read_anchor()? {
            for (bound_id, bound_root) in &anchor.projects {
                let same_root = bound_root == &root
                    || same_file::is_same_file(bound_root, &root).unwrap_or(false);
                if (cfg.project.id == Some(*bound_id) && (!same_root || !cfg.provenance.enabled))
                    || (same_root && cfg.project.id != Some(*bound_id)) {
                    return Err("Provenance identity is bound to the original UUID and root.".into());
                }
            }
        }
        if history.events.values().any(|entry| matches!(&entry.change, Change::Genesis(_))
            && entry.paths.first().is_some_and(|prior| prior == &root
                || same_file::is_same_file(prior, &root).unwrap_or(false))
            && (cfg.project.id != Some(entry.project) || !cfg.provenance.enabled)) {
            return Err("Provenance is permanently bound to this project root and UUID.".into());
        }
        let Some(project) = cfg.project.id else {
            if cfg.provenance.enabled { return Err("Provenance requires a project UUID.".into()); }
            return Ok(None);
        };
        if history.projects.contains_key(&project) {
            if !cfg.provenance.enabled { return Err("Provenance is permanently enabled for this project UUID.".into()); }
        } else if cfg.provenance.enabled {
            store.append(Event {
                id: Uuid::new_v4(), project, artifact: None, operation: None,
                utc: String::new(), actor: "config author".into(), tool: None, model: None,
                surface: "configuration".into(), action: "enable provenance".into(),
                paths: vec![PathBuf::from(&cfg.project.root)], hashes: vec![],
                status: "enabled".into(), authority: "project config".into(),
                change: Change::Genesis(Policy { exclusions: vec![], authority: "project config".into() }),
            })?;
        } else { return Ok(None); }
        Ok(Some(Self { project, store }))
    }

    pub fn sync(&self, replay: &Replay, slug: &str) -> Result<(), String> {
        if let Some(reason) = &replay.degraded { return Err(reason.clone()); }
        let mut existing = self.store.read()?.events;
        for event in &replay.events {
            let Some(status) = replay.operations.get(&event.id) else { continue; };
            if status.plan.project != slug { continue; }
            let serialized = serde_json::to_vec(event).map_err(|e| e.to_string())?;
            let bytes: [u8; 32] = Sha256::new().chain_update(self.project.as_bytes())
                .chain_update(&serialized).finalize().into();
            let id = Uuid::from_slice(&bytes[..16]).map_err(|e| e.to_string())?;
            if existing.contains_key(&id) { continue; }
            let plan = &status.plan;
            let mut paths = Vec::new();
            let mut hashes = Vec::new();
            let mut add = |target: &Target| {
                paths.push(target.path.clone());
                if let EntryState::File(identity) = &target.state {
                    hashes.push(identity.sha256.iter().map(|byte| format!("{byte:02x}")).collect());
                }
            };
            if let Some(source) = &plan.source { add(source); }
            add(&plan.destination);
            if let Step::Verified(target) = &event.step { add(target); }
            let stage = match &event.step {
                Step::Planned(_) => "planned", Step::Prepared { .. } => "prepared",
                Step::Failed(_) => "failed", Step::Uncertain(_) => "uncertain",
                Step::Committed { .. } => "committed", Step::Verified(_) => "verified",
                Step::Recorded => "recorded", Step::Retirement { .. } => continue,
            };
            let entry = Event {
                id, project: self.project, artifact: None, operation: Some(event.id),
                utc: String::new(), actor: plan.actor.id.clone().or_else(|| plan.actor.kind.clone())
                    .unwrap_or_else(|| "unknown".into()),
                tool: plan.actor.tool.clone(), model: plan.actor.model.clone(),
                surface: plan.actor.surface.clone().unwrap_or_else(|| "unknown".into()),
                action: format!("{:?}", plan.action), paths, hashes,
                status: stage.into(), authority: plan.authority.clone(), change: Change::Operation,
            };
            self.store.append(entry.clone())?;
            existing.insert(id, entry);
        }
        Ok(())
    }
}

#[derive(Serialize)]
pub(crate) struct Verification {
    enabled: bool,
    verified: bool,
    degraded: bool,
    message: String,
    pending_operations: usize,
    events: Vec<VerificationRow>,
}

#[derive(Serialize)]
struct VerificationRow {
    utc: String,
    actor: String,
    tool: Option<String>,
    model: Option<String>,
    surface: String,
    action: String,
    status: String,
    paths: Vec<String>,
    hashes: Vec<String>,
    operation: Option<Uuid>,
}

#[tauri::command]
pub(crate) fn verify_provenance(slug: String) -> Result<Verification, String> {
    let cfg = find_config(&slug)?;
    let (history, chain_warning) = Store::app_data().verified_prefix();
    let Some(project) = cfg.project.id else {
        let root = PathBuf::from(&cfg.project.root);
        let bound = read_anchor()?.is_some_and(|anchor| anchor.projects.values().any(|prior|
            prior == &root || same_file::is_same_file(prior, &root).unwrap_or(false)));
        return Ok(Verification { enabled: false, verified: !cfg.provenance.enabled && !bound,
            degraded: cfg.provenance.enabled || bound, pending_operations: 0, message: if cfg.provenance.enabled {
                "Enabled provenance needs a project UUID.".into()
            } else if bound { "This project root has a permanent provenance identity.".into()
            } else { "Provenance is not enabled for this project.".into() }, events: vec![] });
    };
    let active = history.projects.contains_key(&project);
    let root = PathBuf::from(&cfg.project.root);
    let identity_conflict = read_anchor()?.is_some_and(|anchor|
        anchor.projects.iter().any(|(id, prior)| {
            let same = prior == &root || same_file::is_same_file(prior, &root).unwrap_or(false);
            (*id == project && !same) || (same && *id != project)
        }));
    let degraded = active && !cfg.provenance.enabled || cfg.provenance.enabled && !active || identity_conflict || chain_warning.is_some();
    let recovery = crate::filesystem::journal::Journal::app_data().read();
    let pending_operations = recovery.ok().map(|replay| replay.events.iter().filter(|event| {
        let Some(status) = replay.operations.get(&event.id) else { return false; };
        if status.plan.project != slug { return false; }
        let serialized = match serde_json::to_vec(event) { Ok(bytes) => bytes, Err(_) => return true };
        let bytes: [u8; 32] = Sha256::new().chain_update(project.as_bytes()).chain_update(&serialized).finalize().into();
        Uuid::from_slice(&bytes[..16]).ok().is_some_and(|id| !history.events.contains_key(&id))
    }).count()).unwrap_or(usize::MAX);
    let mut events: Vec<_> = history.events.values().filter(|event| event.project == project)
        .map(|event| VerificationRow {
            utc: event.utc.clone(), actor: event.actor.clone(), tool: event.tool.clone(),
            model: event.model.clone(), surface: event.surface.clone(),
            action: event.action.clone(), status: event.status.clone(),
            paths: event.paths.iter().map(|path| path.display().to_string()).collect(),
            hashes: event.hashes.clone(), operation: event.operation,
        }).collect();
    events.sort_by(|a, b| b.utc.cmp(&a.utc));
    Ok(Verification {
        enabled: active, verified: active && !degraded && pending_operations == 0,
        degraded: degraded || pending_operations > 0,
        pending_operations,
        message: if let Some(warning) = chain_warning { format!("Verified prefix only. {warning}") }
            else if degraded { "Provenance setting conflicts with the permanent record.".into() }
            else if pending_operations > 0 { format!("Chain valid; {pending_operations} operation events are not yet covered.") }
            else if active { "Provenance chain and operation coverage verified.".into() }
            else { "Provenance is not enabled for this project.".into() },
        events,
    })
}

#[cfg(test)]
mod routing_tests {
    use super::*;

    #[test]
    fn genesis_cannot_be_repeated_or_downgraded() {
        let project = Uuid::new_v4();
        let base = Event {
            id: Uuid::new_v4(), project, artifact: None, operation: None,
            utc: "2027-01-02T00:00:00Z".into(), actor: "user".into(),
            tool: None, model: None, surface: "configuration".into(), action: "enable".into(),
            paths: vec![PathBuf::from("project")], hashes: vec![], status: "enabled".into(),
            authority: "config".into(),
            change: Change::Genesis(Policy { exclusions: vec![], authority: "config".into() }),
        };
        let mut history = History::default();
        history.apply(base.clone()).unwrap();
        assert!(history.apply(Event { id: Uuid::new_v4(), ..base }).is_err());
        assert!(history.projects.contains_key(&project));
    }
}
