use super::*;
use same_file::Handle;
use std::io::{Read, Seek};

fn io_error(e: std::io::Error) -> String { e.to_string() }

fn verify(path: &Path, identity: &Handle, len: u64) -> Result<(), String> {
    reject_link_components(path)?;
    let actual = Handle::from_path(path).map_err(io_error)?;
    let meta = actual.as_file().metadata().map_err(io_error)?;
    if &actual != identity || !meta.is_file() || meta.len() != len {
        return Err(format!("Identity or size changed at {}", path.display()));
    }
    Ok(())
}

fn cleanup(path: &Path, stage: &Handle) -> Result<(), String> {
    let len = stage.as_file().metadata().map_err(io_error)?.len();
    verify(path, stage, len)?;
    std::fs::remove_file(path).map_err(io_error)
}

fn compare(source: &mut File, copy: &mut File, mut remaining: u64) -> Result<(), String> {
    source.rewind().map_err(io_error)?;
    copy.rewind().map_err(io_error)?;
    let (mut a, mut b) = ([0u8; 16384], [0u8; 16384]);
    while remaining > 0 {
        let n = remaining.min(a.len() as u64) as usize;
        source.read_exact(&mut a[..n]).map_err(io_error)?;
        copy.read_exact(&mut b[..n]).map_err(io_error)?;
        if a[..n] != b[..n] { return Err("Copy contents changed.".into()); }
        remaining -= n as u64;
    }
    Ok(())
}

fn cross_volume(src: &Path, dst: &Path, mut source: Handle, len: u64) -> Result<(), String> {
    let parent = dst.parent().ok_or("Missing destination folder.")?;
    reject_link_components(parent)?;
    let (tmp, out) = create_unique_temp(parent, "aide-move")?;
    let mut stage = Handle::from_file(out)
        .map_err(|e| format!("Cannot identify staging file {}. Inspect it manually: {e}", tmp.display()))?;
    let result = (|| -> Result<(), String> {
        verify(src, &source, len)?;
        let copied = std::io::copy(source.as_file_mut(), stage.as_file_mut()).map_err(io_error)?;
        if copied != len { return Err("Source changed during copy.".into()); }
        stage.as_file().sync_all().map_err(io_error)?;
        verify(&tmp, &stage, len)?;
        compare(source.as_file_mut(), stage.as_file_mut(), len)?;
        verify(src, &source, len)?;
        verify(&tmp, &stage, len)?;
        reject_link_components(dst)?;
        move_no_replace(&tmp, dst).map_err(io_error)
    })();
    if let Err(error) = result {
        if error.starts_with("Check move state.") {
            return Err(format!("{error} Inspect {} and {}.", tmp.display(), dst.display()));
        }
        return Err(match cleanup(&tmp, &stage) {
            Ok(()) => format!("Move stopped before publication: {error}"),
            Err(e) => format!("Check move state. {error}. Inspect {} and {}. Staging cleanup failed: {e}",
                tmp.display(), dst.display()),
        });
    }
    // After publication neither path may be blindly retried or cleaned up.
    let finish = || -> Result<(), String> {
        verify(dst, &stage, len)?;
        verify(src, &source, len)?;
        std::fs::remove_file(src).map_err(io_error)
    };
    finish().map_err(|e| format!("Check move state. Published {}. Inspect it and {} before retrying: {e}",
        dst.display(), src.display()))
}

