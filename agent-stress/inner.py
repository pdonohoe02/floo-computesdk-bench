# Runs inside a diskless agent worker (Lite). Each test makes its own children with a
# drive, exercises the shared folder from both sides, and prints one RESULT line per check.
# Usage: python3 -c "$(cat inner.py)" TEST [TEST...]
import hashlib, json, os, sys, threading, time, traceback, errno, fcntl, mmap, socket
from pathlib import Path
import floo_sandbox as floo

# A Lite worker that only sleeps is frozen and does not wake on its own timer (see the
# "standby" outer test). Keep this worker busy enough not to count as idle, so the tests
# measure the drive, not that. HEARTBEAT=0 turns it off.
def _heartbeat():
    while True:
        end = time.perf_counter() + 0.003
        while time.perf_counter() < end:
            pass
        time.sleep(0.007)


if os.environ.get("HEARTBEAT", "1") == "1":
    threading.Thread(target=_heartbeat, daemon=True).start()

APP = floo.App.lookup(os.environ.get("STRESS_APP", "agent-stress"))
DRIVE = "/project/src"
CURRENT = {"test": "?"}


def emit(check, status, detail="", **metrics):
    print("RESULT " + json.dumps({"test": CURRENT["test"], "check": check, "status": status,
                                  "detail": str(detail)[:1500], "metrics": metrics,
                                  "t": time.strftime("%H:%M:%S")}), flush=True)


def child(**kw):
    opts = {"drive": DRIVE}
    opts.update(kw.pop("opts", {}))
    t = time.monotonic()
    c = with_timeout(400, lambda: floo.Sandbox.create(app=APP, timeout=kw.pop("timeout", 900), experimental_options=opts, **kw))
    return c, time.monotonic() - t


def D(c):
    return Path("/.floo-drives") / c.object_id


def sh(c, cmd, timeout=300, workdir=DRIVE):
    """Run a shell line in the child; a call that outlives its own timeout by 60 s is a hang."""
    t = time.monotonic()
    def go():
        p = c.exec("sh", "-c", cmd, timeout=timeout, workdir=workdir)
        out, err = p.stdout.read(), p.stderr.read()
        return p.wait(), out, err
    try:
        rc, out, err = with_timeout(timeout + 60, go)
    except TimeoutError:
        emit("HANG", "fail", f"exec did not return in {timeout + 60}s: {cmd[:200]!r} on {c.object_id}")
        raise
    return rc, out, err, time.monotonic() - t


def check(name, fn):
    t = time.monotonic()
    try:
        r = fn()
        if r is None or r is True:
            emit(name, "ok", secs=round(time.monotonic() - t, 3))
        elif isinstance(r, tuple):
            emit(name, r[0], r[1], secs=round(time.monotonic() - t, 3), **(r[2] if len(r) > 2 else {}))
    except Exception as e:  # noqa: BLE001
        emit(name, "fail", f"{type(e).__name__}: {e} | {traceback.format_exc()[-600:]}",
             secs=round(time.monotonic() - t, 3))


def with_timeout(secs, fn, *a):
    box = {}
    def run():
        try:
            box["r"] = fn(*a)
        except Exception as e:  # noqa: BLE001
            box["e"] = e
    th = threading.Thread(target=run, daemon=True)
    th.start(); th.join(secs)
    if th.is_alive():
        raise TimeoutError(f"no answer in {secs}s")
    if "e" in box:
        raise box["e"]
    return box.get("r")


def sha(b):
    return hashlib.sha256(b).hexdigest()


# ---------------------------------------------------------------- tests

def t_doc_example():
    c, ct = child(timeout=300)
    emit("child_create", "ok", secs=round(ct, 3))
    try:
        shared = D(c)
        t = time.monotonic()
        try:
            (shared / "test.py").write_text("from pathlib import Path\nassert sum([2,3])==5\nPath('result.txt').write_text('passed')\n")
            emit("first_write_before_any_exec", "ok", secs=round(time.monotonic() - t, 3))
        except Exception as e:  # noqa: BLE001
            emit("first_write_before_any_exec", "fail", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 3))
            sh(c, "true")
            (shared / "test.py").write_text("from pathlib import Path\nassert sum([2,3])==5\nPath('result.txt').write_text('passed')\n")
        rc, out, err, s = sh(c, "python3 test.py")
        emit("child_runs_worker_file", "ok" if rc == 0 else "fail", err, secs=round(s, 3))
        check("worker_reads_child_result", lambda: None if (shared / "result.txt").read_text() == "passed" else ("fail", (shared / "result.txt").read_text()))
    finally:
        c.terminate()


def t_seed():
    img = floo.Image.debian_slim().run_commands(
        "mkdir -p /project/src/pkg /project/src/.git && echo seeded > /project/src/a.txt"
        " && echo hi > /project/src/pkg/b.txt && ln -s a.txt /project/src/link"
        " && chmod 755 /project/src/a.txt && echo x > /project/src/.git/HEAD"
        " && dd if=/dev/urandom of=/project/src/big.bin bs=1M count=20 2>/dev/null"
        " && sha256sum /project/src/big.bin > /project/sum")
    c, ct = child(image=img)
    emit("create_with_image", "ok", secs=round(ct, 3))
    try:
        d = D(c)
        t = time.monotonic()
        try:
            names = sorted(p.name for p in d.iterdir())
            emit("list_before_first_exec", "ok" if "a.txt" in names else "rough",
                 f"worker sees {names} before any exec (docs: VM must start once to seed)", secs=round(time.monotonic() - t, 3))
        except Exception as e:  # noqa: BLE001
            emit("list_before_first_exec", "rough", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 3))
        rc, out, err, s = sh(c, "ls -la; cat /project/sum")
        emit("first_exec_seeds", "ok" if rc == 0 else "fail", out[-800:] + err[-400:], secs=round(s, 3))
        check("seed_text", lambda: None if (d / "a.txt").read_text() == "seeded\n" else ("fail", repr((d / "a.txt").read_text())))
        check("seed_nested", lambda: None if (d / "pkg/b.txt").read_text() == "hi\n" else ("fail", "nested"))
        check("seed_symlink", lambda: None if os.readlink(d / "link") == "a.txt" else ("fail", os.readlink(d / "link")))
        check("seed_mode", lambda: None if (os.stat(d / "a.txt").st_mode & 0o777) == 0o755 else ("fail", oct(os.stat(d / "a.txt").st_mode)))
        check("seed_dotgit", lambda: None if (d / ".git/HEAD").exists() else ("fail", "no .git"))
        def big():
            t = time.monotonic(); b = (d / "big.bin").read_bytes(); s = time.monotonic() - t
            rc, o, e, _ = sh(c, "sha256sum big.bin")
            if o.split()[0] != sha(b):
                return ("fail", f"sha mismatch worker {sha(b)} child {o}")
            return ("ok", "", {"read_mb_s": round(20 / s, 1)})
        check("seed_big_file_read", big)
    finally:
        c.terminate()


