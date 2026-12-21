"""Runs inside a sandbox (guest-probe.mts): where a small-file write and a large write spend
their time, step by step, with what the block devices did in between."""
import ctypes, mmap, os, subprocess, sys, time

libc = ctypes.CDLL(None, use_errno=True)
now = time.perf_counter
DEVS = lambda: {l.split()[2]: list(map(int, l.split()[3:])) for l in open("/proc/diskstats")}

def io(a, b):
    out = []
    for d in b:
        x = [q - p for p, q in zip(a.get(d, [0] * 17), b[d])]
        if any(x[i] for i in (4, 0, 14 if len(x) > 14 else 0)):
            out.append("%s:w=%d,wMB=%.1f,merged=%d,w_ms=%d,r=%d,busy_ms=%d,flush=%d,flush_ms=%d" % (
                d, x[4], x[6] / 2048, x[5], x[7], x[0], x[9], x[15] if len(x) > 15 else -1, x[16] if len(x) > 16 else -1))
    return " ".join(out)

def run(name, fn, n=1):
    os.sync(); time.sleep(0.05)
    a, t = DEVS(), now()
    fn()
    ms = (now() - t) * 1000
    print("TRACE %-34s ms=%8.2f per_op_us=%7.0f %s" % (name, ms, ms * 1000 / n, io(a, DEVS())), flush=True)

def out(cmd):
    return subprocess.run(cmd, shell=True, capture_output=True, text=True).stdout.strip()

print("FACT kernel", out("uname -r"), "cpus", os.cpu_count(), "fs", out("grep -v nodev /proc/filesystems | xargs"))
print("FACT mounts", out("cat /proc/1/mounts | grep -E ' /( |run|scratch)|ext4|xfs|btrfs' | cut -c1-200 | tr '\\n' '|'"))
print("FACT queues", out("for d in /sys/block/vd*; do echo $(basename $d) cache=$(cat $d/queue/write_cache) sched=$(cat $d/queue/scheduler) nr=$(cat $d/queue/nr_requests) max_kb=$(cat $d/queue/max_sectors_kb) segs=$(cat $d/queue/max_segments) size=$(cat $d/size); done | tr '\\n' '|'"))
print("FACT superblocks", out("cat /proc/1/mountinfo | wc -l"), "tracing", os.path.isdir("/sys/kernel/tracing/events"), "limits", out("cat /proc/sys/vm/dirty_background_ratio /proc/sys/vm/dirty_ratio | xargs"))
K = b"\0" * 65536
SZ = int(os.environ.get("SMALL_KB", "4")) * 1024
base = "/root/dp"
os.makedirs(base, exist_ok=True)

def small(d, flush, n=100):
    os.makedirs(d, exist_ok=True)
    def go():
        for i in range(n):
            fd = os.open("%s/f%d" % (d, i), os.O_CREAT | os.O_TRUNC | os.O_WRONLY, 0o644)
            os.write(fd, K[:SZ])
            if flush == "fsync": os.fsync(fd)
            if flush == "fdatasync": os.fdatasync(fd)
            if flush == "syncfs": libc.syncfs(fd)
            os.close(fd)
            if flush == "sync": os.sync()
    return go

for r in range(2):
    run("bench loop (head;sync) x100", lambda: subprocess.run("mkdir -p %s/b%d && cd %s/b%d && for i in $(seq 1 100); do f=f$i; head -c %d /dev/zero > $f && sync || exit 1; done" % (base, r, base, r, SZ), shell=True), 100)
    run("head only x100", lambda: subprocess.run("mkdir -p %s/h%d && cd %s/h%d && for i in $(seq 1 100); do head -c %d /dev/zero > f$i; done" % (base, r, base, r, SZ), shell=True), 100)
    run("sync process, nothing dirty x100", lambda: subprocess.run("for i in $(seq 1 100); do sync; done", shell=True), 100)
    run("sync() call, nothing dirty x100", lambda: [os.sync() for _ in range(100)], 100)
    for f in ("none", "fdatasync", "fsync", "syncfs", "sync"):
        run("new file in-process, %s x100" % f, small("%s/%s%d" % (base, f, r), f), 100)
        run("same files again, %s x100" % f, small("%s/%s%d" % (base, f, r), f), 100)
    if os.path.isdir("/proc/1/root/run/disk"):
        run("ext4 below the overlay, sync x100", small("/proc/1/root/run/disk/dp%d" % r, "sync"), 100)
    run("tmpfs, sync x100", small("/dev/shm/dp%d" % r, "sync"), 100)

