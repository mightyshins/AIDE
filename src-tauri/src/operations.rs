//! M15c slice 1. Descriptions and replay only. No operation here executes a plan.
use crate::{config::Config, filesystem};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs::File, io::Read, path::{Path, PathBuf}};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use uuid::Uuid;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(crate) struct Identity {
    pub bytes: u64,
    pub sha256: [u8; 32],
}

impl Identity {
    pub fn capture(cfg: &Config, path: &Path) -> Result<Self, String> {
        Self::capture_with(path, || filesystem::ensure_inside(cfg, path))
    }

    pub fn checked(target: &filesystem::CheckedTarget) -> Result<Self, String> {
        Self::capture_with(&target.path, || {
            let now = filesystem::checked_target(target.class, &target.root, &target.path, target.link_policy)?;
            if now.path != target.path || now.leaf != filesystem::LeafState::File {
                return Err("File changed during identity capture.".into());
            }
            Ok(())
        })
    }

    fn capture_with(path: &Path, check: impl Fn() -> Result<(), String>) -> Result<Self, String> {
        check()?;
        let mut file = File::open(path).map_err(|e| e.to_string())?;
        let before = file.metadata().map_err(|e| e.to_string())?;
        if !before.is_file() { return Err("Expected a regular file.".into()); }
        let mut hash = Sha256::new();
        let mut bytes = 0u64;
        let mut buf = [0u8; 32768];
        loop {
            let n = file.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 { break; }
            hash.update(&buf[..n]);
            bytes += n as u64;
        }
        check()?;
        let after = file.metadata().map_err(|e| e.to_string())?;
        if bytes != before.len() || bytes != after.len()
            || before.modified().map_err(|e| e.to_string())? != after.modified().map_err(|e| e.to_string())?
            || same_file::Handle::from_file(file).map_err(|e| e.to_string())?
                != same_file::Handle::from_path(path).map_err(|e| e.to_string())? {
            return Err("File changed during identity capture.".into());
        }
        Ok(Self { bytes, sha256: hash.finalize().into() })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum EntryState { Missing, Directory, File(Identity) }

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Target {
    pub path: PathBuf,
    pub state: EntryState,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) enum Action {
    Create, Edit, Move, Rename, Archive, Trash, Restore, Deploy, Housekeeping, Provision, Undo, Cleanup,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(crate) struct Actor {
    pub id: Option<String>,
    pub kind: Option<String>,
    #[serde(default)] pub tool: Option<String>,
    #[serde(default)] pub model: Option<String>,
    #[serde(default)] pub surface: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Plan {
    pub project: String,
    pub artifact: Option<String>,
    pub revision: Option<String>,
    pub action: Action,
    pub source: Option<Target>,
    pub destination: Target,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected: Option<EntryState>,
    pub actor: Actor,
    pub authority: String,
    pub reason: String,
    pub classification: String,
    pub reverses: Option<Uuid>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct UndoReceipt {
    pub original: Uuid,
    pub restore_from: Target,
    pub restore_to: Target,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) enum Step {
    Planned(Plan),
    Prepared { undo: Option<UndoReceipt> },
    Failed(String),
    Uncertain(String),
    Committed { path: PathBuf, undo: Option<UndoReceipt> },
    Verified(Target),
    Recorded,
    Retirement { total: u64, prior_digest: [u8; 32] },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Event {
    pub id: Uuid,
    pub utc: String,
    pub step: Step,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub(crate) enum Phase { Planned, Prepared, Failed, Uncertain, Committed, Verified, Recorded }

#[derive(Debug)]
pub(crate) struct Status {
    pub plan: Plan,
    pub phase: Phase,
    pub undo: Option<UndoReceipt>,
    pub verified: Option<Target>,
    pub updated: OffsetDateTime,
}

impl Status {
    // Eligibility alone never authorizes removal. Permanent provenance is separate.
    pub fn eligible_for_review(&self, now: OffsetDateTime) -> bool {
        self.phase == Phase::Recorded && now - self.updated >= time::Duration::days(30)
    }
}

#[derive(Default, Debug)]
pub(crate) struct Replay {
    pub operations: BTreeMap<Uuid, Status>,
    pub events: Vec<Event>,
    pub degraded: Option<String>,
}

impl Replay {
    pub fn committed_unrecorded(&self) -> impl Iterator<Item = (&Uuid, &Status)> {
        self.operations.iter().filter(|(_, s)| matches!(s.phase, Phase::Committed | Phase::Verified))
    }

    pub fn apply(&mut self, event: Event) -> Result<(), String> {
        if self.degraded.is_some() { return Err("Journal requires reconciliation.".into()); }
        let at = OffsetDateTime::parse(&event.utc, &Rfc3339).map_err(|e| e.to_string())?;
        if !event.utc.ends_with('Z') || event.id.is_nil() {
            return Err("Invalid operation ID or UTC timestamp.".into());
        }
        if let Step::Retirement { total, .. } = &event.step {
            if *total == 0 || !self.events.is_empty() {
                return Err("Invalid retirement checkpoint.".into());
            }
            self.events.push(event);
            return Ok(());
        }
        if let Step::Planned(plan) = &event.step {
            if self.operations.contains_key(&event.id) || plan.project.trim().is_empty()
                || plan.destination.path.as_os_str().is_empty()
                || matches!(plan.action, Action::Undo) != plan.reverses.is_some() {
                return Err("Duplicate or incomplete operation plan.".into());
            }
            // Reserve each receipt under the journal append lock, including across app instances.
            let cleanup = if matches!(plan.action, Action::Cleanup) && plan.reason == "remove recovery file" {
                let original = plan.artifact.as_deref().ok_or("Missing cleanup receipt.")?
                    .parse::<Uuid>().map_err(|e| e.to_string())?;
                let prior = self.operations.get(&original).ok_or("Missing original operation.")?;
                let receipt = prior.undo.as_ref().ok_or("Missing recovery file.")?;
                if !prior.eligible_for_review(at) || prior.plan.project != plan.project
                    || plan.source.as_ref() != Some(&receipt.restore_from)
                    || plan.destination != receipt.restore_from || plan.expected != Some(EntryState::Missing) {
                    return Err("Cleanup does not match an eligible recovery receipt.".into());
                }
                Some(original)
            } else { None };
            if let Some(original) = cleanup.or(plan.reverses) {
                let key = original.to_string();
                if self.operations.values().any(|s| s.phase != Phase::Failed &&
                    ((matches!(s.plan.action, Action::Cleanup) && s.plan.artifact.as_ref() == Some(&key))
                    || (cleanup.is_some() && s.plan.reverses == Some(original)
                        && !matches!(s.phase, Phase::Recorded | Phase::Failed)))) {
                    return Err("Recovery receipt already in use.".into());
                }
            }
            if let Some(original) = plan.reverses {
                if self.operations.values().any(|s| s.plan.reverses == Some(original) && s.phase != Phase::Failed) {
                    return Err("Undo already attempted. Check operation history.".into());
                }
                let prior = self.operations.get(&original).ok_or("Unknown original operation.")?;
                let receipt = prior.undo.as_ref().ok_or("Original has no undo receipt.")?;
                if prior.phase != Phase::Recorded || plan.project != prior.plan.project
                    || plan.source.as_ref() != Some(&receipt.restore_from)
                    || plan.destination != receipt.restore_to {
                    return Err("Undo does not match the recorded receipt.".into());
                }
            }
            self.operations.insert(event.id, Status {
                plan: plan.clone(), phase: Phase::Planned, undo: None, verified: None, updated: at,
            });
        } else {
            let current = self.operations.get_mut(&event.id).ok_or("Operation has no plan.")?;
            match (&event.step, current.phase) {
                (Step::Prepared { undo }, Phase::Planned)
                    if undo.as_ref().is_none_or(|u| u.original == event.id) => {
                    current.undo = undo.clone();
                    current.phase = Phase::Prepared;
                }
                (Step::Failed(_), Phase::Planned | Phase::Prepared | Phase::Uncertain) => current.phase = Phase::Failed,
                (Step::Uncertain(_), Phase::Planned | Phase::Prepared) => current.phase = Phase::Uncertain,
                (Step::Committed { path, undo }, Phase::Planned | Phase::Prepared | Phase::Uncertain)
                    if path == &current.plan.destination.path
                        && undo.as_ref().is_none_or(|u| u.original == event.id)
                        && (current.phase == Phase::Planned || current.undo == *undo) => {
                    current.undo = undo.clone();
                    current.phase = Phase::Committed;
                }
                (Step::Verified(result), Phase::Committed)
                    if result.path == current.plan.destination.path
                        && current.plan.expected.as_ref().is_none_or(|state| state == &result.state) => {
                    current.verified = Some(result.clone());
                    current.phase = Phase::Verified;
                }
                (Step::Recorded, Phase::Verified) => current.phase = Phase::Recorded,
                _ => return Err("Invalid operation transition, destination or receipt.".into()),
            }
            current.updated = at;
        }
        self.events.push(event);
        Ok(())
    }
}