def t_ping_pong():
    """Write on one side, read on the other immediately, many times, both directions."""
    c, _ = child()
    try:
        d = D(c)
        sh(c, "true")
        bad, lat = [], []
        for i in range(25):
            payload = f"w{i}-" + os.urandom(8).hex()
            (d / "pp.txt").write_text(payload)
            rc, out, err, s = sh(c, "cat pp.txt")
            lat.append(s)
            if out != payload:
                bad.append((i, payload, out))
        emit("worker_write_then_child_cat x25", "ok" if not bad else "fail", bad[:3], p50=round(sorted(lat)[12], 3), max=round(max(lat), 3))
        bad = []
        for i in range(25):
            payload = f"c{i}-" + os.urandom(8).hex()
            sh(c, f"printf %s {payload} > pp2.txt")
            got = (d / "pp2.txt").read_text()
            if got != payload:
                bad.append((i, payload, got))
        emit("child_write_then_worker_read x25", "ok" if not bad else "fail", bad[:3])
        # same file, alternating writers, size shrink
        bad = []
        for i in range(10):
            (d / "shrink.txt").write_text("A" * 1000)
            sh(c, "printf B > shrink.txt")
            got = (d / "shrink.txt").read_text()
            if got != "B":
                bad.append((i, len(got), got[:10]))
            sh(c, "printf CCCCCCCC > shrink.txt")
            (d / "shrink.txt").write_text("D")
            rc, out, _, _ = sh(c, "cat shrink.txt")
            if out != "D":
                bad.append(("child", i, out[:10]))
        emit("truncate_visibility_both_ways", "ok" if not bad else "fail", bad[:4])
        # filesystem API vs drive path
        def api_to_drive():
            c.filesystem.write_text("via-api", f"{DRIVE}/api.txt")
            got = (d / "api.txt").read_text() if (d / "api.txt").exists() else None
            return None if got == "via-api" else ("fail", f"sb.filesystem.write_text into drive, drive path reads {got!r}")
        check("filesystem_api_write_seen_on_drive", api_to_drive)
        def drive_to_api():
            (d / "api2.txt").write_text("via-drive")
            got = c.filesystem.read_text(f"{DRIVE}/api2.txt")
            return None if got == "via-drive" else ("fail", f"drive write, sb.filesystem.read_text reads {got!r}")
        check("drive_write_seen_by_filesystem_api", drive_to_api)
        def api_list():
            names = {f.name if hasattr(f, 'name') else str(f) for f in c.filesystem.list_files(DRIVE)}
            ok = any("api2.txt" in n for n in names)
            return None if ok else ("fail", f"list_files missing drive file: {sorted(names)[:20]}")
        check("filesystem_api_list_drive", api_list)
        def api_remove():
            (d / "gone.txt").write_text("x")
            c.filesystem.remove(f"{DRIVE}/gone.txt")
            return None if not (d / "gone.txt").exists() else ("fail", "file still on drive after sb.filesystem.remove")
        check("filesystem_api_remove_on_drive", api_remove)
    finally:
        c.terminate()


def t_live_concurrent():
    """Both mounted at once: child appends while worker reads, and the reverse."""
    c, _ = child(opts={"keep_warm": 60})
    try:
        d = D(c)
        sh(c, "true")
        proc = c.exec("sh", "-c", "i=0; while [ $i -lt 200 ]; do echo line-$i >> live.log; i=$((i+1)); sleep 0.05; done; echo done > live.done", timeout=120, workdir=DRIVE)
        seen, torn, regress, last = [], 0, 0, 0
        t0 = time.monotonic()
        while time.monotonic() - t0 < 60 and not (d / "live.done").exists():
            try:
                txt = (d / "live.log").read_text()
            except FileNotFoundError:
                time.sleep(0.05); continue
            lines = txt.split("\n")
            if lines and lines[-1] != "":
                torn += 1
            n = len([l for l in lines if l])
            if n < last:
                regress += 1
            last = n; seen.append(n)
            time.sleep(0.05)
        proc.wait()
        final = (d / "live.log").read_text().split()
        ok = final == [f"line-{i}" for i in range(200)]
        emit("child_append_worker_tail", "ok" if ok and regress == 0 else "fail",
             f"final_ok={ok} polls={len(seen)} torn_partial_reads={torn} count_regressions={regress}", polls=len(seen))
        # reverse: worker appends, child tails
        proc = c.exec("sh", "-c", "n=0; for i in $(seq 1 600); do if [ -f w.done ]; then break; fi; n=$(wc -l < w.log 2>/dev/null || echo 0); echo $n >> counts.txt; sleep 0.05; done; wc -l < w.log", timeout=120, workdir=DRIVE)
        with open(d / "w.log", "a") as f:
            for i in range(200):
                f.write(f"w-{i}\n"); f.flush(); time.sleep(0.03)
        (d / "w.done").write_text("1")
        out = proc.stdout.read(); proc.wait()
        counts = [int(x) for x in (d / "counts.txt").read_text().split() if x.strip().isdigit()]
        regress = sum(1 for a, b in zip(counts, counts[1:]) if b < a)
        emit("worker_append_child_tail", "ok" if out.strip() == "200" and regress == 0 else "fail",
             f"child final count {out.strip()} samples={len(counts)} distinct={len(set(counts))} regressions={regress}")
        # visibility latency: worker writes a token, child polls
        lats = []
        for i in range(10):
            p = c.exec("sh", "-c", f"while [ \"$(cat tok 2>/dev/null)\" != \"t{i}\" ]; do :; done; date +%s.%N", timeout=30, workdir=DRIVE)
            time.sleep(0.3)
            t = time.time(); (d / "tok").write_text(f"t{i}")
            o = p.stdout.read(); rc = p.wait()
            if rc == 0:
                lats.append(float(o.strip()) - t)
            else:
                lats.append(None)
        good = [x for x in lats if x is not None]
        emit("worker_write_visible_to_running_child", "ok" if len(good) == 10 else "fail",
             f"latencies(s, clock skew included)={[round(x, 3) if x is not None else None for x in lats]}")
        # same-file concurrent writers at different offsets
        (d / "ofs.bin").write_bytes(b"\0" * 2_000_000)
        p = c.exec("python3", "-c", "import os\nf=os.open('ofs.bin',os.O_WRONLY)\nfor i in range(0,1000):\n os.pwrite(f,b'C'*1000,i*2000)\nos.close(f)", workdir=DRIVE, timeout=120)
        fd = os.open(d / "ofs.bin", os.O_WRONLY)
        for i in range(1000):
            os.pwrite(fd, b"W" * 1000, i * 2000 + 1000)
        os.close(fd)
        p.wait()
        b = (d / "ofs.bin").read_bytes()
        bad = [i for i in range(1000) if b[i*2000:i*2000+1000] != b"C"*1000 or b[i*2000+1000:i*2000+2000] != b"W"*1000]
        emit("interleaved_pwrite_both_sides", "ok" if not bad and len(b) == 2_000_000 else "fail", f"bad blocks {len(bad)} size {len(b)} first {bad[:5]}")
    finally:
        c.terminate()


