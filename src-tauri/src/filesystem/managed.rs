use super::*;

fn managed(cfg: &Config, path: &Path) -> Result<CheckedTarget, String> {
    ensure_inside(cfg, path)?;
    let root = whitelist_roots(cfg).into_iter()
        .filter(|root| path_is_within(path, root))
        .max_by_key(|root| root.components().count())
        .ok_or("Missing allowed root.")?;
    let class = if cfg.shared.as_ref().is_some_and(|s| path_is_within(path, Path::new(&s.root))) {
        RootClass::Shared
    } else {
        RootClass::Project
    };
    checked_target(class, &root, path, LinkPolicy::RejectLinks)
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

pub(crate) fn save(cfg: &Config, path: &Path, text: &str) -> Result<WriteReceipt, String> {
    let target = managed(cfg, path)?;
    require(&target, LeafState::File)?;
    let receipt = write_receipt(&target.path, text, Some(&target))?;
    let verify = || -> Result<(), String> {
        require(&target, LeafState::File)?;
        if std::fs::metadata(&receipt.destination).map_err(|e| e.to_string())?.len() != receipt.bytes {
            return Err("Unexpected file size.".into());
        }
        Ok(())
    };
    verify().map_err(|e| format!("Saved but verification failed: {e}. Backup: {}",
        receipt.backup.as_deref().unwrap_or(path).display()))?;
    Ok(receipt)
}

fn transfer(src: &CheckedTarget, dst: &CheckedTarget) -> Result<MoveReceipt, String> {
    require(src, LeafState::File)?;
    require(dst, LeafState::Missing)?;
    move_path_receipt(&src.path, &dst.path)
}

pub(crate) fn move_file(cfg: &Config, src: &Path, dst: &Path) -> Result<MoveReceipt, String> {
    transfer(&managed(cfg, src)?, &managed(cfg, dst)?)
}

pub(crate) fn move_batch(cfg: &Config, moves: &[(PathBuf, PathBuf)]) -> Result<(), String> {
    let mut plan = Vec::new();
    for (from, to) in moves {
        let src = managed(cfg, from)?;
        let dst = managed(cfg, to)?;
        require(&src, LeafState::File)?;
        require(&dst, LeafState::Missing)?;
        plan.push((src, dst));
    }
    let mut completed: Vec<MoveReceipt> = Vec::new();
    for (src, dst) in &plan {
        match transfer(src, dst) {
            Ok(receipt) => completed.push(receipt),
            Err(error) => {
                let mut message = format!("Move failed for {} to {}: {error}", src.path.display(), dst.path.display());
                for ((old, new), receipt) in plan.iter().zip(&completed).rev() {
                    let rollback = require(new, LeafState::File).and_then(|_| {
                        let size = std::fs::metadata(&receipt.destination).map_err(|e| e.to_string())?.len();
                        if size != receipt.bytes {
                            return Err("File size changed.".into());
                        }
                        transfer(new, old)
                    });
                    let status = match rollback {
                        Ok(_) => "restored".to_owned(),
                        Err(e) => format!("rollback failed, check both locations: {e}"),
                    };
                    message.push_str(&format!("\nMoved {} to {} — {status}.",
                        receipt.source.display(), receipt.destination.display()));
                }
                return Err(message);
            }
        }
    }
    Ok(())
}

fn bucket_target(cfg: &Config, bucket: &str, name: &str) -> Result<CheckedTarget, String> {
    plain_filename(name)?;
    let dir = bucket_dir(&cfg.project.slug, bucket)?;
    checked_target(RootClass::AideData, &dir, &dir.join(name), LinkPolicy::RejectLinks)
}

pub(crate) fn store(cfg: &Config, src: &Path, bucket: &str, name: &str) -> Result<MoveReceipt, String> {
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
            return transfer(&source, &target);
        }
    }
    Err("No available storage name.".into())
}

pub(crate) fn restore(cfg: &Config, bucket: &str, stored: &str, dst: &Path) -> Result<MoveReceipt, String> {
    transfer(&bucket_target(cfg, bucket, stored)?, &managed(cfg, dst)?)
}