# The same ext4 with the device taken out: a loop device over memory, journal and none.
for opts, mopts in (("", "noatime"), ("-O ^has_journal", "noatime"), ("", "noatime,data=writeback"), ("-O fast_commit", "noatime"), ("-m 0 -E lazy_itable_init=1,lazy_journal_init=1 -O ^metadata_csum", "noatime")):
    m = "/mnt/dploop"
    err = out("umount %s 2>/dev/null; rm -f /dev/shm/l.img; truncate -s 200M /dev/shm/l.img; mkfs.ext4 -q -F %s /dev/shm/l.img 2>&1; mkdir -p %s; mount -o loop,%s /dev/shm/l.img %s 2>&1" % (m, opts, m, mopts, m))
    if os.path.ismount(m):
        run("loop ext4 [%s %s] sync x100" % (opts[:22], mopts), small(m + "/a", "sync"), 100)
        run("loop ext4 [%s %s] fsync x100" % (opts[:22], mopts), small(m + "/b", "fsync"), 100)
    else:
        print("loop failed", opts, err[:200])
out("umount /mnt/dploop; rm -f /dev/shm/l.img")

def big(path, mb, how):
    buf = mmap.mmap(-1, 1 << 20); buf.write(b"\0" * (1 << 20))
    fd = os.open(path, os.O_CREAT | os.O_WRONLY | (os.O_DIRECT if how == "direct" else 0), 0o644)
    t = now()
    for _ in range(mb): os.write(fd, buf)
    w = now(); os.fsync(fd); f = now(); os.close(fd)
    print("   write_ms=%.1f fsync_ms=%.1f" % ((w - t) * 1000, (f - w) * 1000))

MB = 256
for r in range(3):
    p = "%s/big%d" % (base, r)
    run("bench 256 MB head;sync", lambda: subprocess.run("head -c %d /dev/zero > %s && sync" % (MB << 20, p + "h"), shell=True))
    run("buffered 256 MB, new file", lambda: big(p, MB, ""))
    run("buffered 256 MB, overwrite", lambda: big(p, MB, ""))
    run("direct 256 MB QD1, overwrite", lambda: big(p, MB, "direct"))
    os.unlink(p)
    run("direct 256 MB QD1, new file", lambda: big(p, MB, "direct"))
    def par(k):
        ps = []
        for j in range(k):
            pid = os.fork()
            if pid == 0:
                buf = mmap.mmap(-1, 1 << 20)
                buf.write(b"\0" * (1 << 20))
                fd = os.open(p, os.O_WRONLY | os.O_DIRECT)
                for i in range(j, MB, k): os.pwrite(fd, buf, i << 20)
                os._exit(0)
            ps.append(pid)
        for q in ps: os.waitpid(q, 0)
    run("direct 256 MB QD4, overwrite", lambda: par(4))
    os.unlink(p); os.unlink(p + "h")
fd = os.open(base + "/lat", os.O_CREAT | os.O_RDWR | os.O_DIRECT, 0o644)
page = mmap.mmap(-1, 4096); page.write(b"x" * 4096)
os.pwrite(fd, page, 0); os.fsync(fd)
run("one 4 KB direct overwrite x500", lambda: [os.pwrite(fd, page, 0) for _ in range(500)], 500)
run("  and fdatasync x500", lambda: [(os.pwrite(fd, page, 0), os.fdatasync(fd)) for _ in range(500)], 500)
run("one 4 KB direct read x500", lambda: [os.preadv(fd, [page], 0) for _ in range(500)], 500)
T = "/sys/kernel/tracing"
out("mount -t tracefs tracefs %s 2>/dev/null" % T)
if os.path.isdir(T + "/events/block"):
    open(T + "/events/block/block_rq_issue/enable", "w").write("1"); open(T + "/events/block/block_rq_complete/enable", "w").write("1")
    open(T + "/trace", "w").write("")
    small(base + "/tr", "sync", 3)()
    open(T + "/events/block/enable", "w").write("0")
    print("BLOCKTRACE three files\n" + "\n".join(l for l in open(T + "/trace").read().split("\n") if "block_rq" in l)[:6000])
else:
    print("no block tracing", out("ls %s | head -3 | xargs" % T))
