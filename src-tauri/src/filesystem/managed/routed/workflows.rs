//! Additional operation routes. Targets are resolved by the owning capability,
// never from journal paths supplied by a command caller.
use super::*;
use std::io::{Read, Seek};

pub(super) fn content(bytes: &[u8]) -> EntryState {
    EntryState::File(Identity { bytes: bytes.len() as u64, sha256: Sha256::digest(bytes).into() })
}

pub(crate) struct Output {
    pub stamp: CopyStamp,
    id: Uuid,
}

fn directory(target: &CheckedTarget) -> Result<Target, String> {
    require(target, LeafState::Directory)?;
    Ok(Target { path: target.path.clone(), state: EntryState::Directory })
}

impl Files<'_> {
    pub fn save_config(&self, path: &Path, original: &str, text: &str) -> Result<(), String> {
        let root = config_root()?;
        if path.parent() != Some(root.as_path()) || path.extension().and_then(|s| s.to_str()) != Some("toml") {
            return Err("Invalid project configuration path.".into());
        }
        let file = checked_target(RootClass::AideData, &root, path, LinkPolicy::RejectLinks)?;
        self.edit_target(file, Some(original), text, None, "project configuration").map(|_| ())
    }

    pub fn create(&self, path: &Path, text: &str, reason: &str) -> Result<Uuid, String> {
        self.create_target(managed(self.cfg, path)?, text, reason)
    }

    pub(in crate::filesystem::managed) fn create_target(&self, file: CheckedTarget, text: &str, reason: &str) -> Result<Uuid, String> {
        let expected = content(text.as_bytes());
        let id = self.plan_item(Action::Create, None, missing(&file)?, expected.clone(), None, reason)?;
        let trash = self.journal.copy_trash(&self.cfg.project.slug, id, &file.path)?;
        let receipt = UndoReceipt {
            original: id,
            restore_from: Target { path: file.path.clone(), state: expected },
            restore_to: Target { path: trash, state: EntryState::Missing },
        };
        self.prepare(id, Some(receipt.clone()))?;
        publish(file.clone(), text, LeafState::Missing).map_err(|e| self.failed(id, e))?;
        self.finish(&file.path, receipt, || snapshot(&file))?;
        Ok(id)
    }

    fn mkdir(&self, dir: &CheckedTarget) -> Result<Uuid, String> {
        let before = missing(dir)?;
        let id = self.plan_item(Action::Provision, None, before.clone(), EntryState::Directory, None, "create folder")?;
        let receipt = UndoReceipt {
            original: id, restore_from: Target { path: dir.path.clone(), state: EntryState::Directory },
            restore_to: before,
        };
        self.prepare(id, Some(receipt.clone()))?;
        require(dir, LeafState::Missing).and_then(|_| {
            std::fs::create_dir(&dir.path).map_err(|e| format!("Cannot create {}: {e}", dir.path.display()))
        }).map_err(|e| self.failed(id, e))?;
        self.finish(&dir.path, receipt, || directory(dir))?;
        Ok(id)
    }

    pub fn new_folder(&self, path: &Path) -> Result<(CheckedTarget, Uuid), String> {
        let dir = managed(self.cfg, path)?;
        let id = self.mkdir(&dir)?;
        Ok((dir, id))
    }

    pub fn rollback_folder(&self, (dir, original): (CheckedTarget, Uuid)) -> Result<(), String> {
        let target = Target { path: dir.path.clone(), state: EntryState::Missing };
        let id = self.plan(Action::Undo, directory(&dir)?, target, EntryState::Missing, Some(original), "folder rollback")?;
        self.prepare(id, None)?;
        undo_empty_folder(&dir).map_err(|e| self.failed(id, e))?;
        self.complete(id, &dir.path, None, || missing(&dir))
    }

    pub fn ensure_directory(&self, path: &Path) -> Result<(), String> {
        let target = managed(self.cfg, path)?;
        let mut current = target.root.clone();
        for component in target.relative.components() {
            let part = component.as_os_str().to_str().ok_or("Invalid folder name.")?;
            plain_filename(part)?;
            current.push(part);
            let dir = checked_target(target.class, &target.root, &current, LinkPolicy::RejectLinks)?;
            if dir.leaf == LeafState::Missing { self.mkdir(&dir)?; }
            directory(&dir)?;
        }
        Ok(())
    }

    pub fn folder(&self, base: &Path, relative: &str) -> Result<PathBuf, String> {
        let path = checked_folder(self.cfg, base, relative)?;
        self.ensure_directory(&path)?;
        Ok(path)
    }

    // Only the application configuration directory and receipt-bound Trash parent.
    pub(in crate::filesystem::managed) fn app_directory(&self, path: &Path) -> Result<PathBuf, String> {
        reject_link_components(path)?;
        let (base, suffix) = nearest_existing_parent(path)?;
        let mut current = base.clone();
        for part in suffix.components() {
            current.push(part);
            let dir = checked_target(RootClass::AideData, &base, &current, LinkPolicy::RejectLinks)?;
            self.mkdir(&dir)?;
        }
        reject_link_components(path)?;
        path.canonicalize().map_err(|e| e.to_string())
    }

    pub fn workspace(&self, selected: &Path, create: bool) -> Result<Provisioning, String> {
        if !selected.is_absolute() || selected.parent().is_none()
            || selected.components().any(|p| p == std::path::Component::ParentDir)
            || Path::new(&self.cfg.project.root) != selected {
            return Err("Invalid reviewed workspace root.".into());
        }
        if create {
            reject_link_components(selected)?;
            let (base, suffix) = nearest_existing_parent(selected)?;
            if suffix.as_os_str().is_empty() { return Err("Folder already exists.".into()); }
            let mut path = base.clone();
            for part in suffix.components() {
                path.push(part);
                let dir = checked_target(RootClass::Provisioning, &base, &path, LinkPolicy::RejectLinks)?;
                self.mkdir(&dir)?;
            }
        }
        Provisioning::begin(selected)
    }

    pub fn layout_folder(&self, scope: &Provisioning, relative: &str) -> Result<(), String> {
        let mut path = scope.selected.clone();
        for part in relative.split('/') {
            plain_filename(part)?;
            path.push(part);
            let dir = scope.target(&path)?;
            if dir.leaf == LeafState::Missing { self.mkdir(&dir)?; }
            directory(&dir)?;
        }
        Ok(())
    }

    pub fn starter(&self, scope: &Provisioning, path: &Path, body: &str) -> Result<(), String> {
        self.create_target(scope.target(path)?, body, "workspace starter").map(|_| ())
    }

    pub fn intro(&self, scope: &Provisioning, original: &str, body: &str) -> Result<(), String> {
        let target = scope.target(&scope.selected.join("PROJECT.md"))?;
        self.edit_target(target, Some(original), body, None, "workspace introduction").map(|_| ())
    }

    pub fn layout_rename(&self, scope: &Provisioning, from: &Path, to: &Path, undo: Option<Uuid>) -> Result<Uuid, String> {
        let src = scope.target(from)?;
        let dst = scope.target(to)?;
        let inspect = |t: &CheckedTarget| if src.leaf == LeafState::Directory { directory(t) } else { snapshot(t) };
        let before = inspect(&src)?;
        let reason = if undo.is_some() { "workspace rollback" } else { "workspace rename" };
        let id = self.plan(Action::Rename, before.clone(), missing(&dst)?, before.state.clone(), undo, reason)?;
        let receipt = UndoReceipt {
            original: id, restore_from: Target { path: dst.path.clone(), state: before.state.clone() },
            restore_to: Target { path: src.path.clone(), state: EntryState::Missing },
        };
        self.prepare(id, Some(receipt.clone()))?;
        (|| {
            if inspect(&src)? != before { return Err("Workspace source changed.".into()); }
            scope.rename(from, to)
        })().map_err(|e| self.failed(id, e))?;
        self.finish(&dst.path, receipt, || {
            scope.check()?;
            missing(&src)?;
            inspect(&dst)
        })?;
        Ok(id)
    }

    pub fn copy_bytes(&self, path: &Path, bytes: &[u8]) -> Result<Output, String> {
        let EntryState::File(identity) = content(bytes) else { unreachable!() };
        self.copy_stream(path, bytes, identity, None)
    }

    pub fn copy_file(&self, path: &Path, source: &Path, mut file: File) -> Result<Output, String> {
        // Hash and copy the same open picker/tab handle. Verify staged bytes before publication.
        let mut hash = Sha256::new();
        let mut buf = [0u8; 32768];
        let mut bytes = 0;
        loop {
            let n = file.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 { break; }
            hash.update(&buf[..n]);
            bytes += n as u64;
        }
        file.rewind().map_err(|e| e.to_string())?;
        let identity = Identity { bytes, sha256: hash.finalize().into() };
        let input = Target { path: source.to_owned(), state: EntryState::File(identity.clone()) };
        self.copy_stream(path, file, identity, Some(input))
    }

    fn copy_stream(&self, path: &Path, input: impl Read, identity: Identity, source: Option<Target>) -> Result<Output, String> {
        plain_filename(&self.cfg.project.slug)?;
        let file = managed(self.cfg, path)?;
        let expected = EntryState::File(identity.clone());
        let id = self.plan_item(Action::Create, source, missing(&file)?, expected.clone(), None, "handoff or tab copy")?;
        let trash = self.journal.copy_trash(&self.cfg.project.slug, id, path).map_err(|e| self.failed(id, e))?;
        let receipt = UndoReceipt {
            original: id, restore_from: Target { path: file.path.clone(), state: expected },
            restore_to: Target { path: trash, state: EntryState::Missing },
        };
        self.prepare(id, Some(receipt.clone()))?;
        let stamp = copy_new(self.cfg, path, input, &identity).map_err(|e| self.failed(id, e))?;
        self.finish(&file.path, receipt, || snapshot(&file))?;
        Ok(Output { stamp, id })
    }

    pub fn trash_copy(&self, output: &Output, rollback: bool) -> Result<MoveReceipt, String> {
        output.stamp.verify(self.cfg)?;
        let src = managed(self.cfg, &output.stamp.path)?;
        let path = self.journal.copy_trash(&self.cfg.project.slug, output.id, &output.stamp.path)?;
        let parent = path.parent().ok_or("Missing trash folder.")?;
        let root = self.app_directory(parent)?;
        let dst = checked_target(RootClass::AideData, &root, &path, LinkPolicy::RejectLinks)?;
        let reason = if rollback { "handoff rollback" } else { "tab copy undo" };
        self.relocate(&src, &dst, Action::Undo, Some(output.id), reason).map(|(r, _)| r)
    }
}
