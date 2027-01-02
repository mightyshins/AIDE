use crate::config::{Config, Deploy};
use crate::filesystem::managed::CopyStamp;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

type Key = (String, String);

#[derive(PartialEq)]
pub(super) struct Binding(PathBuf, String, Option<String>, Vec<String>);

impl Binding {
    pub fn new(source: &Path, d: &Deploy) -> Result<Self, String> {
        if !(d.newer_only && d.confirm && d.dry_run_first) {
            return Err("Deploy requires newer-only, confirmation and dry-run.".into());
        }
        let root = source.canonicalize().map_err(|e| e.to_string())?;
        Ok(Self(root, d.target.clone(), d.ssh_key.clone(), d.exclude.clone()))
    }
}

pub(super) struct Entry {
    pub rel: String,
    pub path: PathBuf,
    digest: [u8; 32],
}

fn hash(cfg: &Config, path: &Path) -> Result<[u8; 32], String> {
    let stamp = CopyStamp::inspect(cfg, path)?;
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut digest = Sha256::new();
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(&mut file, &mut bytes).map_err(|e| e.to_string())?;
    digest.update(bytes);
    stamp.verify(cfg)?;
    Ok(digest.finalize().into())
}

impl Entry {
    pub fn capture(cfg: &Config, rel: String, path: PathBuf) -> Result<Self, String> {
        let digest = hash(cfg, &path)?;
        Ok(Self { rel, path, digest })
    }

    pub fn verify(&self, cfg: &Config) -> Result<(), String> {
        if hash(cfg, &self.path)? != self.digest {
            return Err(format!("{} changed since Dry-run. Run Dry-run again.", self.rel));
        }
        Ok(())
    }
}

// Replacing a slot invalidates even a dry-run still listing remote files.
#[derive(Default)]
pub(super) struct Slot(Mutex<Option<(Binding, Vec<Entry>)>>);

fn plans() -> &'static Mutex<HashMap<Key, Arc<Slot>>> {
    static PLANS: OnceLock<Mutex<HashMap<Key, Arc<Slot>>>> = OnceLock::new();
    PLANS.get_or_init(Default::default)
}

pub(super) fn begin(key: Key) -> Result<Arc<Slot>, String> {
    let slot = Arc::new(Slot::default());
    plans().lock().map_err(|_| "Deploy plans unavailable")?.insert(key, slot.clone());
    Ok(slot)
}

impl Slot {
    pub fn publish(&self, binding: Binding, entries: Vec<Entry>) -> Result<(), String> {
        *self.0.lock().map_err(|_| "Deploy plan unavailable")? = Some((binding, entries));
        Ok(())
    }
}

pub(super) fn take(key: &Key, current: Binding) -> Result<Vec<Entry>, String> {
    let mut cache = plans().lock().map_err(|_| "Deploy plans unavailable")?;
    let (binding, entries) = cache.get(key)
        .and_then(|slot| slot.0.lock().ok()?.take())
        .ok_or("No dry-run plan — run Dry-run first, then Deploy.")?;
    cache.remove(key);
    if binding != current {
        return Err("Deploy settings changed. Run Dry-run again.".into());
    }
    Ok(entries)
}
