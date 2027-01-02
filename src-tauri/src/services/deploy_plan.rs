use super::jobs::{deploy_source, ssh_opts};
use crate::config::{parse_deploy_target, Config};
use crate::filesystem::managed::{routed::Files, CopyStamp};
use crate::operations::{Action, EntryState, Identity, Step, Target, UndoReceipt};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use uuid::Uuid;

type Key = (String, String);
type Result<T> = std::result::Result<T, String>;

#[derive(PartialEq)]
pub(super) struct Binding {
    pub root: PathBuf,
    pub exclude: Vec<String>,
    target: String,
    key: Option<String>,
    project: Option<Uuid>,
}

pub(super) struct Remote {
    name: String,
    host: String,
    root: String,
    options: Vec<String>,
}

pub(super) fn resolve(cfg: &Config, name: &str) -> Result<(Binding, Remote)> {
    let d = cfg.deploy.iter().find(|d| d.name == name).ok_or("Unknown deployment")?;
    if !(d.newer_only && d.confirm && d.dry_run_first) {
        return Err("Deploy requires newer-only, confirmation and dry-run.".into());
    }
    let remote = destination_for(cfg, name)?;
    let source = deploy_source(cfg, &d.source)?;
    crate::filesystem::reject_link_components(&source)?;
    Ok((Binding {
        root: source, exclude: d.exclude.clone(), target: d.target.clone(),
        key: d.ssh_key.clone(), project: cfg.project.id,
    }, remote))
}

fn destination_for(cfg: &Config, name: &str) -> Result<Remote> {
    let d = cfg.deploy.iter().find(|d| d.name == name).ok_or("Unknown deployment")?;
    let (host, root) = parse_deploy_target(&d.target)?;
    if host.starts_with('-') || root.is_empty() || root.split('/').any(|p| p == "..") {
        return Err("Invalid destination".into());
    }
    Ok(Remote { name: name.to_owned(), host, root, options: ssh_opts(&d.ssh_key) })
}

#[derive(Clone, PartialEq, serde::Deserialize, serde::Serialize)]
struct Version(u64, String, i64, u64, u64, i64);

impl Version {
    fn state(&self) -> Result<EntryState> {
        if self.1.len() != 64 || !self.1.is_ascii() { return Err("Invalid remote digest".into()); }
        let mut sha256 = [0; 32];
        for (i, byte) in sha256.iter_mut().enumerate() {
            *byte = u8::from_str_radix(&self.1[i*2..i*2+2], 16).map_err(|e| e.to_string())?;
        }
        Ok(EntryState::File(Identity { bytes: self.0, sha256 }))
    }
}

pub(super) struct Entry {
    pub rel: String,
    path: PathBuf,
    identity: Identity,
    modified: i64,
    before: Option<Version>,
}

struct Preview {
    id: String,
    binding: Binding,
    entries: Vec<Entry>,
}

fn plans() -> Result<std::sync::MutexGuard<'static, HashMap<Key, Preview>>> {
    static PLANS: OnceLock<Mutex<HashMap<Key, Preview>>> = OnceLock::new();
    PLANS.get_or_init(Default::default).lock().map_err(|_| "Deploy plans unavailable".into())
}

pub(super) fn invalidate(key: &Key) -> Result<()> {
    plans()?.remove(key);
    Ok(())
}

pub(super) fn publish(key: Key, id: String, binding: Binding, entries: Vec<Entry>) -> Result<()> {
    plans()?.insert(key, Preview { id, binding, entries });
    Ok(())
}

pub(super) fn take(key: &Key, binding: Binding, id: &str) -> Result<Vec<Entry>> {
    let mut cache = plans()?;
    let preview = cache.get(key).ok_or("Run Dry-run first.")?;
    if preview.id != id || preview.binding != binding {
        return Err("Preview or settings changed. Review the latest Dry-run.".into());
    }
    Ok(cache.remove(key).ok_or("Preview unavailable")?.entries)
}

fn io_error(e: std::io::Error) -> String { e.to_string() }

impl Remote {
    fn request(&self, mut header: serde_json::Value, body: Option<File>) -> Result<Vec<Option<Version>>> {
        header["root"] = json!(self.root);
        let count = header["names"].as_array().ok_or("Missing names")?.len();
        // Only fixed code is quoted for SSH. Never interpolate target paths or content.
        let script = include_str!("deploy_remote.py").replace("\r\n", "\n").replace('\'', "'\\''");
        let mut command = Command::new("ssh");
        crate::platform::hide_console(&mut command);
        let mut child = command.args(&self.options).arg("--").arg(&self.host)
            .arg(format!("python3 -I -c '{script}'"))
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .spawn().map_err(io_error)?;
        let mut input = child.stdin.take().ok_or("SSH input unavailable")?;
        let writer = std::thread::spawn(move || -> Result<()> {
            writeln!(input, "{header}").map_err(io_error)?;
            if let Some(mut file) = body {
                std::io::copy(&mut file, &mut input).map_err(io_error)?;
            }
            Ok(())
        });
        let output = child.wait_with_output().map_err(io_error)?;
        let sent = writer.join().map_err(|_| "SSH transfer interrupted")?;
        if !output.status.success() {
            return Err(format!("SSH stopped. {}", String::from_utf8_lossy(&output.stderr).trim()));
        }
        sent?;
        if output.stdout.starts_with(b"{") {
            let refusal: serde_json::Value = serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())?;
            if refusal.get("refused").is_some() {
                return Err("Destination changed before staging. Run Dry-run again.".into());
            }
        }
        let rows: Vec<Option<Version>> = serde_json::from_slice(&output.stdout)
            .map_err(|e| format!("Invalid SSH response: {e}"))?;
        if rows.len() != count { return Err("Incomplete SSH response".into()); }
        for item in rows.iter().flatten() { item.state()?; }
        Ok(rows)
    }
}

