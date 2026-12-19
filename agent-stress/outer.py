# Runs on the GitHub runner against prod. Starts Lite workers that run inner.py tests, and
# tests the agent-worker primitive itself from outside. Prints RESULT lines and a summary.
# Usage: python outer.py PLAN   (PLAN: comma list of "w:<inner test>[+<inner test>]" and "o:<outer test>")
import json, os, sys, threading, time, traceback
from pathlib import Path
import floo_sandbox as floo

SDK = os.environ.get("WORKER_SDK", "0.5.2")
import hashlib as _h
# Each job its own app, so one job's closing sweep never ends another's sandboxes.
APPNAME = os.environ.get("STRESS_APP", "agent-stress") + "-" + _h.sha1((sys.argv[1] if len(sys.argv) > 1 else "").encode()).hexdigest()[:8]
TAG = {"stress": "esud4g"}
APP = floo.App.lookup(APPNAME, create_if_missing=True)
INNER = (Path(__file__).parent / "inner.py").read_text()
RESULTS = []
LOCK = threading.Lock()
_IMAGE = {}


def emit(test, check, status, detail="", **metrics):
    r = {"test": test, "check": check, "status": status, "detail": str(detail)[:1500], "metrics": metrics, "t": time.strftime("%H:%M:%S")}
    with LOCK:
        RESULTS.append(r)
        print("RESULT " + json.dumps(r), flush=True)


def worker_image():
    if "i" not in _IMAGE:
        _IMAGE["i"] = floo.Image.debian_slim().apt_install("git").pip_install(f"floo-sandbox=={SDK}")
    return _IMAGE["i"]


def run_worker(tests, timeout=3600, env=None):
    name = "+".join(tests)
    t = time.monotonic()
    try:
        w = floo.Sandbox.create("python3", "-c", INNER, *tests, app=APP, image=worker_image(), timeout=timeout,
                                tags=TAG, env={"STRESS_APP": APPNAME, "PYTHONUNBUFFERED": "1", **(env or {}),
                                     **{k: os.environ[k] for k in ("HEARTBEAT", "TREE_FILES", "CHURN", "STRESS_MIN") if k in os.environ}},
                                experimental_options={"disk": "none"})
    except Exception as e:  # noqa: BLE001
        emit(name, "worker_create", "fail", f"{type(e).__name__}: {e}")
        return
    emit(name, "worker_create", "ok", w.object_id, secs=round(time.monotonic() - t, 2))
    out_lines = []
    def lines_of(stream):
        buf = ""
        for chunk in stream:
            buf += chunk
            while "\n" in buf:
                line, buf = buf.split("\n", 1)
                yield line + "\n"
        if buf:
            yield buf
    def pump():
        try:
            for line in lines_of(w.stdout):
                out_lines.append(line)
                if line.startswith("RESULT "):
                    try:
                        r = json.loads(line[7:])
                        with LOCK:
                            RESULTS.append(r)
                        print(line.rstrip(), flush=True)
                    except ValueError:
                        print("BADLINE", line[:300], flush=True)
                else:
                    print(f"[{name}] {line.rstrip()[:400]}", flush=True)
        except Exception as e:  # noqa: BLE001
            emit(name, "stdout_stream", "fail", f"{type(e).__name__}: {e}")
    th = threading.Thread(target=pump, daemon=True); th.start()
    try:
        w.wait(raise_on_termination=False)
    except Exception as e:  # noqa: BLE001
        emit(name, "worker_wait", "fail", f"{type(e).__name__}: {e}")
    th.join(60)
    err = ""
    try:
        err = w.stderr.read()
    except Exception as e:  # noqa: BLE001
        err = f"(stderr read failed: {e})"
    rc = w.returncode
    ended = any('"check": "END"' in l for l in out_lines)
    emit(name, "worker_exit", "ok" if rc == 0 and ended else "fail", f"rc={rc} stderr_tail={err[-1200:]}", secs=round(time.monotonic() - t, 1))


# ---------------------------------------------------------------- outer tests: the primitive

