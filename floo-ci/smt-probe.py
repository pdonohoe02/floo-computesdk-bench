"""Which way of giving way leaves a customer's work its own physical cores: weight 1 or cpu.idle.

On a machine with 2 threads a core (a GitHub runner: 2 cores). As many "box" threads as cores at
cgroup weight 200, beside "ci" programs that have one core scheduling cookie, as a sandbox host has
them. Prints the box's speed against its speed alone, and how often two of its threads had one core.
"""
import ctypes, hashlib, os, signal, statistics, subprocess, sys, time
from pathlib import Path

ROOT = Path("/sys/fs/cgroup/probe")
libc = ctypes.CDLL(None, use_errno=True)
cpus = os.cpu_count()
core = {c: Path(f"/sys/devices/system/cpu/cpu{c}/topology/thread_siblings_list").read_text().strip() for c in range(cpus)}
CORES = len(set(core.values()))
SECONDS = 3.0
DATA = b"x" * 65536


def cookie(command, pid, scope):
    if libc.prctl(62, *(ctypes.c_ulong(v) for v in (command, pid, scope, 0))):
        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))


def enter(group):
    (ROOT / group / "cgroup.procs").write_text(str(os.getpid()))


def worker(group, nap, out=None):
    pid = os.fork()
    if pid:
        return pid
    enter(group)
    if out is None:
        signal.signal(signal.SIGTERM, signal.SIG_DFL)
        while True:
            hashlib.sha256(DATA).digest()
    end = time.monotonic() + SECONDS
    done = 0
    while (now := time.monotonic()) < end:
        until = now + 0.004
        while time.monotonic() < until:
            hashlib.sha256(DATA).digest()
            done += 1
        if nap:
            time.sleep(nap)
    os.write(out, f"{done}\n".encode())
    os._exit(0)


def ci(count, apart):
    lead = os.fork()
    if not lead:
        os.setpgid(0, 0)
        if apart:
            cookie(1, 0, 0)  # its children have it too
        for _ in range(count):
            worker("ci", 0)
        while True:
            time.sleep(60)
    return lead


def box(nap):
    r, w = os.pipe()
    kids = [worker("box", nap, w) for _ in range(CORES)]
    shared = looks = 0
    end = time.monotonic() + SECONDS - 0.2
    while time.monotonic() < end:
        time.sleep(0.02)
        at = []
        for k in kids:
            f = Path(f"/proc/{k}/stat").read_text().rpartition(")")[2].split()
            if f[0] == "R":
                at.append(core[int(f[36])])
        looks += 1
        shared += len(set(at)) < len(at)
    for k in kids:
        os.waitpid(k, 0)
    os.close(w)
    return sum(map(int, os.fdopen(r).read().split())), 100 * shared / looks


for g in ("", "box", "ci"):
    (ROOT / g).mkdir(exist_ok=True)
    if not g:
        (ROOT / "cgroup.subtree_control").write_text("+cpu")
(ROOT / "box" / "cpu.weight").write_text("200")
print(f"SMT cpus={cpus} cores={CORES} kernel={os.uname().release} {next(l for l in open('/proc/cpuinfo') if 'model name' in l).strip()}")
for nap in (0, 0.001):
    seen = {}
    for _ in range(4):
        for way in ("alone", "weight1", "weight1+apart", "idle", "idle+apart"):
            for count in ((0,) if way == "alone" else (cpus // 2, cpus)):
                (ROOT / "ci/cpu.idle").write_text("1" if way.startswith("idle") else "0")
                if not way.startswith("idle"):
                    (ROOT / "ci/cpu.weight").write_text("1")
                lead = ci(count, way.endswith("apart")) if count else 0
                time.sleep(0.4)
                used = int((ROOT / "ci/cpu.stat").read_text().split()[1])
                speed, shared = box(nap)
                used = int((ROOT / "ci/cpu.stat").read_text().split()[1]) - used
                if count:
                    (ROOT / "ci/cgroup.kill").write_text("1")
                    os.kill(lead, signal.SIGKILL)
                    os.waitpid(lead, 0)
                    time.sleep(0.1)
                seen.setdefault((way, count), []).append((speed, shared, used / 1e6 / SECONDS))
    alone = statistics.mean(s for s, _, _ in seen["alone", 0])
    for (way, count), got in seen.items():
        print(f"SMT nap_ms={nap*1000:g} ci={count} {way:14} box={100*statistics.mean(s for s,_,_ in got)/alone:5.1f}% runs={[round(100*s/alone) for s,_,_ in got]} two_on_a_core={statistics.mean(x for _,x,_ in got):4.0f}% ci_cpus={statistics.mean(c for _,_,c in got):.2f}", flush=True)