def t_posix():
    c, _ = child()
    try:
        d = D(c)
        sh(c, "true")
        def rn():
            (d / "tmp.new").write_text("new"); (d / "target").write_text("old")
            os.rename(d / "tmp.new", d / "target")
            rc, o, _, _ = sh(c, "cat target; ls tmp.new 2>&1")
            return None if o.startswith("new") and "No such" in o else ("fail", o)
        check("rename_over_existing (worker)", rn)
        def rn_child():
            sh(c, "mkdir -p dirA/sub && echo z > dirA/sub/f && mv dirA dirB")
            return None if (d / "dirB/sub/f").read_text() == "z\n" and not (d / "dirA").exists() else ("fail", str(list(d.iterdir())))
        check("rename_dir_child_seen_by_worker", rn_child)
        def rn_dir_worker():
            (d / "w1/x").mkdir(parents=True); (d / "w1/x/f").write_text("q")
            os.rename(d / "w1", d / "w2")
            rc, o, e, _ = sh(c, "cat w2/x/f && test ! -e w1 && echo gone")
            return None if o == "qgone\n" else ("fail", o + e)
        check("rename_dir_worker_seen_by_child", rn_dir_worker)
        def symlink():
            os.symlink("target", d / "sl")
            rc, o, e, _ = sh(c, "readlink sl; cat sl; ln -s ../outside sl2")
            return None if o.startswith("target\nnew") and os.readlink(d / "sl2") == "../outside" else ("fail", o + e)
        check("symlink_both_ways", symlink)
        def hardlink():
            (d / "h1").write_text("hard")
            os.link(d / "h1", d / "h2")
            rc, o, e, _ = sh(c, "stat -c %h h1; echo more >> h2; cat h1")
            return None if o.split("\n")[0] == "2" and "more" in o else ("fail", o + e)
        check("hardlink", hardlink)
        def chmod_exec():
            (d / "run.sh").write_text("#!/bin/sh\necho ran\n"); os.chmod(d / "run.sh", 0o755)
            rc, o, e, _ = sh(c, "./run.sh")
            return None if o == "ran\n" else ("fail", o + e)
        check("chmod_x_by_worker_exec_by_child", chmod_exec)
        def mtime():
            (d / "m").write_text("m"); os.utime(d / "m", (1_000_000_000, 1_000_000_000))
            rc, o, e, _ = sh(c, "stat -c %Y m; touch -d @1200000000 m2")
            return None if o.strip() == "1000000000" and int(os.stat(d / "m2").st_mtime) == 1200000000 else ("fail", o + e + str(os.stat(d / "m2").st_mtime) if (d / "m2").exists() else o + e)
        check("mtime_both_ways", mtime)
        def mtime_advances():
            (d / "mt").write_text("1"); a = os.stat(d / "mt").st_mtime_ns; time.sleep(1.1)
            sh(c, "echo 2 >> mt"); b = os.stat(d / "mt").st_mtime_ns
            return None if b > a else ("fail", f"mtime did not advance after child write: {a} -> {b}")
        check("mtime_advances_after_peer_write", mtime_advances)
        def sparse():
            with open(d / "sparse", "wb") as f:
                f.seek(100 * 1024 * 1024); f.write(b"end")
            rc, o, e, _ = sh(c, "stat -c '%s %b' sparse; du -k sparse")
            size = int(o.split()[0]) if o else -1
            return None if size == 100 * 1024 * 1024 + 3 else ("fail", o + e)
        check("sparse_100MiB_seek_write", sparse)
        def unicode_long():
            names = ["ünïcödé-文件.txt", "a" * 255, "sp ace & $(q).txt", "-dash", ".hidden", "new\nline"]
            out = []
            for n in names:
                try:
                    (d / n).write_text(n)
                except Exception as e:  # noqa: BLE001
                    out.append(f"worker {n[:20]!r}: {e}")
            rc, o, e, _ = sh(c, "ls -1 | wc -l; for f in *; do :; done; python3 -c \"import os;print(sorted(len(x) for x in os.listdir('.')))\"")
            for n in names:
                rc, o2, e2, _ = sh(c, "python3 -c \"import sys;print(open(sys.argv[1]).read()==sys.argv[1])\" " + "'" + n.replace("'", "'\\''") + "'")
                if o2.strip() != "True":
                    out.append(f"child {n[:20]!r}: {o2}{e2}")
            return None if not out else ("fail", out)
        check("odd_names", unicode_long)
        def name_256():
            try:
                (d / ("b" * 256)).write_text("x"); return ("fail", "256-byte name accepted")
            except OSError as e:
                return None if e.errno == errno.ENAMETOOLONG else ("rough", f"errno {e.errno} {e}")
        check("name_256_refused_ENAMETOOLONG", name_256)
        def deep():
            p = d
            for i in range(60):
                p = p / f"d{i}"
            p.mkdir(parents=True); (p / "leaf").write_text("deep")
            rc, o, e, _ = sh(c, "cat " + "/".join(f"d{i}" for i in range(60)) + "/leaf")
            return None if o == "deep" else ("fail", o + e)
        check("deep_60_dirs", deep)
        def xattr():
            (d / "xa").write_text("x")
            try:
                os.setxattr(d / "xa", "user.k", b"v")
            except OSError as e:
                return ("rough", f"setxattr: errno {e.errno} {e.strerror}")
            rc, o, e, _ = sh(c, "python3 -c \"import os;print(os.getxattr('xa','user.k'))\"")
            return None if "b'v'" in o else ("fail", o + e)
        check("xattr_user", xattr)
        def flock_cross():
            (d / "lock").write_text("")
            p = c.exec("python3", "-c", "import fcntl,time\nf=open('lock','w')\nfcntl.flock(f,fcntl.LOCK_EX)\nprint('locked',flush=True)\ntime.sleep(8)", workdir=DRIVE, timeout=60)
            time.sleep(4)
            f = open(d / "lock", "w")
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                got = "worker got the lock while the child held it"
            except OSError as e:
                got = None if e.errno in (errno.EWOULDBLOCK, errno.EAGAIN) else f"errno {e.errno}"
            p.wait()
            return None if got is None else ("rough", got)
        check("flock_excludes_across_machines", flock_cross)
        def fcntl_cross():
            (d / "lock2").write_text("")
            p = c.exec("python3", "-c", "import fcntl,time\nf=open('lock2','w')\nfcntl.lockf(f,fcntl.LOCK_EX)\ntime.sleep(8)", workdir=DRIVE, timeout=60)
            time.sleep(4)
            f = open(d / "lock2", "w")
            try:
                fcntl.lockf(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                got = "worker got the POSIX lock while the child held it"
            except OSError as e:
                got = None if e.errno in (errno.EACCES, errno.EAGAIN) else f"errno {e.errno}"
            p.wait()
            return None if got is None else ("rough", got)
        check("posix_lock_excludes_across_machines", fcntl_cross)
        def mm():
            (d / "mm").write_bytes(b"\0" * 8192)
            try:
                with open(d / "mm", "r+b") as f:
                    m = mmap.mmap(f.fileno(), 8192); m[0:5] = b"hello"; m.flush(); m.close()
            except Exception as e:  # noqa: BLE001
                return ("rough", f"worker MAP_SHARED write: {type(e).__name__} {e}")
            rc, o, e, _ = sh(c, "head -c 5 mm; python3 -c \"import mmap;f=open('mm','r+b');m=mmap.mmap(f.fileno(),0);m[5:10]=b'world';m.flush()\"")
            got = (d / "mm").read_bytes()[:10]
            return None if o == "hello" and got == b"helloworld" else ("fail", f"child saw {o!r}, after child mmap {got!r} {e}")
        check("mmap_shared_write_both_sides", mm)
        def fifo_sock():
            out = []
            try:
                os.mkfifo(d / "fifo")
            except OSError as e:
                out.append(f"mkfifo errno {e.errno}")
            rc, o, e, _ = sh(c, "python3 -c \"import socket;s=socket.socket(socket.AF_UNIX);s.bind('sock');print('bound')\"")
            if "bound" not in o:
                out.append("child unix socket bind: " + e[-200:])
            return None if not out else ("rough", out)
        check("fifo_and_unix_socket", fifo_sock)
        def statvfs():
            v = os.statvfs(d)
            rc, o, e, _ = sh(c, "df -k . | tail -1")
            return ("ok", "", {"worker_free_gib": round(v.f_bavail * v.f_frsize / 2**30, 1), "child_df": o.strip()})
        check("statvfs", statvfs)
        def fsync_dir():
            fd = os.open(d / "fs", os.O_CREAT | os.O_WRONLY, 0o644); os.write(fd, b"x"); os.fsync(fd); os.close(fd)
            dfd = os.open(d, os.O_RDONLY); os.fsync(dfd); os.close(dfd)
        check("fsync_file_and_dir", fsync_dir)
        def excl():
            rc, o, e, _ = sh(c, "python3 -c \"import os;os.open('excl',os.O_CREAT|os.O_EXCL|os.O_WRONLY)\"")
            try:
                os.open(d / "excl", os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                return ("fail", "O_EXCL create succeeded on a file the child had made")
            except FileExistsError:
                return None
        check("o_excl_across_sides", excl)
        def rename_exchange_noreplace():
            (d / "nr1").write_text("1"); (d / "nr2").write_text("2")
            rc, o, e, _ = sh(c, "mv -n nr1 nr2; cat nr2; mv -T --exchange nr1 nr2 2>&1; cat nr1")
            return ("ok", o.replace("\n", "|") + e[-200:])
        check("rename_noreplace_exchange (info)", rename_exchange_noreplace)
        def owner():
            rc, o, e, _ = sh(c, "id -u; stat -c '%u:%g %a' target; touch byroot; chown 1000:1000 byroot && stat -c %u:%g byroot")
            st = os.stat(d / "byroot")
            return ("ok", f"child: {o.strip()!r} worker stat byroot {st.st_uid}:{st.st_gid} worker uid {os.getuid()}")
        check("ownership (info)", owner)
    finally:
        c.terminate()


def t_bulk():
    c, _ = child(cpu=2, memory=2048)
    try:
        d = D(c)
        sh(c, "true")
        # large file child -> worker
        rc, o, e, s = sh(c, "dd if=/dev/urandom of=big1 bs=1M count=256 2>&1 | tail -1; sync; sha256sum big1")
        emit("child_write_256MiB", "ok" if rc == 0 else "fail", e[-300:], secs=round(s, 2), mb_s=round(256 / s, 1))
        t = time.monotonic(); h = hashlib.sha256()
        with open(d / "big1", "rb") as f:
            while (b := f.read(1 << 20)):
                h.update(b)
        s = time.monotonic() - t
        emit("worker_read_256MiB", "ok" if o.split()[-2] == h.hexdigest() else "fail", f"child {o.split()[-2][:12]} worker {h.hexdigest()[:12]}", secs=round(s, 2), mb_s=round(256 / s, 1))
        # large worker -> child
        data = os.urandom(1 << 20)
        t = time.monotonic(); h = hashlib.sha256()
        with open(d / "big2", "wb") as f:
            for i in range(128):
                f.write(data); h.update(data)
        s = time.monotonic() - t
        rc, o, e, s2 = sh(c, "sha256sum big2")
        emit("worker_write_128MiB", "ok" if o.split()[0] == h.hexdigest() else "fail", o[:80] + e[-200:], secs=round(s, 2), mb_s=round(128 / s, 1), child_sha_secs=round(s2, 2))
        # many small files child -> worker
        rc, o, e, s = sh(c, "mkdir -p many && cd many && python3 -c \"\nfor i in range(5000):\n  open(f'f{i:05d}.txt','w').write(str(i)*10)\n\"")
        emit("child_create_5000_small", "ok" if rc == 0 else "fail", e[-300:], secs=round(s, 2), files_s=round(5000 / s))
        t = time.monotonic(); names = os.listdir(d / "many"); bad = 0
        for n in names:
            i = int(n[1:6])
            if (d / "many" / n).read_text() != str(i) * 10:
                bad += 1
        s = time.monotonic() - t
        emit("worker_list_read_5000", "ok" if len(names) == 5000 and bad == 0 else "fail", f"n={len(names)} bad={bad}", secs=round(s, 2), files_s=round(5000 / s))
        # many small worker -> child
        (d / "wmany").mkdir()
        t = time.monotonic()
        for i in range(2000):
            (d / "wmany" / f"g{i}").write_text(str(i))
        s = time.monotonic() - t
        rc, o, e, s2 = sh(c, "ls wmany | wc -l; cat wmany/* | wc -c")
        emit("worker_create_2000_small", "ok" if o.split()[0] == "2000" else "fail", o + e[-200:], secs=round(s, 2), files_s=round(2000 / s), child_scan_secs=round(s2, 2))
        # stat storm (git status / find shaped)
        t = time.monotonic(); n = sum(1 for _ in os.walk(d)); s = time.monotonic() - t
        rc, o, e, s2 = sh(c, "find . | wc -l")
        emit("walk_tree", "ok", f"worker dirs={n} child entries={o.strip()}", worker_secs=round(s, 3), child_secs=round(s2, 3))
        # delete it all from worker; child sees empty
        import shutil
        t = time.monotonic(); shutil.rmtree(d / "many"); s = time.monotonic() - t
        rc, o, e, _ = sh(c, "ls many 2>&1 | head -2")
        emit("worker_rmtree_5000", "ok" if "No such" in o else "fail", o, secs=round(s, 2))
    finally:
        c.terminate()


def t_git():
    c, _ = child(cpu=2, memory=2048)
    try:
        d = D(c)
        rc, o, e, s = sh(c, "git config --global user.email t@t; git config --global user.name t; git config --global init.defaultBranch main; git clone --quiet https://github.com/pallets/click.git click 2>&1; cd click && git log --oneline | wc -l && git status --porcelain | wc -l", timeout=600)
        emit("child_git_clone_in_drive", "ok" if rc == 0 and o.strip().split("\n")[-1] == "0" else "fail", (o + e)[-500:], secs=round(s, 2))
        rc, o, e, s = sh(c, "cd click && git fsck --no-progress 2>&1 | tail -3; echo rc=$?")
        emit("git_fsck_child", "ok" if "error" not in o.lower() else "fail", o[-400:], secs=round(s, 2))
        import subprocess
        def wgit(*a):
            t = time.monotonic()
            r = subprocess.run(["git", "-C", str(d / "click"), *a], capture_output=True, text=True, timeout=300)
            return r, time.monotonic() - t
        r, s = wgit("-c", "safe.directory=*", "status", "--porcelain")
        emit("worker_git_status", "ok" if r.returncode == 0 and r.stdout == "" else "fail", (r.stdout + r.stderr)[-500:], secs=round(s, 2))
        (d / "click/README.md").write_text("changed by worker\n")
        r, s = wgit("-c", "safe.directory=*", "status", "--porcelain")
        emit("worker_git_status_after_edit", "ok" if "README" in r.stdout else "fail", (r.stdout + r.stderr)[-300:], secs=round(s, 2))
        rc, o, e, s = sh(c, "cd click && git diff --stat && git commit -qam 'from child' && git log -1 --format=%s")
        emit("child_commit_after_worker_edit", "ok" if "from child" in o else "fail", (o + e)[-300:], secs=round(s, 2))
        r, s = wgit("-c", "safe.directory=*", "-c", "user.email=w@w", "-c", "user.name=w", "commit", "--allow-empty", "-qm", "from worker")
        rc, o, e, _ = sh(c, "cd click && git log -2 --format=%s && git fsck --no-progress 2>&1 | grep -ci error")
        emit("worker_commit_child_sees", "ok" if o.startswith("from worker\nfrom child") else "fail", (r.stderr + o + e)[-400:])
        r, s = wgit("-c", "safe.directory=*", "gc", "--quiet")
        rc, o, e, _ = sh(c, "cd click && git count-objects -v | head -3 && git fsck --no-progress 2>&1 | grep -ci error")
        emit("worker_git_gc_then_child_fsck", "ok" if r.returncode == 0 and o.strip().endswith("0") else "fail", (r.stderr + o + e)[-400:], secs=round(s, 2))
    finally:
        c.terminate()


def t_sqlite():
    c, _ = child()
    try:
        d = D(c)
        rc, o, e, s = sh(c, "python3 -c \"\nimport sqlite3\ndb=sqlite3.connect('t.db')\ndb.execute('pragma journal_mode=wal')\ndb.execute('create table t(x)')\ndb.executemany('insert into t values(?)',[(i,) for i in range(10000)])\ndb.commit()\nprint(db.execute('select count(*) from t').fetchone())\n\"")
        emit("child_sqlite_wal", "ok" if "10000" in o else "fail", (o + e)[-400:], secs=round(s, 2))
        import sqlite3
        def wread():
            db = sqlite3.connect(str(d / "t.db")); n = db.execute("select count(*) from t").fetchone()[0]; db.close()
            return None if n == 10000 else ("fail", n)
        check("worker_reads_sqlite_after_child", wread)
        def wwrite_rollback():
            db = sqlite3.connect(str(d / "j.db")); db.execute("create table t(x)")
            db.executemany("insert into t values(?)", [(i,) for i in range(5000)]); db.commit(); db.close()
            rc, o, e, _ = sh(c, "python3 -c \"import sqlite3;print(sqlite3.connect('j.db').execute('select count(*) from t').fetchone()[0])\"")
            return None if o.strip() == "5000" else ("fail", o + e)
        check("worker_sqlite_rollback_journal_child_reads", wwrite_rollback)
        def concurrent_writers():
            p = c.exec("python3", "-c", "import sqlite3,time\ndb=sqlite3.connect('c.db',timeout=30)\ndb.execute('create table if not exists t(who,i)')\nfor i in range(300):\n db.execute('insert into t values(?,?)',('c',i)); db.commit()\nprint('ok')", workdir=DRIVE, timeout=180)
            time.sleep(1)
            db = sqlite3.connect(str(d / "c.db"), timeout=30); errs = []
            try:
                db.execute("create table if not exists t(who,i)")
            except Exception as e:  # noqa: BLE001
                errs.append(str(e))
            for i in range(300):
                try:
                    db.execute("insert into t values(?,?)", ("w", i)); db.commit()
                except Exception as e:  # noqa: BLE001
                    errs.append(str(e))
            out = p.stdout.read(); err = p.stderr.read(); p.wait()
            try:
                rows = db.execute("select who,count(*) from t group by who").fetchall()
                ic = db.execute("pragma integrity_check").fetchone()[0]
            except Exception as e:  # noqa: BLE001
                return ("fail", f"after: {e}; worker errors {errs[:3]} child {err[-300:]}")
            ok = dict(rows) == {"c": 300, "w": 300} and ic == "ok"
            return None if ok else ("rough", f"rows={rows} integrity={ic} worker_errs={len(errs)} {errs[:2]} child_err={err[-300:]}")
        check("sqlite_two_machines_write_same_db (locking across machines)", concurrent_writers)
    finally:
        c.terminate()


def t_detached():
    """Child's VM goes idle and stops; worker keeps working; next exec sees edits."""
    c, _ = child(opts={"keep_warm": 1})
    try:
        d = D(c)
        sh(c, "echo boot > boot.txt")
        time.sleep(8)
        t = time.monotonic()
        try:
            (d / "while_off.txt").write_text("off-edit")
            names = os.listdir(d)
            emit("worker_edit_while_child_off", "ok", f"listing {sorted(names)[:8]}", secs=round(time.monotonic() - t, 3))
        except Exception as e:  # noqa: BLE001
            emit("worker_edit_while_child_off", "fail", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 3))
        lat = []
        for i in range(5):
            (d / "while_off.txt").write_text(f"off-{i}")
            time.sleep(6)
            rc, o, e, s = sh(c, "cat while_off.txt")
            lat.append(round(s, 3))
            if o != f"off-{i}":
                emit("child_boot_sees_offline_edit", "fail", f"iter {i}: {o!r} {e}")
                break
        else:
            emit("child_boot_sees_offline_edit x5", "ok", f"exec-with-boot secs {lat}")
        # big offline write
        data = os.urandom(32 << 20)
        t = time.monotonic(); (d / "off32").write_bytes(data); s = time.monotonic() - t
        time.sleep(6)
        rc, o, e, s2 = sh(c, "sha256sum off32")
        emit("offline_32MiB_write_then_boot", "ok" if o.split()[0] == sha(data) else "fail", o[:70] + e[-200:], write_secs=round(s, 2), mb_s=round(32 / s, 1), boot_exec_secs=round(s2, 2))
        # many edits while off then boot
        for i in range(500):
            (d / f"off-{i}").write_text(str(i))
        time.sleep(3)
        rc, o, e, s = sh(c, "ls | grep -c '^off-[0-9]'")
        emit("offline_500_files_then_boot", "ok" if o.strip() == "500" else "fail", o + e[-200:], boot_exec_secs=round(s, 2))
    finally:
        c.terminate()


def t_lifecycle():
    """What the worker sees when the child ends: errors, hangs, stale handles."""
    c, _ = child()
    d = D(c)
    sh(c, "echo a > a.txt")
    f = open(d / "a.txt")
    t = time.monotonic(); c.terminate(); emit("terminate_child", "ok", secs=round(time.monotonic() - t, 3))
    def after():
        try:
            return with_timeout(30, lambda: (d / "a.txt").read_text())
        except TimeoutError as e:
            return e
        except Exception as e:  # noqa: BLE001
            return e
    t = time.monotonic(); r = after(); s = time.monotonic() - t
    if isinstance(r, TimeoutError):
        emit("read_after_child_terminated", "fail", "hung 30s+", secs=round(s, 2))
    elif isinstance(r, Exception):
        emit("read_after_child_terminated", "ok", f"{type(r).__name__}: {r}", secs=round(s, 2))
    else:
        emit("read_after_child_terminated", "rough", f"still readable after terminate: {r!r}", secs=round(s, 2))
    t = time.monotonic()
    try:
        r = with_timeout(30, f.read)
        emit("open_handle_after_terminate", "rough", f"read returned {r!r}", secs=round(time.monotonic() - t, 2))
    except Exception as e:  # noqa: BLE001
        emit("open_handle_after_terminate", "ok" if not isinstance(e, TimeoutError) else "fail", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 2))
    t = time.monotonic()
    try:
        r = with_timeout(30, lambda: (d / "new.txt").write_text("x"))
        emit("write_after_terminate", "rough", "write succeeded on a terminated child's drive", secs=round(time.monotonic() - t, 2))
    except Exception as e:  # noqa: BLE001
        emit("write_after_terminate", "ok" if not isinstance(e, TimeoutError) else "fail", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 2))
    try:
        emit("drives_dir_after_terminate", "ok", f"/.floo-drives lists {os.listdir('/.floo-drives')}")
    except Exception as e:  # noqa: BLE001
        emit("drives_dir_after_terminate", "rough", f"{type(e).__name__}: {e}")
    # nonexistent id
    t = time.monotonic()
    try:
        r = with_timeout(30, lambda: os.listdir("/.floo-drives/sb-doesnotexist"))
        emit("bogus_drive_id", "rough", f"listed {r}", secs=round(time.monotonic() - t, 2))
    except Exception as e:  # noqa: BLE001
        emit("bogus_drive_id", "ok" if not isinstance(e, TimeoutError) else "fail", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 2))
    # delete dir out from under running child process
    c2, _ = child()
    try:
        d2 = D(c2)
        sh(c2, "mkdir -p work/inner && echo 1 > work/inner/f")
        p = c2.exec("sh", "-c", "cd work/inner && sleep 4 && ls -la . 2>&1; pwd; echo x > g 2>&1; echo rc=$?", workdir=DRIVE, timeout=60)
        time.sleep(1.5)
        import shutil
        shutil.rmtree(d2 / "work")
        o = p.stdout.read() + p.stderr.read(); p.wait()
        emit("rmtree_under_running_child_cwd (info)", "ok", o.replace("\n", " | ")[:500])
        rc, o, e, _ = sh(c2, "ls; echo after")
        emit("child_usable_after_cwd_deleted", "ok" if rc == 0 and "work" not in o else "fail", o + e[-200:])
    finally:
        c2.terminate()
    # child times out by itself: what the worker sees
    c3, _ = child(timeout=40)
    d3 = D(c3)
    sh(c3, "echo x > x")
    time.sleep(55)
    t = time.monotonic()
    try:
        r = with_timeout(30, lambda: (d3 / "x").read_text())
        emit("read_after_child_timed_out", "rough", f"still readable {r!r}", secs=round(time.monotonic() - t, 2))
    except Exception as e:  # noqa: BLE001
        emit("read_after_child_timed_out", "ok" if not isinstance(e, TimeoutError) else "fail", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 2))