def o_worker_basics():
    T = "worker_basics"
    t = time.monotonic()
    w = floo.Sandbox.create("sh", "-c", "echo out; echo err >&2; head -c 5000000 /dev/zero | tr '\\0' 'a'; echo; exit 7",
                            app=APP, timeout=120, tags=TAG, experimental_options={"disk": "none"})
    out = w.stdout.read(); err = w.stderr.read(); w.wait(raise_on_termination=False)
    emit(T, "stdout_stderr_rc_5MB", "ok" if out.startswith("out\n") and len(out) >= 5_000_000 and err == "err\n" and w.returncode == 7 else "fail",
         f"len(out)={len(out)} err={err!r} rc={w.returncode}", secs=round(time.monotonic() - t, 2))
    # stdin round trip + standby wake latency
    w = floo.Sandbox.create("python3", "-u", "-c", "import sys\nfor l in sys.stdin:\n print('echo:'+l.strip(), flush=True)",
                            app=APP, timeout=600, tags=TAG, experimental_options={"disk": "none"})
    try:
        lat = []
        it = iter(w.stdout); buf = ""
        for gap in [0, 0, 1, 5, 20, 60, 130]:
            time.sleep(gap)
            t = time.monotonic(); w.stdin.write(f"hi{gap}\n"); w.stdin.drain()
            while "\n" not in buf:
                buf += next(it)
            line, buf = buf.split("\n", 1)
            lat.append((gap, round(time.monotonic() - t, 3), line.strip()))
        bad = [x for x in lat if x[2] != f"echo:hi{x[0]}"]
        emit(T, "stdin_echo_after_idle_gaps", "ok" if not bad else "fail", lat)
        w.stdin.write_eof(); w.stdin.drain()
        w.wait(raise_on_termination=False)
        emit(T, "stdin_eof_ends_worker", "ok" if w.returncode == 0 else "fail", f"rc={w.returncode}")
    finally:
        w.terminate()
    # exec into a diskless worker
    w = floo.Sandbox.create("sleep", "300", app=APP, timeout=120, tags=TAG, experimental_options={"disk": "none"})
    try:
        t = time.monotonic()
        p = w.exec("sh", "-c", "ls / | head; df -h / | tail -1; echo hi > /tmp/x && cat /tmp/x")
        o = p.stdout.read(); e = p.stderr.read(); rc = p.wait()
        emit(T, "exec_into_diskless_worker", "ok" if rc == 0 else "rough", (o + e)[-500:], secs=round(time.monotonic() - t, 2))
        t = time.monotonic()
        try:
            w.filesystem.write_text("hello", "/tmp/fsapi.txt")
            got = w.filesystem.read_text("/tmp/fsapi.txt")
            emit(T, "filesystem_api_on_worker", "ok" if got == "hello" else "fail", got, secs=round(time.monotonic() - t, 2))
        except Exception as e:  # noqa: BLE001
            emit(T, "filesystem_api_on_worker", "rough", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 2))
    finally:
        w.terminate()
    # timeout enforcement
    t = time.monotonic()
    w = floo.Sandbox.create("sleep", "600", app=APP, timeout=30, tags=TAG, experimental_options={"disk": "none"})
    try:
        w.wait()
        emit(T, "worker_timeout_30s", "fail", "wait returned without timeout error", secs=round(time.monotonic() - t, 1))
    except Exception as e:  # noqa: BLE001
        s = time.monotonic() - t
        emit(T, "worker_timeout_30s", "ok" if 25 < s < 60 else "rough", f"{type(e).__name__}: {e}", secs=round(s, 1))
    # terminate wait returns
    w = floo.Sandbox.create("sleep", "600", app=APP, timeout=120, tags=TAG, experimental_options={"disk": "none"})
    t = time.monotonic(); rc = w.terminate(wait=True)
    emit(T, "terminate_wait", "ok", f"rc={rc} poll={w.poll()}", secs=round(time.monotonic() - t, 2))


