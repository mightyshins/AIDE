use super::*;
pub(crate) mod routed;

fn managed(cfg: &Config, path: &Path) -> Result<CheckedTarget, String> {
    allowed(cfg, path)
}

pub(super) fn require(target: &CheckedTarget, state: LeafState) -> Result<(), String> {
    if target.class == RootClass::ExternalReadOnly || target.relative.as_os_str().is_empty() {
        return Err("Invalid mutation target.".into());
    }
    let now = checked_target(target.class, &target.root, &target.path, target.link_policy)?;
    if now.leaf != state || now.path != target.path {
        return Err(format!("{} changed or already exists. Operation stopped.", target.path.display()));
    }
    Ok(())
}

fn publish(target: CheckedTarget, text: &str, expected: LeafState) -> Result<WriteReceipt, String> {
    publish_checked(target, text, expected, None)
}

fn publish_checked(target: CheckedTarget, text: &str, expected: LeafState,
                   identity: Option<&crate::operations::Identity>) -> Result<WriteReceipt, String> {
    if target.leaf != expected {
        return Err(format!("Unexpected file state at {}. Refresh and retry.", target.path.display()));
    }
    require(&target, expected)?;
    let receipt = write_receipt(&target.path, text, Some(&target), identity)?;
    let verify = || -> Result<(), String> {
        require(&target, LeafState::File)?;
        if std::fs::metadata(&receipt.destination).map_err(|e| e.to_string())?.len() != receipt.bytes {
            return Err("Unexpected file size.".into());
        }
        Ok(())
    };
    verify().map_err(|e| {
        let backup = receipt.backup.as_ref().map(|p| format!(" Backup: {}", p.display())).unwrap_or_default();
        format!("Saved {} but verification failed: {e}.{backup}", receipt.destination.display())
    })?;
    Ok(receipt)
}

fn transfer(src: &CheckedTarget, dst: &CheckedTarget) -> Result<MoveReceipt, String> {
    require(src, LeafState::File)?;
    require(dst, LeafState::Missing)?;
    movement::transfer_file(&src.path, &dst.path)
}

fn bucket_target(cfg: &Config, bucket: &str, name: &str) -> Result<CheckedTarget, String> {
    plain_filename(name)?;
    let dir = bucket_dir(&cfg.project.slug, bucket)?;
    checked_target(RootClass::AideData, &dir, &dir.join(name), LinkPolicy::RejectLinks)
}