def t_isolation():
    cs = [child()[0] for _ in range(3)]
    try:
        for i, c in enumerate(cs):
            (D(c) / "me").write_text(str(i))
        out = []
        for i, c in enumerate(cs):
            rc, o, e, _ = sh(c, f"cat me; ls /.floo-drives 2>&1 | head -3; ls /.floo-drives/{cs[(i+1)%3].object_id} 2>&1 | head -2")
            out.append(o.replace("\n", " | "))
            if not o.startswith(str(i)):
                emit("each_child_own_drive", "fail", o); break
        else:
            emit("each_child_own_drive", "ok", out)
        emit("child_cannot_see_sibling_drive (info)", "ok", out)
    finally:
        for c in cs:
            c.terminate()


def t_limits():
    """16 children at once with drives; the 17th; then all terminate."""
    made, errs = [], []
    t = time.monotonic()
    def mk(i):
        try:
            c, s = child(timeout=600)
            made.append((c, s))
        except Exception as e:  # noqa: BLE001
            errs.append(f"{i}: {type(e).__name__}: {e}"[:300])
    ths = [threading.Thread(target=mk, args=(i,)) for i in range(16)]
    [x.start() for x in ths]; [x.join(240) for x in ths]
    s = time.monotonic() - t
    emit("create_16_children_parallel", "ok" if len(made) == 16 else "fail", errs[:4], secs=round(s, 2), made=len(made), create_p50=round(sorted(m[1] for m in made)[len(made)//2], 2) if made else None)
    try:
        t = time.monotonic()
        try:
            c17, s17 = with_timeout(120, child)
            emit("17th_child", "rough", f"17th child created ({c17.object_id}); docs say 16 at once", secs=round(time.monotonic() - t, 2))
            made.append((c17, s17))
        except Exception as e:  # noqa: BLE001
            emit("17th_child", "ok", f"{type(e).__name__}: {e}"[:400], secs=round(time.monotonic() - t, 2))
        # all 16 exec + drive write concurrently
        res = []
        def go(c):
            try:
                (D(c) / "id").write_text(c.object_id)
                rc, o, e, s = sh(c, "cat id")
                res.append((o == c.object_id, s))
            except Exception as e:  # noqa: BLE001
                res.append((False, str(e)[:200]))
        ths = [threading.Thread(target=go, args=(c,)) for c, _ in made]
        [x.start() for x in ths]; [x.join(300) for x in ths]
        good = [r for r in res if r[0] is True]
        emit("all_children_exec_and_drive_at_once", "ok" if len(good) == len(made) else "fail", [r for r in res if r[0] is not True][:4], n=len(made), good=len(good), exec_max=round(max([r[1] for r in good] or [0]), 2))
    finally:
        t = time.monotonic()
        ths = [threading.Thread(target=c.terminate) for c, _ in made]
        [x.start() for x in ths]; [x.join(120) for x in ths]
        emit("terminate_all_children", "ok", secs=round(time.monotonic() - t, 2))
    # after terminate: can we make 16 again right away?
    t = time.monotonic(); again = []
    try:
        for i in range(4):
            again.append(child()[0])
        emit("create_after_terminating_16", "ok", secs=round(time.monotonic() - t, 2))
    except Exception as e:  # noqa: BLE001
        emit("create_after_terminating_16", "fail", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 2))
    finally:
        for c in again:
            c.terminate()


def t_options():
    """Drive options a user may get wrong."""
    for bad in ["/", "/proc/x", "relative", "/tmp", "/root", "/project/src/../../etc", "/home/user/proj", "/dev/shm/x", "/project src"]:
        t = time.monotonic()
        try:
            c = floo.Sandbox.create(app=APP, timeout=120, experimental_options={"drive": bad})
            try:
                rc, o, e, _ = sh(c, "echo hi > f && ls", workdir=None)
                (D(c)).exists()
                emit(f"drive={bad!r}", "ok", f"accepted; exec rc={rc}; worker sees drive: {os.path.exists(D(c))}", secs=round(time.monotonic() - t, 2))
            finally:
                c.terminate()
        except Exception as e:  # noqa: BLE001
            emit(f"drive={bad!r}", "ok", f"refused: {type(e).__name__}: {e}"[:300], secs=round(time.monotonic() - t, 2))
    for name, opts in [("drive+disk_none", {"drive": DRIVE, "disk": "none"}), ("drive+user_app", {"drive": DRIVE, "user": "nobody"})]:
        t = time.monotonic()
        try:
            c = floo.Sandbox.create(app=APP, timeout=120, experimental_options=opts)
            try:
                rc, o, e, _ = sh(c, "id; touch f && ls -ln f")
                emit(name, "ok", f"accepted; rc={rc} {o.strip()} {e[-200:]}; worker stat {os.stat(D(c) / 'f').st_uid if (D(c) / 'f').exists() else 'missing'}", secs=round(time.monotonic() - t, 2))
            finally:
                c.terminate()
        except Exception as e:  # noqa: BLE001
            emit(name, "ok", f"refused: {type(e).__name__}: {e}"[:300], secs=round(time.monotonic() - t, 2))
    # persistent child with drive: pause/resume
    t = time.monotonic()
    try:
        c = floo.Sandbox.create(app=APP, timeout=300, experimental_options={"drive": DRIVE}, _experimental_persistent=True)
        try:
            sh(c, "echo before > p.txt; (sleep 1000 &) ")
            c._experimental_pause()
            (D(c) / "p2.txt").write_text("while paused")
            rc, o, e, s = sh(c, "cat p.txt p2.txt")
            emit("persistent_child_pause_edit_resume", "ok" if o == "before\nwhile paused" else "fail", o + e[-200:], resume_exec_secs=round(s, 2))
        finally:
            c.terminate()
    except Exception as e:  # noqa: BLE001
        emit("persistent_child_pause_edit_resume", "fail", f"{type(e).__name__}: {e}"[:400], secs=round(time.monotonic() - t, 2))
    # snapshot of a child with drive
    t = time.monotonic()
    try:
        c, _ = child()
        try:
            sh(c, "echo snap > s.txt; echo disk > /root/disk.txt")
            img = c.snapshot_filesystem()
            c2 = floo.Sandbox.create(app=APP, image=img, timeout=120, experimental_options={"drive": DRIVE})
            try:
                rc, o, e, _ = sh(c2, "cat s.txt; cat /root/disk.txt")
                emit("snapshot_filesystem_includes_drive (info)", "ok", f"restored sees: {o!r} {e[-200:]}")
            finally:
                c2.terminate()
        finally:
            c.terminate()
    except Exception as e:  # noqa: BLE001
        emit("snapshot_filesystem_includes_drive (info)", "fail", f"{type(e).__name__}: {e}"[:400], secs=round(time.monotonic() - t, 2))


def t_tree_scale():
    """The guest fetches the whole tree at mount. Large trees (node_modules) in the drive."""
    n = int(os.environ.get("TREE_FILES", "60000"))
    c, _ = child(cpu=2, memory=2048, opts={"keep_warm": 2})
    try:
        d = D(c)
        rc, o, e, s = sh(c, f"python3 -c \"\nimport os\nfor j in range({n}//1000):\n  os.makedirs(f'nm/p{{j}}',exist_ok=True)\n  for i in range(1000): open(f'nm/p{{j}}/f{{i}}.js','w').close()\n\"", timeout=1800)
        emit(f"child_create_{n}_files", "ok" if rc == 0 else "fail", e[-300:], secs=round(s, 1), files_s=round(n / s))
        t = time.monotonic(); cnt = sum(len(f) for _, _, f in os.walk(d / "nm")); s = time.monotonic() - t
        emit(f"worker_walk_{n}", "ok" if cnt == n else "fail", f"count {cnt}", secs=round(s, 2))
        time.sleep(10)
        rc, o, e, s = sh(c, "find nm -type f | wc -l")
        emit(f"child_reboot_mount_{n}_then_find", "ok" if o.strip() == str(n) else "fail", o + e[-300:], secs=round(s, 2))
        rc, o, e, s = sh(c, "npm --version >/dev/null 2>&1 && echo has-npm; true")
    finally:
        c.terminate()


def t_npm():
    """A realistic dependency tree inside the drive (the docs say: keep deps outside it)."""
    img = floo.Image.from_registry("node:22-slim")
    c, _ = child(image=img, cpu=2, memory=2048, opts={"drive": "/app"})
    try:
        d = D(c)
        rc, o, e, s = sh(c, "npm init -y >/dev/null && npm install --no-audit --no-fund express@4 typescript@5 lodash 2>&1 | tail -3; find node_modules | wc -l", timeout=900, workdir="/app")
        emit("npm_install_in_drive", "ok" if rc == 0 else "fail", (o + e)[-400:], secs=round(s, 1))
        rc2, o2, e2, s2 = sh(c, "rm -rf /tmp/n && mkdir /tmp/n && cd /tmp/n && npm init -y >/dev/null && npm install --no-audit --no-fund express@4 typescript@5 lodash 2>&1 | tail -1", timeout=900, workdir="/tmp")
        emit("npm_install_on_vm_disk (baseline)", "ok" if rc2 == 0 else "fail", (o2 + e2)[-200:], secs=round(s2, 1), drive_slowdown_x=round(s / max(s2, 0.01), 1))
        t = time.monotonic()
        r = __import__("subprocess").run(["sh", "-c", f"find {d}/node_modules -type f | wc -l"], capture_output=True, text=True)
        emit("worker_find_node_modules", "ok", r.stdout.strip(), secs=round(time.monotonic() - t, 2))
        rc, o, e, s = sh(c, "node -e \"require('express');require('lodash');console.log('ok')\" && npx tsc --version", workdir="/app")
        emit("node_require_from_drive", "ok" if "ok" in o else "fail", (o + e)[-300:], secs=round(s, 2))
    finally:
        c.terminate()


def t_pip():
    c, _ = child(cpu=2, memory=2048)
    try:
        rc, o, e, s = sh(c, "python3 -m venv .venv-in-drive && .venv-in-drive/bin/pip install -q requests rich 2>&1 | tail -2; .venv-in-drive/bin/python -c 'import requests,rich;print(\"ok\")'", timeout=900)
        emit("venv_pip_install_in_drive", "ok" if "ok" in o else "fail", (o + e)[-300:], secs=round(s, 1))
        rc, o, e, s2 = sh(c, "python3 -m venv /tmp/v && /tmp/v/bin/pip install -q requests rich 2>&1 | tail -1", timeout=900)
        emit("venv_pip_install_on_disk (baseline)", "ok", "", secs=round(s2, 1), drive_slowdown_x=round(s / max(s2, 0.01), 1))
    finally:
        c.terminate()


def t_churn():
    """Repeated create/use/terminate of drive children from one worker (leaks, slowdowns)."""
    n = int(os.environ.get("CHURN", "30"))
    times, fails = [], []
    for i in range(n):
        t = time.monotonic()
        try:
            c, ct = child(timeout=120)
            try:
                (D(c) / "x").write_text(str(i))
                rc, o, e, s = sh(c, "cat x")
                if o != str(i):
                    fails.append((i, o, e[-100:]))
            finally:
                c.terminate()
            times.append(round(time.monotonic() - t, 2))
        except Exception as e:  # noqa: BLE001
            fails.append((i, f"{type(e).__name__}: {e}"[:200]))
    try:
        left = os.listdir("/.floo-drives")
    except Exception as e:  # noqa: BLE001
        left = str(e)
    emit(f"churn_{n}_children", "ok" if not fails else "fail", f"fails={fails[:4]} drives_left={left}", first5=times[:5], last5=times[-5:], p50=sorted(times)[len(times)//2] if times else None)


def t_stress_mix():
    """Long mixed workload on 4 children for STRESS_MIN minutes: random ops both sides, verify a model."""
    import random
    mins = float(os.environ.get("STRESS_MIN", "10"))
    cs = [child(timeout=int(mins * 60) + 600, opts={"keep_warm": random.choice([1, 5, 30])})[0] for _ in range(4)]
    stop = time.monotonic() + mins * 60
    errors, ops = [], {"n": 0}
    lock = threading.Lock()
    def run(c, k):
        rnd = random.Random(k); d = D(c); model = {}
        while time.monotonic() < stop and len(errors) < 50:
            op = rnd.random(); name = f"f{rnd.randrange(40)}"
            try:
                if op < 0.3:
                    v = os.urandom(rnd.choice([10, 1000, 100000, 3_000_000])).hex()[: rnd.choice([10, 1000, 100000, 3_000_000])]
                    (d / name).write_text(v); model[name] = sha(v.encode())
                elif op < 0.5:
                    v = f"c{rnd.random()}" * rnd.choice([1, 100, 10000])
                    rc, o, e, _ = sh(c, f"python3 -c \"import sys;open('{name}','w').write(sys.argv[1])\" '{v}'" if len(v) < 60000 else f"python3 -c \"open('{name}','w').write('{v[:20]}'*{len(v)//20})\"")
                    model[name] = sha((v if len(v) < 60000 else v[:20] * (len(v) // 20)).encode()) if rc == 0 else model.get(name)
                    if rc != 0:
                        errors.append((k, "child write", e[-200:]))
                elif op < 0.65:
                    if name in model:
                        got = sha((d / name).read_bytes())
                        if got != model[name]:
                            errors.append((k, "worker read mismatch", name))
                elif op < 0.8:
                    if model:
                        rc, o, e, _ = sh(c, "sha256sum " + " ".join(sorted(model)))
                        for line in o.splitlines():
                            h, f = line.split()
                            if model.get(f) != h:
                                errors.append((k, "child sha mismatch", f))
                elif op < 0.9:
                    if name in model:
                        if rnd.random() < 0.5:
                            os.remove(d / name)
                        else:
                            sh(c, f"rm {name}")
                        model.pop(name)
                else:
                    nm2 = f"f{rnd.randrange(40)}"
                    if name in model and nm2 != name:
                        if rnd.random() < 0.5:
                            os.rename(d / name, d / nm2)
                        else:
                            sh(c, f"mv {name} {nm2}")
                        model[nm2] = model.pop(name)
                    time.sleep(rnd.choice([0, 0, 2, 7]))  # let keep_warm lapse sometimes
                with lock:
                    ops["n"] += 1
            except Exception as e:  # noqa: BLE001
                errors.append((k, type(e).__name__, str(e)[:200]))
                time.sleep(1)
        # final full verify
        rc, o, e, _ = sh(c, "sha256sum f* 2>/dev/null")
        on_child = {l.split()[1]: l.split()[0] for l in o.splitlines()}
        if on_child != model:
            errors.append((k, "final model mismatch", f"child {len(on_child)} model {len(model)} diff {set(on_child.items()) ^ set(model.items())}"[:300]))
    ths = [threading.Thread(target=run, args=(c, k)) for k, c in enumerate(cs)]
    [x.start() for x in ths]; [x.join(mins * 60 + 900) for x in ths]
    for c in cs:
        c.terminate()
    emit(f"mixed_{mins}min_4_children", "ok" if not errors else "fail", errors[:8], ops=ops["n"], errors=len(errors))


def t_hang_hunt():
    """Short-keep_warm and short-lived children: find execs that never return."""
    for kw, ct in [(1, 900), (2, 900), (5, 900), (None, 900), (1, 40), (None, 40)]:
        opts = {} if kw is None else {"keep_warm": kw}
        label = f"keep_warm={kw},timeout={ct}"
        t = time.monotonic()
        try:
            c, s = child(timeout=ct, opts=opts)
        except Exception as e:  # noqa: BLE001
            emit(f"{label}: create", "fail", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 2)); continue
        try:
            lat = []
            for i in range(6):
                try:
                    rc, o, e, s = sh(c, f"echo {i} > n; cat n", timeout=30)
                    lat.append(round(s, 2) if o.strip() == str(i) else f"bad:{o!r}{e[-80:]!r}")
                except Exception as e:  # noqa: BLE001
                    lat.append(f"{type(e).__name__}")
                    if ct == 40 and time.monotonic() - t > 40:
                        break
                time.sleep([0, 3, 8, 0.5, 12, 2][i])
            hung = [x for x in lat if not isinstance(x, float)]
            emit(f"{label}: 6 execs with idle gaps", "ok" if not hung else "fail", f"per-exec {lat}", secs=round(time.monotonic() - t, 1))
        finally:
            try:
                with_timeout(60, c.terminate)
            except Exception as e:  # noqa: BLE001
                emit(f"{label}: terminate", "fail", f"{type(e).__name__}: {e}")


def t_hang_probe():
    """Step by step, every drive call bounded, around a child whose machine has gone idle."""
    def step(name, fn, secs=60):
        t = time.monotonic()
        try:
            r = with_timeout(secs, fn)
            emit(name, "ok", repr(r)[:200], secs=round(time.monotonic() - t, 3))
            return r
        except Exception as e:  # noqa: BLE001
            emit(name, "fail", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 3))
            return None
    for kw in [1, 5, None]:
        opts = {} if kw is None else {"keep_warm": kw}
        c = step(f"kw={kw} create", lambda: floo.Sandbox.create(app=APP, timeout=600, experimental_options={"drive": DRIVE, **opts}))
        if c is None:
            continue
        d = D(c)
        step(f"kw={kw} drive write before exec", lambda: (d / "a").write_text("1"))
        step(f"kw={kw} exec 1", lambda: c.exec("cat", "a", workdir=DRIVE).stdout.read())
        step(f"kw={kw} drive read right after exec", lambda: (d / "a").read_text())
        time.sleep(12)
        step(f"kw={kw} drive listdir after 12s idle", lambda: os.listdir(d))
        step(f"kw={kw} drive write after 12s idle", lambda: (d / "b").write_text("2"))
        step(f"kw={kw} drive read after 12s idle", lambda: (d / "b").read_text())
        step(f"kw={kw} exec 2 after idle", lambda: c.exec("cat", "b", workdir=DRIVE).stdout.read())
        time.sleep(12)
        step(f"kw={kw} filesystem api read after idle", lambda: c.filesystem.read_text(f"{DRIVE}/b"))
        step(f"kw={kw} exec 3 after idle", lambda: c.exec("cat", "b", workdir=DRIVE).stdout.read(), 120)
        step(f"kw={kw} terminate", lambda: c.terminate())
        step(f"kw={kw} drive read after terminate", lambda: (d / "b").read_text())


def t_ticker():
    """Sleeps of growing length inside the worker: each must end on time."""
    t0 = time.time(); late = []
    for s_ in [1, 2, 3, 5, 8, 12, 20]:
        a = time.time(); time.sleep(s_); took = time.time() - a
        if took > s_ + 1.5:
            late.append((s_, round(took, 1)))
    emit(f"sleeps_end_on_time (HEARTBEAT={os.environ.get('HEARTBEAT', '1')})", "ok" if not late else "fail", f"late (asked, took)={late}", secs=round(time.time() - t0, 1))


def t_ticker_conn():
    """Same sleeps while the worker holds an idle TCP connection open."""
    import socket as so
    c = so.create_connection(("example.com", 80), timeout=10)
    t0 = time.time(); late = []
    for s_ in [3, 5, 8]:
        a = time.time(); time.sleep(s_); took = time.time() - a
        if took > s_ + 1.5:
            late.append((s_, round(took, 1)))
    c.close()
    emit("sleeps_with_idle_tcp_open", "ok" if not late else "fail", f"late={late}", secs=round(time.time() - t0, 1))


def t_api_big():
    """sb.filesystem moves big files in 4 MiB parts: into and out of a drive path."""
    c, _ = child()
    try:
        d = D(c)
        sh(c, "true")
        for mb in [6, 20, 64]:
            data = os.urandom(mb << 20)
            t = time.monotonic()
            try:
                c.filesystem.write_bytes(data, f"{DRIVE}/api{mb}.bin"); w = time.monotonic() - t
                got = (d / f"api{mb}.bin").read_bytes()
                emit(f"api_write_{mb}MiB_into_drive", "ok" if got == data else "fail", f"drive reads {len(got)} bytes", secs=round(w, 2))
            except Exception as e:  # noqa: BLE001
                emit(f"api_write_{mb}MiB_into_drive", "fail", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 2))
            (d / f"w{mb}.bin").write_bytes(data)
            t = time.monotonic()
            try:
                got = c.filesystem.read_bytes(f"{DRIVE}/w{mb}.bin")
                emit(f"api_read_{mb}MiB_from_drive", "ok" if got == data else "fail", f"{len(got)} bytes", secs=round(time.monotonic() - t, 2))
            except Exception as e:  # noqa: BLE001
                emit(f"api_read_{mb}MiB_from_drive", "fail", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 2))
    finally:
        c.terminate()


TESTS = {k[2:]: v for k, v in globals().items() if k.startswith("t_")}

if __name__ == "__main__":
    for name in sys.argv[1:]:
        CURRENT["test"] = name
        t = time.monotonic()
        try:
            TESTS[name]()
        except Exception as e:  # noqa: BLE001
            emit("CRASH", "fail", f"{type(e).__name__}: {e} | {traceback.format_exc()[-800:]}")
        emit("END", "ok", secs=round(time.monotonic() - t, 1))