def o_output():
    """How much of a worker's / an exec's output arrives, stdout and stderr read at once."""
    T = "output"
    def both(proc):
        got = {}
        def rd(k, st):
            try:
                got[k] = st.read()
            except Exception as e:  # noqa: BLE001
                got[k] = f"<{type(e).__name__}: {e}>"
        ths = [threading.Thread(target=rd, args=("o", proc.stdout)), threading.Thread(target=rd, args=("e", proc.stderr))]
        [x.start() for x in ths]; [x.join(300) for x in ths]
        return got.get("o", ""), got.get("e", "")
    for mb in [1, 4, 5, 10, 20]:
        n = mb * 1_000_000
        cmd = f"echo start-err >&2; head -c {n} /dev/zero | tr '\\0' 'a'; echo; echo end-err >&2; exit 7"
        t = time.monotonic()
        w = floo.Sandbox.create("sh", "-c", cmd, app=APP, timeout=180, tags=TAG, experimental_options={"disk": "none"})
        o, e = both(w); w.wait(raise_on_termination=False)
        ok = len(o) == n + 1 and e == "start-err\nend-err\n" and w.returncode == 7
        emit(T, f"worker_own_cmd_{mb}MB", "ok" if ok else "fail", f"stdout {len(o)}/{n+1} stderr={e[:80]!r} rc={w.returncode}", secs=round(time.monotonic() - t, 2))
    # read only after it finished
    w = floo.Sandbox.create("sh", "-c", "echo start-err >&2; head -c 3000000 /dev/zero | tr '\\0' 'a'; echo end-err >&2", app=APP, timeout=180, tags=TAG, experimental_options={"disk": "none"})
    w.wait(raise_on_termination=False); time.sleep(2)
    o, e = both(w)
    emit(T, "worker_3MB_read_after_exit", "ok" if len(o) == 3_000_000 and "end-err" in e else "fail", f"stdout {len(o)} stderr={e[:80]!r}")
    c = floo.Sandbox.create(app=APP, timeout=300, tags=TAG)
    try:
        for mb in [5, 20]:
            n = mb * 1_000_000
            t = time.monotonic()
            p = c.exec("sh", "-c", f"echo start-err >&2; head -c {n} /dev/zero | tr '\\0' 'a'; echo end-err >&2; exit 5")
            o, e = both(p); rc = p.wait()
            emit(T, f"exec_{mb}MB", "ok" if len(o) == n and e == "start-err\nend-err\n" and rc == 5 else "fail", f"stdout {len(o)}/{n} stderr={e[:80]!r} rc={rc}", secs=round(time.monotonic() - t, 2))
        p = c.exec("sh", "-c", "head -c 3000000 /dev/zero | tr '\\0' 'b'; echo end-err >&2")
        rc = p.wait(); time.sleep(1)
        o, e = both(p)
        emit(T, "exec_3MB_read_after_exit", "ok" if len(o) == 3_000_000 and "end-err" in e else "rough", f"stdout {len(o)} stderr={e[:80]!r} (docs: output past 1 MiB waits in the machine)")
    finally:
        c.terminate()


TICKER = """
import time, sys
t0 = time.time()
for i, s in enumerate([1, 2, 3, 5, 8, 12, 20, 30]):
    print(f"tick {i} slept_before={s} at={time.time() - t0:.2f}", flush=True)
    time.sleep(s)
print(f"done at={time.time() - t0:.2f}", flush=True)
"""


def o_standby():
    """A worker that only sleeps (a timer, no call or connection): does it ever wake?"""
    T = "standby"
    for label, opts in [("default", {"disk": "none"}), ("standby=False", {"disk": "none", "standby": False}), ("with_disk", {})]:
        try:
            w = floo.Sandbox.create("python3", "-c", TICKER, app=APP, timeout=400, tags=TAG, experimental_options=opts)
        except Exception as e:  # noqa: BLE001
            emit(T, f"{label}: create", "fail", f"{type(e).__name__}: {e}"); continue
        lines = []; t0 = time.monotonic()
        def pump():
            buf = ""
            for ch in w.stdout:
                buf += ch
                while "\n" in buf:
                    l, buf = buf.split("\n", 1); lines.append((round(time.monotonic() - t0, 1), l))
        th = threading.Thread(target=pump, daemon=True); th.start()
        th.join(110)
        before = list(lines)
        done = any("done" in l for _, l in lines)
        if not done:
            t = time.monotonic()
            try:
                p = w.exec("true"); p.wait(); poke = f"exec into worker took {time.monotonic() - t:.2f}s"
            except Exception as e:  # noqa: BLE001
                poke = f"exec into worker failed: {type(e).__name__}: {e}"
            th.join(60)
        emit(T, f"{label}: sleeping worker wakes on its own timer", "ok" if done else "fail",
             f"lines in first 110s (secs seen, line)={before}; " + ("" if done else f"then {poke}; after poke: {lines[len(before):]}"))
        w.terminate()


