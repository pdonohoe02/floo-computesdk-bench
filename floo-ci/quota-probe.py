"""Runs inside a sandbox: whether the disk's work and the vCPU's wait on one CPU limit (steal),
and what the disk scheduler and the background write threshold change."""
import os, subprocess, time

now = time.perf_counter
HZ = os.sysconf("SC_CLK_TCK")
stat = lambda: list(map(int, open("/proc/stat").readline().split()[1:9]))
base = "/root/qp"; os.makedirs(base, exist_ok=True)
seq = iter(range(10**6))

def put(path, value):
    try: open(path, "w").write(value)
    except OSError as e: print("cannot set", path, e)

def run(name, cmd, times, rest=0.3):
    ms, d = [], [0] * 8
    for _ in range(times):
        n = next(seq)
        subprocess.run("sync", shell=True); time.sleep(rest)
        a, t = stat(), now()
        subprocess.run(cmd.replace("@", str(n)), shell=True, cwd=base)
        ms.append((now() - t) * 1000)
        d = [x + q - p for x, p, q in zip(d, a, stat())]
        subprocess.run("rm -rf %s/*" % base, shell=True)
    k = 1000 / HZ / times
    print("QUOTA %-44s ms_median=%6.1f all=%s per run: user=%.0f sys=%.0f idle=%.0f iowait=%.0f steal=%.0f" % (
        name, sorted(ms)[times // 2], " ".join("%.0f" % x for x in ms), d[0] * k, (d[2] + d[5] + d[6]) * k, d[3] * k, d[4] * k, d[7] * k), flush=True)

small = "mkdir -p b@ && cd b@ && for i in $(seq 1 100); do f=f$i; head -c 4096 /dev/zero > $f && sync || exit 1; done"
large = "head -c 268435456 /dev/zero > s@ && sync"
sched = "/sys/block/vdc/queue/scheduler"
print("FACT cpus", os.cpu_count(), "hz", HZ, open(sched).read().strip())
for r in range(3):
    for s in ("mq-deadline", "none"):
        put(sched, s)
        run("small files, %s" % s, small, 7)
    run("cpu only (no disk) loop", "for i in $(seq 1 200); do head -c 4096 /dev/zero > /dev/null; done", 5)
put(sched, "none")
for r in range(3):
    for bg in ("10%", "8388608", "33554432"):
        if bg == "10%": put("/proc/sys/vm/dirty_background_ratio", "10")
        else: put("/proc/sys/vm/dirty_background_bytes", bg)
        run("large write, background from %s" % bg, large, 3, 1.5)
    run("large to memory cache only", "head -c 268435456 /dev/zero > s@", 2, 1.5)