// A private, unlinked (or Windows delete-on-close) spool is never reopened by name.
fn spool() -> Result<File> {
    let path = std::env::temp_dir().join(format!("aide-{}", Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.create_new(true).read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0).custom_flags(0x04000000);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(&path).map_err(io_error)?;
    #[cfg(unix)]
    std::fs::remove_file(path).map_err(io_error)?;
    Ok(file)
}

fn capture(cfg: &Config, path: &PathBuf, mut snapshot: Option<&mut File>) -> Result<(Identity, i64)> {
    let stamp = CopyStamp::inspect(cfg, path)?;
    let mut input = File::open(path).map_err(io_error)?;
    let meta = input.metadata().map_err(io_error)?;
    let modified = meta.modified().map_err(io_error)?;
    let mut hash = Sha256::new();
    let mut bytes = 0u64;
    let mut buffer = [0; 65536];
    loop {
        let n = input.read(&mut buffer).map_err(io_error)?;
        if n == 0 { break; }
        hash.update(&buffer[..n]);
        if let Some(out) = snapshot.as_mut() { out.write_all(&buffer[..n]).map_err(io_error)?; }
        bytes += n as u64;
    }
    stamp.verify(cfg)?;
    let end = input.metadata().map_err(io_error)?;
    if !meta.is_file() || bytes != meta.len() || bytes != end.len()
        || modified != end.modified().map_err(io_error)?
        || modified != path.metadata().map_err(io_error)?.modified().map_err(io_error)?
        || same_file::Handle::from_file(input).map_err(io_error)? != same_file::Handle::from_path(path).map_err(io_error)? {
        return Err(format!("{} changed during capture", path.display()));
    }
    let nanos = modified.duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos();
    Ok((Identity { bytes, sha256: hash.finalize().into() },
        i64::try_from(nanos).map_err(|_| "Invalid source timestamp")?))
}

pub(super) fn preview(cfg: &Config, remote: &Remote, local: Vec<(String, PathBuf)>) -> Result<Vec<Entry>> {
    let names: Vec<_> = local.iter().map(|(rel, _)| rel).collect();
    if names.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err("Multiple source files map to the same destination.".into());
    }
    let states = remote.request(json!({"names": names}), None)?;
    let mut entries = Vec::new();
    for ((rel, path), before) in local.into_iter().zip(states) {
        let (identity, modified) = capture(cfg, &path, None)?;
        if before.as_ref().is_none_or(|v| modified > v.2.saturating_add(1_000_000_000)) {
            entries.push(Entry { rel, path, identity, modified, before });
        }
    }
    Ok(entries)
}

fn triple(state: &EntryState, modified: i64) -> Result<serde_json::Value> {
    match state {
        EntryState::Missing => Ok(json!(null)),
        EntryState::File(identity) => Ok(json!([identity.bytes, identity.sha256.iter().map(|b| format!("{b:02x}")).collect::<String>(), modified])),
        _ => Err("Invalid deploy state".into()),
    }
}