def o_output_shape():
    """Which part of a worker's long stdout survives: head, tail, or holes."""
    T = "output_shape"
    w = floo.Sandbox.create("python3", "-c", "import sys\nfor i in range(1000000): sys.stdout.write(f'{i:09d}\\n')", app=APP, timeout=180, tags=TAG, experimental_options={"disk": "none"})
    o = w.stdout.read(); w.wait(raise_on_termination=False)
    nums = [int(x) for x in o.split()]
    holes = [(a, b) for a, b in zip(nums, nums[1:]) if b != a + 1]
    emit(T, "worker_10MB_numbered_lines", "ok" if len(nums) == 1000000 else "fail", f"got {len(nums)} lines, first={nums[:1]} last={nums[-1:]} gaps={holes[:5]} ngaps={len(holes)}")
    # slow reader: start reading 10 s late
    w = floo.Sandbox.create("python3", "-c", "import sys\nfor i in range(1000000): sys.stdout.write(f'{i:09d}\\n')", app=APP, timeout=180, tags=TAG, experimental_options={"disk": "none"})
    time.sleep(10)
    o = w.stdout.read(); w.wait(raise_on_termination=False)
    nums = [int(x) for x in o.split()]
    holes = [(a, b) for a, b in zip(nums, nums[1:]) if b != a + 1]
    emit(T, "worker_10MB_read_late", "ok" if len(nums) == 1000000 else "fail", f"got {len(nums)} lines, first={nums[:1]} last={nums[-1:]} gaps={holes[:5]}")


SDK041 = r"""
from pathlib import Path
import floo_sandbox as floo, os
child = floo.Sandbox.create(app=floo.App.lookup(os.environ['STRESS_APP']), timeout=300, experimental_options={"drive": "/project/src"})
try:
    shared = Path("/.floo-drives") / child.object_id
    (shared / "test.py").write_text("from pathlib import Path\nassert sum([2, 3]) == 5\nPath('result.txt').write_text('passed')\n")
    test = child.exec("python3", "test.py", workdir="/project/src")
    if test.wait() != 0:
        raise RuntimeError(test.stderr.read())
    print((shared / "result.txt").read_text())
finally:
    child.terminate()
"""


def o_docs_example_pinned_sdk():
    """The docs' worker example pins floo-sandbox==0.4.1 in the worker image."""
    T = "docs_example"
    for v in ["0.4.1", "0.5.2"]:
        t = time.monotonic()
        try:
            w = floo.Sandbox.create("python3", "-c", SDK041, app=APP, image=floo.Image.debian_slim().pip_install(f"floo-sandbox=={v}"),
                                    timeout=600, tags=TAG, env={"STRESS_APP": APPNAME}, experimental_options={"disk": "none"})
            w.wait(raise_on_termination=False)
            o = w.stdout.read().strip(); e = w.stderr.read()
            emit(T, f"docs_worker_example_sdk_{v}", "ok" if o == "passed" else "fail", f"rc={w.returncode} out={o!r} err={e[-500:]}", secs=round(time.monotonic() - t, 1))
        except Exception as e:  # noqa: BLE001
            emit(T, f"docs_worker_example_sdk_{v}", "fail", f"{type(e).__name__}: {e}", secs=round(time.monotonic() - t, 1))


RESTART_KIDS = """
import floo_sandbox as floo, os, time, sys
from pathlib import Path
app = floo.App.lookup(os.environ['STRESS_APP'])
marker = Path('/tmp/run')
n = int(marker.read_text()) + 1 if marker.exists() else 1
marker.write_text(str(n))
print('RUN', n, 'drives', sorted(os.listdir('/.floo-drives')) if os.path.exists('/.floo-drives') else None, flush=True)
c = floo.Sandbox.create(app=app, timeout=300, experimental_options={'drive': '/project/src'})
c.exec('true').wait()
(Path('/.floo-drives') / c.object_id / 'x').write_text(str(n))
print('CHILD', c.object_id, flush=True)
if n < 3:
    sys.exit(1)
time.sleep(1)
"""


def o_restart_children():
    """restart=always worker: what happens to its children and its /tmp across a restart."""
    T = "restart_children"
    w = floo.Sandbox.create("python3", "-c", RESTART_KIDS, app=APP, image=worker_image(), timeout=180, tags=TAG,
                            env={"STRESS_APP": APPNAME}, experimental_options={"disk": "none", "restart": "always"})
    lines = []
    def pump():
        buf = ""
        for ch in w.stdout:
            buf += ch
            while "\n" in buf:
                l, buf = buf.split("\n", 1); lines.append(l)
    th = threading.Thread(target=pump, daemon=True); th.start(); th.join(60)
    kids = [l.split()[1] for l in lines if l.startswith("CHILD")]
    states = []
    for k in kids:
        try:
            states.append((k[-6:], floo.Sandbox.from_id(k).poll()))
        except Exception as e:  # noqa: BLE001
            states.append((k[-6:], f"{type(e).__name__}"))
    emit(T, "children_across_restarts (info)", "ok", f"lines={lines[:8]} child states={states} err={w.stderr.read()[-300:] if w.poll() is not None else ''}")
    w.terminate()
    for k in kids:
        try:
            floo.Sandbox.from_id(k).terminate()
        except Exception:  # noqa: BLE001
            pass