fn prepare_store(cfg: &Config, src: &Path, bucket: &str, name: &str) -> Result<CheckedTarget, String> {
    plain_filename(name)?;
    plain_filename(&cfg.project.slug)?;
    if !matches!(bucket, "archive" | "trash") {
        return Err("Unknown storage bucket.".into());
    }
    let source = managed(cfg, src)?;
    require(&source, LeafState::File)?;
    let root = data_dir();
    for dir in [root.clone(), root.join(bucket), root.join(bucket).join(&cfg.project.slug)] {
        reject_link_components(&dir)?;
        match std::fs::create_dir(&dir) {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(format!("Cannot create {}: {e}", dir.display())),
        }
        reject_link_components(&dir)?;
        if !dir.is_dir() {
            return Err(format!("Expected a folder: {}", dir.display()));
        }
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?.as_millis();
    for n in 1..=10000 {
        let stored = if n == 1 { format!("{stamp}-{name}") } else { format!("{stamp}-{n}-{name}") };
        let target = bucket_target(cfg, bucket, &stored)?;
        if target.leaf == LeafState::Missing {
            return Ok(target);
        }
    }
    Err("No available storage name.".into())
}

pub(crate) fn new_folder(cfg: &Config, path: &Path) -> Result<CheckedTarget, String> {
    let target = managed(cfg, path)?;
    require(&target, LeafState::Missing)?;
    std::fs::create_dir(&target.path).map_err(|e| format!("Cannot create folder: {e}"))?;
    require(&target, LeafState::Directory)
        .map_err(|e| format!("Folder created but verification failed: {e}"))?;
    Ok(target)
}

pub(crate) fn undo_empty_folder(target: &CheckedTarget) -> Result<(), String> {
    require(target, LeafState::Directory)?;
    std::fs::remove_dir(&target.path).map_err(|e| e.to_string())
}

// Only for a reviewed workspace root or the application-selected config directory.
pub(super) fn prepare_directory(path: &Path, exclusive: bool) -> Result<PathBuf, String> {
    reject_link_components(path)?;
    let mut missing = Vec::new();
    for part in path.ancestors() {
        if part.as_os_str().is_empty() { break; }
        match part.symlink_metadata() {
            Ok(meta) if meta.is_dir() => {
                if exclusive && part == path { return Err("Folder already exists.".into()); }
                break;
            }
            Ok(_) => return Err(format!("Expected a folder at {}", part.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => missing.push(part),
            Err(e) => return Err(e.to_string()),
        }
    }
    for dir in missing.into_iter().rev() {
        reject_link_components(dir)?;
        std::fs::create_dir(dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
    }
    reject_link_components(path)?;
    path.canonicalize().map_err(|e| e.to_string())
}

pub(crate) fn config_root() -> Result<PathBuf, String> {
    let dir = crate::storage::config_dir();
    reject_link_components(&dir)?;
    dir.canonicalize().map_err(|e| e.to_string())
}

pub(crate) fn seed_config(dir: &Path) -> Result<(), String> {
    if crate::storage::appdata_config_dir().as_deref() != Some(dir) {
        return Err("Unexpected first-run configuration folder.".into());
    }
    let root = prepare_directory(dir, false)?;
    let path = root.join("example.toml");
    let target = checked_target(RootClass::AideData, &root, &path, LinkPolicy::RejectLinks)?;
    if target.leaf == LeafState::Missing {
        publish(target, crate::storage::EXAMPLE_CONFIG, LeafState::Missing)?;
    }
    Ok(())
}

// A short-lived capability bound to one reviewed path. Never added to whitelist_roots.
pub(crate) struct Provisioning {
    selected: PathBuf,
    root: PathBuf,
}

impl Provisioning {
    pub(crate) fn register(self, files: &routed::Files<'_>, slug: &str, raw: &str) -> Result<(), String> {
        self.check()?;
        let cfg: Config = toml::from_str(raw).map_err(|e| e.to_string())?;
        if cfg.project.slug != slug || Path::new(&cfg.project.root) != self.selected.as_path() {
            return Err("Registration does not match the reviewed workspace.".into());
        }
        plain_filename(slug)?;
        let root = files.app_directory(&crate::storage::config_dir())?;
        let path = root.join(format!("project-{slug}.toml"));
        let target = checked_target(RootClass::AideData, &root, &path, LinkPolicy::RejectLinks)?;
        files.create_target(target, raw, "register workspace").map(|_| ())
    }

    fn begin(selected: &Path) -> Result<Self, String> {
        if !selected.is_absolute() || selected.parent().is_none()
            || selected.components().any(|c| c == std::path::Component::ParentDir) {
            return Err("Invalid workspace root.".into());
        }
        if !selected.is_dir() { return Err("Workspace disappeared.".into()); }
        reject_link_components(selected)?;
        let root = selected.canonicalize().map_err(|e| e.to_string())?;
        Ok(Self { selected: selected.into(), root })
    }

    pub(crate) fn check(&self) -> Result<(), String> {
        reject_link_components(&self.selected)?;
        if self.selected.canonicalize().map_err(|e| e.to_string())? != self.root || !self.root.is_dir() {
            return Err("Workspace root changed.".into());
        }
        Ok(())
    }

    fn target(&self, path: &Path) -> Result<CheckedTarget, String> {
        self.check()?;
        checked_target(RootClass::Provisioning, &self.selected, path, LinkPolicy::RejectLinks)
    }

    pub(crate) fn rename(&self, from: &Path, to: &Path) -> Result<(), String> {
        let src = self.target(from)?;
        let dst = self.target(to)?;
        if src.path.parent() != dst.path.parent() || src.leaf == LeafState::Missing {
            return Err("Layout changed. Review it again.".into());
        }
        require(&src, src.leaf)?;
        require(&dst, LeafState::Missing)?;
        move_no_replace(&src.path, &dst.path)
            .map_err(|e| format!("Cannot rename {} to {}: {e}", from.display(), to.display()))
    }

}

// The caller resolves a live picker/drop token. Never expose this as a command.
pub(crate) fn picked_input(path: &Path) -> Result<File, String> {
    let parent = path.parent().ok_or("Invalid attachment path.")?;
    let source = checked_target(RootClass::ExternalReadOnly, parent, path, LinkPolicy::ExistingReadOnlyFile)?;
    if source.leaf != LeafState::File {
        return Err("Choose regular files only.".into());
    }
    File::open(source.path).map_err(|e| e.to_string())
}

pub(crate) struct CopyStamp {
    pub(crate) path: PathBuf,
    bytes: u64,
    modified: std::time::SystemTime,
}

impl CopyStamp {
    pub(crate) fn inspect(cfg: &Config, path: &Path) -> Result<Self, String> {
        let target = managed(cfg, path)?;
        require(&target, LeafState::File)?;
        let meta = target.path.symlink_metadata().map_err(|e| e.to_string())?;
        Ok(Self {
            path: path.to_owned(),
            bytes: meta.len(),
            modified: meta.modified().map_err(|e| e.to_string())?,
        })
    }

    pub(crate) fn verify(&self, cfg: &Config) -> Result<(), String> {
        let now = Self::inspect(cfg, &self.path)?;
        if self.bytes != now.bytes || self.modified != now.modified {
            return Err(format!("{} changed. Recovery stopped.", self.path.display()));
        }
        Ok(())
    }

}

// Publish only a complete, synced file. Incomplete staging files never become outputs.
pub(crate) fn copy_new(
    cfg: &Config, path: &Path, mut input: impl std::io::Read, identity: &crate::operations::Identity,
) -> Result<CopyStamp, String> {
    let expected = identity.bytes;
    let dst = managed(cfg, path)?;
    require(&dst, LeafState::Missing)?;
    let parent = dst.path.parent().ok_or("Missing destination folder.")?;
    let (tmp, mut out) = create_unique_temp(parent, "aide-copy")?;
    let staged = (|| -> Result<(), String> {
        let count = std::io::copy(&mut input, &mut out).map_err(|e| e.to_string())?;
        if count != expected { return Err("Source length changed while copying.".into()); }
        out.sync_all().map_err(|e| e.to_string())?;
        drop(out);
        let temp = checked_target(dst.class, &dst.root, &tmp, LinkPolicy::RejectLinks)?;
        require(&temp, LeafState::File)?;
        if &crate::operations::Identity::checked(&temp)? != identity {
            return Err("Staged copy identity mismatch.".into());
        }
        require(&dst, LeafState::Missing)?;
        move_no_replace(&tmp, &dst.path).map_err(|e| e.to_string())
    })();
    if let Err(error) = staged {
        let cleanup = reject_link_components(&tmp)
            .and_then(|_| std::fs::remove_file(&tmp).map_err(|e| e.to_string()));
        return Err(match cleanup {
            Ok(()) => error,
            Err(e) => format!("{error}. Check staging file {}: {e}", tmp.display()),
        });
    }
    let stamp = CopyStamp::inspect(cfg, path)
        .map_err(|e| format!("Published {} but verification failed: {e}", path.display()))?;
    if stamp.bytes != expected {
        return Err(format!("Published {} changed size. Inspect it before retrying.", path.display()));
    }
    Ok(stamp)
}