pub(super) fn execute(cfg: &Config, remote: &Remote, entries: Vec<Entry>, preview: &str,
                     mut recorded: impl FnMut(&str, Uuid)) -> Result<()> {
    let mut staged = Vec::new();
    for entry in entries {
        let mut file = spool()?;
        let (identity, modified) = capture(cfg, &entry.path, Some(&mut file))?;
        if identity != entry.identity || modified != entry.modified {
            return Err(format!("{} changed. Run Dry-run again.", entry.rel));
        }
        file.rewind().map_err(io_error)?;
        staged.push((entry, file));
    }
    if staged.is_empty() { return Ok(()); }
    let names: Vec<_> = staged.iter().map(|(entry, _)| &entry.rel).collect();
    let checked = remote.request(json!({"names": names}), None)?;
    for ((entry, _), state) in staged.iter().zip(checked) {
        if entry.before != state {
            return Err(format!("{} changed remotely. Run Dry-run again.", entry.rel));
        }
    }
    let files = Files::open(cfg)?;
    for (entry, file) in staged {
        let prior = entry.before.as_ref().map(Version::state).transpose()?.unwrap_or(EntryState::Missing);
        let destination = Target { path: format!("ssh://{}{}/{}", remote.host, remote.root, entry.rel).into(), state: prior };
        let source = Target { path: entry.path, state: EntryState::File(entry.identity) };
        let metadata = Recovery {
            name: remote.name.clone(), relative: entry.rel.clone(),
            previous: entry.before.as_ref().map(|v| v.2).unwrap_or(0), published: entry.modified,
        };
        let id = files.deploy_operation(source.clone(), destination.clone(), source.state.clone(),
            serde_json::to_string(&metadata).map_err(|e| e.to_string())?, None,
            &format!("Deploy {} · preview {preview}", remote.name))?;
        publish_file(&files, remote, id, destination, source.state, &metadata, entry.before, Some(file), None)?;
        recorded(&entry.rel, id);
    }
    Ok(())
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Recovery {
    name: String,
    relative: String,
    previous: i64,
    published: i64,
}

fn publish_file(files: &Files<'_>, remote: &Remote, id: Uuid, destination: Target,
                expected: EntryState, metadata: &Recovery, before: Option<Version>,
                body: Option<File>, undo: Option<Uuid>) -> Result<()> {
    let receipt = UndoReceipt {
        original: id,
        restore_from: Target { path: format!("ssh://{}/~/.aide-deploy-recovery/{id}", remote.host).into(),
            state: destination.state.clone() },
        restore_to: destination.clone(),
    };
    let after = triple(&expected, metadata.published)?;
    files.prepare(id, Some(receipt.clone()))?;
    let result = remote.request(json!({
        "names": [&metadata.relative], "id": id, "before": before, "undo": undo,
        "mtime": metadata.published, "after": after,
    }), body).and_then(|rows| {
        let observed = rows.into_iter().next().flatten();
        let state = observed.as_ref().map(Version::state).transpose()?.unwrap_or(EntryState::Missing);
        if state != expected || observed.is_some_and(|v| v.2 != metadata.published) {
            return Err("Remote verification mismatch".into());
        }
        Ok(Target { path: destination.path.clone(), state })
    });
    match result {
        Ok(verified) => files.complete(id, &destination.path, Some(receipt), || Ok(verified)),
        Err(e) => {
            if e == "Destination changed before staging. Run Dry-run again." {
                files.record_step(id, Step::Failed(e.clone()))?;
                return Err(e);
            }
            files.record_step(id, Step::Uncertain(e.clone()))?;
            Err(format!("Check deployment {id} before retrying. {e}"))
        }
    }
}

pub(crate) fn recover(files: &Files<'_>, cfg: &Config, original: Uuid,
                      op: &crate::operations::Status, reconcile: bool) -> Result<()> {
    use crate::operations::Phase;
    let mut meta: Recovery = serde_json::from_str(op.plan.revision.as_deref().ok_or("Missing deployment details")?)
        .map_err(|e| e.to_string())?;
    let remote = destination_for(cfg, &meta.name)?;
    let destination = &op.plan.destination;
    if destination.path != PathBuf::from(format!("ssh://{}{}/{}", remote.host, remote.root, meta.relative)) {
        return Err("Deployment destination changed.".into());
    }
    let expected = op.plan.expected.as_ref().ok_or("Missing deployment result")?;
    let current = remote.request(json!({"names": [&meta.relative], "check": original}), None)?.into_iter().next().flatten();
    let state = current.as_ref().map(Version::state).transpose()?.unwrap_or(EntryState::Missing);
    if state != *expected || current.as_ref().is_some_and(|v| v.2 != meta.published) {
        return Err("Remote version differs. Inspect deployment history.".into());
    }
    if reconcile {
        if matches!(op.phase, Phase::Prepared | Phase::Uncertain) {
            files.record_step(original, Step::Committed { path: destination.path.clone(), undo: op.undo.clone() })?;
        } else if !matches!(op.phase, Phase::Committed | Phase::Verified) {
            return Err("Operation cannot be reconciled".into());
        }
        if op.phase != Phase::Verified {
            files.record_step(original, Step::Verified(Target { path: destination.path.clone(), state }))?;
        }
        return files.record_step(original, Step::Recorded);
    }
    if op.phase != Phase::Recorded || !matches!(op.plan.action, Action::Deploy) {
        return Err("Undo unavailable".into());
    }
    let receipt = op.undo.as_ref().ok_or("Missing remote receipt")?;
    std::mem::swap(&mut meta.previous, &mut meta.published);
    let id = files.deploy_operation(receipt.restore_from.clone(), receipt.restore_to.clone(),
        destination.state.clone(), serde_json::to_string(&meta).map_err(|e| e.to_string())?,
        Some(original), &format!("Undo deployment {}", meta.name))?;
    publish_file(files, &remote, id, destination.clone(), destination.state.clone(), &meta, current, None, Some(original))
}