def o_restart():
    T = "restart_always"
    w = floo.Sandbox.create("sh", "-c", "date +%s.%N; sleep 2; exit 3", app=APP, timeout=120, tags=TAG,
                            experimental_options={"disk": "none", "restart": "always"})
    try:
        lines = []
        def pump():
            for l in w.stdout:
                lines.append(l.strip())
        th = threading.Thread(target=pump, daemon=True); th.start()
        time.sleep(45)
        starts = [float(x) for x in lines if x.replace(".", "").isdigit()]
        gaps = [round(b - a, 2) for a, b in zip(starts, starts[1:])]
        emit(T, "restarts_in_45s", "ok" if len(starts) >= 5 else "rough", f"starts={len(starts)} gaps={gaps}", poll=w.poll())
    finally:
        w.terminate()
    # crash with uncaught exception repeatedly: does it back off?
    w = floo.Sandbox.create("python3", "-c", "import time;print(time.time(),flush=True);raise SystemExit(1)", app=APP, timeout=120, tags=TAG,
                            experimental_options={"disk": "none", "restart": "always"})
    try:
        lines = []
        def pump():
            for l in w.stdout:
                lines.append(l.strip())
        th = threading.Thread(target=pump, daemon=True); th.start()
        time.sleep(30)
        emit(T, "crashloop_30s (info)", "ok", f"starts={len(lines)} first={lines[:3]} last={lines[-2:]}")
    finally:
        w.terminate()


CHILD_SCRIPT = """
import floo_sandbox as floo, sys, time, os
app = floo.App.lookup(os.environ['STRESS_APP'])
cs = [floo.Sandbox.create(app=app, timeout=600, experimental_options={'drive': '/project/src'}) for _ in range(2)]
for c in cs:
    c.exec('true').wait()
    print('CHILD', c.object_id, flush=True)
mode = sys.argv[1]
if mode == 'exit':
    print('EXITING', flush=True)
    sys.exit(0)
if mode == 'crash':
    os.kill(os.getpid(), 9)
time.sleep(600)
"""


def o_orphans():
    """What happens to children when their worker exits, crashes, or is terminated."""
    T = "orphans"
    for mode in ["exit", "crash", "terminate"]:
        w = floo.Sandbox.create("python3", "-c", CHILD_SCRIPT, mode, app=APP, image=worker_image(), timeout=600, tags=TAG,
                                env={"STRESS_APP": APPNAME}, experimental_options={"disk": "none"})
        kids = []
        it = iter(w.stdout)
        t0 = time.monotonic()
        try:
            for l in it:
                if l.startswith("CHILD"):
                    kids.append(l.split()[1])
                if len(kids) == 2:
                    break
        except Exception as e:  # noqa: BLE001
            emit(T, f"{mode}: read children", "fail", f"{type(e).__name__}: {e}")
        if mode == "terminate":
            w.terminate()
        else:
            w.wait(raise_on_termination=False)
        t_end = time.monotonic()
        states = []
        for k in kids:
            try:
                c = floo.Sandbox.from_id(k)
                deadline = time.monotonic() + 60
                while c.poll() is None and time.monotonic() < deadline:
                    time.sleep(2)
                states.append((k[-6:], c.poll(), round(time.monotonic() - t_end, 1)))
                if c.poll() is None:
                    c.terminate()
            except Exception as e:  # noqa: BLE001
                states.append((k[-6:], f"{type(e).__name__}: {str(e)[:120]}"))
        alive = [s for s in states if len(s) == 3 and s[1] is None]
        emit(T, f"children_after_worker_{mode}", "ok" if kids and not alive else ("rough" if alive else "fail"),
             f"worker rc={w.returncode} children (id, exit, secs after worker end)={states}; stderr={w.stderr.read()[-300:]}")


