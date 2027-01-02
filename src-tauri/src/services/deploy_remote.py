"""Fixed SSH receiver. All configuration and names arrive as JSON on stdin."""
import fcntl
import hashlib
import json
import os
import shutil
import stat
import sys
import tempfile
from pathlib import Path

stream = sys.stdin.buffer
request = json.loads(stream.readline())
root = Path(request["root"])
os.umask(0o077)


def directory(path, create=False):
    for part in [*reversed(path.parents), path]:
        try:
            info = part.lstat()
        except FileNotFoundError:
            if not create:
                return False
            part.mkdir(mode=0o755)
            part.chmod(0o755)
            info = part.lstat()
        if not stat.S_ISDIR(info.st_mode):
            raise ValueError("Unsafe remote directory")
    return True


def state(path):
    if not directory(path.parent):
        return None
    try:
        before = path.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(before.st_mode):
        raise ValueError("Expected a regular file")
    digest = hashlib.sha256()
    with open(path, "rb") as src:
        for chunk in iter(lambda: src.read(65536), b""):
            digest.update(chunk)
        info = os.fstat(src.fileno())
    def version(s):
        return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns
    if version(before) != version(info) or version(info) != version(path.lstat()):
        raise ValueError("Remote file changed during inspection")
    return [info.st_size, digest.hexdigest(), info.st_mtime_ns,
            info.st_dev, info.st_ino, info.st_ctime_ns]


def require(condition):
    if not condition:
        raise ValueError("Destination changed or verification failed. Preview again.")


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def durable_record(record, data):
    with open(record, "x") as output:
        json.dump(data, output)
        output.flush()
        os.fsync(output.fileno())
    sync_dir(recovery)


def intent(path, expected, candidate):
    durable_record(recovery / (request["id"] + ".pending"), {
        "path": str(path), "candidate": candidate, "prior": expected and expected[:3],
    })


def receipt(path, operation):
    record = recovery / (operation + ".json")
    require(directory(recovery) and recovery.stat().st_uid == os.getuid()
            and recovery.stat().st_mode & 0o077 == 0)
    if not record.exists():
        # Only a staged inode (or a confirmed removal) can finish a lost reply.
        lock = os.open("/", os.O_RDONLY)
        fcntl.flock(lock, fcntl.LOCK_EX)
        pending = recovery / (operation + ".pending")
        require(stat.S_ISREG(pending.lstat().st_mode))
        with open(pending, "rb") as source:
            plan = json.load(source)
        observed = state(path)
        require(plan["path"] == str(path) and (observed and observed[:5]) == plan["candidate"])
        if not record.exists():
            durable_record(record, {"path": str(path), "version": observed, "prior": plan["prior"]})
    require(stat.S_ISREG(record.lstat().st_mode))
    with open(record, "rb") as source:
        saved = json.load(source)
    require(saved["path"] == str(path) and saved["version"] == state(path))
    if saved["prior"] is not None:
        require(state(recovery / operation)[:3] == saved["prior"])
    return saved["version"]


def publish(path):
    expected = request["before"]
    undo = request.get("undo")
    # One advisory guard for all AIDE writers, including overlapping roots.
    lock = os.open("/", os.O_RDONLY)
    fcntl.flock(lock, fcntl.LOCK_EX)
    if state(path) != expected:
        # Drain the upload so SSH can deliver an unambiguous pre-publication refusal.
        for chunk in iter(lambda: stream.read(65536), b""):
            pass
        print(json.dumps({"refused": "Destination changed. Run Dry-run again."}))
        sys.exit(0)
    if not directory(recovery):
        recovery.mkdir(mode=0o700)
    require(directory(recovery) and recovery.stat().st_uid == os.getuid()
            and recovery.stat().st_mode & 0o077 == 0)
    if undo:
        require((recovery / (undo + ".json")).exists() and receipt(path, undo) == expected)
    backup = recovery / request["id"]
    if expected is not None:
        with open(path, "rb") as source, open(backup, "xb") as prior:
            shutil.copyfileobj(source, prior, 65536)
            prior.flush()
            os.fchmod(prior.fileno(), stat.S_IMODE(path.stat().st_mode) & 0o777)
            os.utime(prior.fileno(), ns=(expected[2], expected[2]))
            os.fsync(prior.fileno())
        require(state(backup)[:3] == expected[:3])
        sync_dir(recovery)
    if undo and request["after"] is None:
        require(state(path) == expected)
        intent(path, expected, None)
        require(state(path) == expected)
        path.unlink()
    else:
        directory(path.parent, True)
        private = Path(tempfile.mkdtemp(dir=path.parent))
        fd, staged = tempfile.mkstemp(dir=private)
        try:
            with os.fdopen(fd, "wb") as output:
                if undo:
                    with open(recovery / undo, "rb") as prior:
                        shutil.copyfileobj(prior, output, 65536)
                        mode = os.fstat(prior.fileno()).st_mode & 0o777
                else:
                    shutil.copyfileobj(stream, output, 65536)
                    mode = path.stat().st_mode & 0o777 if expected else 0o644
                    require(expected is None or request["mtime"] > expected[2] + 1000000000)
                output.flush()
                os.fchmod(fd, mode)
                os.utime(fd, ns=(request["mtime"], request["mtime"]))
                os.fsync(fd)
            candidate = state(Path(staged))
            require(candidate[:3] == request["after"])
            intent(path, expected, candidate[:5])
            require(state(path) == expected)
            if expected is None:
                os.link(staged, path)
            else:
                os.replace(staged, path)
        finally:
            if os.path.exists(staged):
                os.unlink(staged)
            private.rmdir()
    sync_dir(path.parent)
    result = state(path)
    require((result and result[:3]) == request["after"])
    record = recovery / (request["id"] + ".json")
    durable_record(record, {"path": str(path), "version": result, "prior": expected and expected[:3]})
    return result


recovery = Path.home() / ".aide-deploy-recovery"
require(recovery != root and root not in recovery.parents and recovery not in root.parents)
require(root.is_absolute() and root != Path("/") and ".." not in root.parts)
paths = []
for name in request["names"]:
    rel = Path(name)
    require(not rel.is_absolute() and ".." not in rel.parts and str(rel) == name and name != ".")
    paths.append(root / rel)
if "id" in request:
    require(len(paths) == 1)
    result = [publish(paths[0])]
elif "check" in request:
    require(len(paths) == 1)
    result = [receipt(paths[0], request["check"])]
else:
    result = [state(path) for path in paths]
print(json.dumps(result))