pub(super) fn transfer_file(src: &Path, dst: &Path) -> Result<MoveReceipt, String> {
    reject_link_components(src)?;
    reject_link_components(dst)?;
    let source = Handle::from_file(File::open(src).map_err(io_error)?).map_err(io_error)?;
    let bytes = source.as_file().metadata().map_err(io_error)?.len();
    verify(src, &source, bytes)?;
    reject_link_components(dst)?;
    let copied_across_volume = match move_no_replace(src, dst) {
        Ok(()) => {
            verify(dst, &source, bytes).map_err(|e| format!(
                "Check move state. Moved {} to {} but verification failed: {e}", src.display(), dst.display()
            ))?;
            false
        }
        Err(e) if e.kind() == std::io::ErrorKind::CrossesDevices => {
            cross_volume(src, dst, source, bytes)?;
            true
        }
        Err(e) if e.to_string().starts_with("Check move state.") => return Err(e.to_string()),
        Err(e) => return Err(format!("Move failed: {e}")),
    };
    Ok(MoveReceipt { source: src.into(), destination: dst.into(), bytes, copied_across_volume })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let id = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!("aide-gap-{}-{id}", std::process::id()));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
    }

    #[test]
    fn staged_copy_refuses_collision_then_publishes_verified_bytes() {
        let dir = Fixture::new();
        let src = dir.0.join("original.md");
        let dst = dir.0.join("target.md");
        std::fs::write(&src, b"first").unwrap();
        std::fs::write(&dst, b"other").unwrap();
        let open = || Handle::from_file(File::open(&src).unwrap()).unwrap();
        assert!(cross_volume(&src, &dst, open(), 5).is_err());
        assert_eq!(std::fs::read(&dst).unwrap(), b"other");
        assert_eq!(std::fs::read(&src).unwrap(), b"first");
        assert_eq!(std::fs::read_dir(&dir.0).unwrap().count(), 2);
        std::fs::remove_file(&dst).unwrap();
        cross_volume(&src, &dst, open(), 5).unwrap();
        assert_eq!(std::fs::read(&dst).unwrap(), b"first");
        assert!(!src.exists());
    }

    #[test]
    fn cleanup_preserves_unrelated_file_of_same_length() {
        let dir = Fixture::new();
        let stage = dir.0.join("stage");
        let other = dir.0.join("other");
        std::fs::write(&stage, b"one").unwrap();
        std::fs::write(&other, b"two").unwrap();
        let handle = Handle::from_path(&stage).unwrap();
        assert!(cleanup(&other, &handle).is_err());
        assert_eq!(std::fs::read(other).unwrap(), b"two");
    }

    #[test]
    fn same_volume_move_returns_verified_destination() {
        let dir = Fixture::new();
        let src = dir.0.join("a");
        let dst = dir.0.join("b");
        std::fs::write(&src, b"hello").unwrap();
        let receipt = transfer_file(&src, &dst).unwrap();
        assert!(!receipt.copied_across_volume);
        assert_eq!(receipt.bytes, 5);
        assert_eq!(std::fs::read(receipt.destination).unwrap(), b"hello");
    }

    #[test]
    fn matching_root_preserves_traversal_diagnostic() {
        let dir = Fixture::new();
        let mut cfg = Config::default();
        cfg.project.root = dir.0.to_str().unwrap().into();
        let path = dir.0.join("nested").join("..").join("item");
        assert!(ensure_inside(&cfg, &path).unwrap_err().contains("Parent traversal"));
        assert!(ensure_inside(&cfg, dir.0.parent().unwrap()).unwrap_err().contains("escapes whitelist"));
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn linked_parent_blocks_project_and_app_reads() {
        let dir = Fixture::new();
        let root = dir.0.join("project");
        let outside = dir.0.join("outside");
        std::fs::create_dir(&root).unwrap();
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("M1.md"), "# Outside").unwrap();
        std::fs::write(outside.join("project.toml"), "outside").unwrap();
        let link = root.join("milestones");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        #[cfg(windows)]
        if let Err(e) = std::os::windows::fs::symlink_dir(&outside, &link) {
            if e.raw_os_error() == Some(1314) { return; }
            panic!("Cannot create test link: {e}");
        }
        assert!(crate::services::checklist::milestone_files(&root).is_empty());
        assert!(read_config(&link, &link.join("project.toml")).is_err());
        assert!(checked_read_path(&root, &link.join("M1.md"), RootClass::Project, LeafState::File).is_err());
        let mut cfg = Config::default();
        cfg.project.root = root.to_str().unwrap().into();
        let error = ensure_inside(&cfg, &link.join("M1.md")).unwrap_err();
        assert!(error.contains("Linked") || error.contains("Reparse"));
    }
}