def o_drive_outside_worker():
    """A drive child made from outside (not from a worker); and a disk-backed worker touching /.floo-drives."""
    T = "drive_outside"
    t = time.monotonic()
    try:
        c = floo.Sandbox.create(app=APP, timeout=300, tags=TAG, experimental_options={"drive": "/project/src"})
        try:
            p = c.exec("sh", "-c", "echo hi > f && cat f && mount | grep -i project", workdir="/project/src")
            o = p.stdout.read(); e = p.stderr.read(); rc = p.wait()
            emit(T, "drive_sandbox_from_api", "ok" if rc == 0 else "fail", (o + e)[-400:], secs=round(time.monotonic() - t, 2))
            c.filesystem.write_text("api", "/project/src/api.txt")
            p = c.exec("cat", "/project/src/api.txt"); o = p.stdout.read(); p.wait()
            emit(T, "filesystem_api_write_into_drive_then_exec", "ok" if o == "api" else "fail", repr(o))
            time.sleep(8)
            c.filesystem.write_text("api2", "/project/src/api2.txt")
            got = c.filesystem.read_text("/project/src/f")
            p = c.exec("cat", "/project/src/api2.txt"); o = p.stdout.read(); p.wait()
            emit(T, "filesystem_api_while_vm_off", "ok" if o == "api2" and got == "hi\n" else "fail", f"exec saw {o!r}, read {got!r}")
        finally:
            c.terminate()
    except Exception as e:  # noqa: BLE001
        emit(T, "drive_sandbox_from_api", "fail", f"{type(e).__name__}: {e} {traceback.format_exc()[-300:]}")
    script = """
import floo_sandbox as floo, os
c = floo.Sandbox.create(app=floo.App.lookup(os.environ['STRESS_APP']), timeout=120, experimental_options={'drive': '/project/src'})
c.exec('true').wait()
p = '/.floo-drives/' + c.object_id
try:
    open(p + '/x', 'w').write('x'); print('WROTE')
except Exception as e:
    print('ERR', type(e).__name__, e)
c.terminate()
"""
    for label, opts in [("worker_with_disk", {}), ("worker_with_volume (skipped)", None)]:
        if opts is None:
            continue
        t = time.monotonic()
        w = floo.Sandbox.create("python3", "-c", script, app=APP, image=worker_image(), timeout=300, tags=TAG,
                                env={"STRESS_APP": APPNAME}, experimental_options=opts or None)
        o = w.stdout.read(); e = w.stderr.read(); w.wait(raise_on_termination=False)
        emit(T, f"{label}_touches_floo_drives (info)", "ok", (o + e)[-500:], secs=round(time.monotonic() - t, 2))


def o_listing():
    T = "listing"
    try:
        items = list(floo.Sandbox.list(app_id=APP.app_id))
        emit(T, "list_app_sandboxes (info)", "ok", f"{len(items)} live in app")
    except Exception as e:  # noqa: BLE001
        emit(T, "list_app_sandboxes (info)", "fail", f"{type(e).__name__}: {e}")


def sweep():
    n = 0
    try:
        for s in floo.Sandbox.list(app_id=APP.app_id):
            try:
                s.terminate(); n += 1
            except Exception as e:  # noqa: BLE001
                print("sweep terminate failed", s.object_id, e)
    except Exception as e:  # noqa: BLE001
        print("sweep list failed", e)
    print(f"SWEEP terminated {n} left in app {APPNAME}", flush=True)
    return n


if __name__ == "__main__":
    plan = sys.argv[1].split(",")
    par = int(os.environ.get("PARALLEL", "3"))
    sem = threading.Semaphore(par)
    ths = []
    t0 = time.monotonic()
    for item in plan:
        kind, _, what = item.partition(":")
        def job(kind=kind, what=what):
            with sem:
                try:
                    if kind == "s":
                        for x in floo.Sandbox.list(app_id=floo.App.lookup(what).app_id):
                            x.terminate(); print("SWEPT", what, x.object_id, flush=True)
                    elif kind == "w":
                        run_worker(what.split("+"), timeout=int(os.environ.get("WORKER_TIMEOUT", "3600")))
                    else:
                        globals()["o_" + what]()
                except Exception as e:  # noqa: BLE001
                    emit(what, "CRASH", "fail", f"{type(e).__name__}: {e} {traceback.format_exc()[-800:]}")
        th = threading.Thread(target=job); th.start(); ths.append(th)
        time.sleep(2)
    for th in ths:
        th.join()
    left = sweep()
    Path("results").mkdir(exist_ok=True)
    out = Path("results") / f"results-{int(time.time())}.json"
    out.write_text(json.dumps(RESULTS, indent=1))
    bad = [r for r in RESULTS if r["status"] != "ok"]
    print(f"\n==== SUMMARY {len(RESULTS)} checks, {len(bad)} not ok, {round(time.monotonic() - t0)}s, swept {left} ====")
    for r in bad:
        print(f"{r['status'].upper():5} {r['test']} :: {r['check']} :: {r['detail'][:600]}")
