# Runs inside a floo sandbox (volume-probe.mts): what each part of the volumes bench costs.
import ctypes, glob, hashlib, mmap, os, statistics as st, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
MIB = 1 << 20
os.environ.pop("LC_CTYPE", None)  # python sets it for its children, who then load a locale: the bench has none
libc = ctypes.CDLL(None)
def ms(f, *a):
    s = time.perf_counter(); f(*a); return round((time.perf_counter() - s) * 1000, 2)
def sh(c): return ms(lambda: subprocess.run(["sh", "-c", c], check=True, stdout=subprocess.DEVNULL))
def med(f, n=20): return round(st.median(f() for _ in range(n)), 3)
def drop():
    try: open("/proc/sys/vm/drop_caches", "w").write("3")
    except OSError as e: print("drop_caches", e)
def write(p, size, block, sync):
    data = bytes(block); fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC)
    for _ in range(size // block): os.write(fd, data)
    if sync: os.fsync(fd)
    os.close(fd)
def small(d, sync):
    os.makedirs(d, exist_ok=True); data = bytes(65536)
    for i in range(100):
        fd = os.open(f"{d}/p{i}", os.O_WRONLY | os.O_CREAT | os.O_TRUNC); os.write(fd, data)
        if sync == "fsync": os.fsync(fd)
        os.close(fd)
        if sync == "sync": os.sync()
LOOP = "mkdir -p {d} && cd {d} && for i in $(seq 1 100); do head -c 65536 /dev/zero > f$i && {s} || exit 1; done"
def facts():
    print("uname", os.uname().release, os.uname().version, "cpus", os.cpu_count())
    print("mounts\n" + "".join(l for l in open("/proc/mounts") if l.split()[2] in ("ext4", "overlay", "fuse.gcsfuse", "tmpfs", "fuse")))
    print("thp", open("/sys/kernel/mm/transparent_hugepage/enabled").read().strip(), "dirty", open("/proc/sys/vm/dirty_ratio").read().strip(), open("/proc/sys/vm/dirty_background_ratio").read().strip())
    print("mem", " ".join(l.strip() for l in open("/proc/meminfo") if l.startswith(("MemTotal", "MemFree", "Cached"))))
    print("tools", {t: subprocess.run(["sh", "-c", f"command -v {t}"], capture_output=True, text=True).stdout.strip() for t in ("sh", "head", "sync", "fsync", "sha256sum", "strace", "perf")})
def writes(root, tag):
    d = f"{root}/w"; os.makedirs(d, exist_ok=True)
    for r in range(3):
        p = f"{d}/big{r}"
        a = sh(f"head -c {256 * MIB} /dev/zero > {p}"); b = ms(os.sync)
        print(f"{tag} write256 head {a} then sync {b}"); 
        c = ms(write, p, 256 * MIB, MIB, False); e = ms(os.sync)
        print(f"{tag} rewrite256 1MiB blocks {c} then sync {e}")
        print(f"{tag} read256 warm {sh(f'cat {p} > /dev/null')}")
        os.unlink(p); os.sync()
    print(f"{tag} fork+exec true {med(lambda: ms(lambda: subprocess.run(['/bin/true'])))} (python's), sync alone {med(lambda: ms(os.sync))}")
    print(f"{tag} loop of 100: true;true {sh('for i in $(seq 100); do /bin/true; /bin/true; done')} head only {sh(LOOP.format(d=d + '/a', s=':'))} head+sync {sh(LOOP.format(d=d + '/b', s='sync'))} sync only {sh('for i in $(seq 100); do sync; done')} cat small {sh('for i in $(seq 100); do head -c 65536 /dev/zero > /dev/null; done')}")
    for s in ("none", "fsync", "sync"): print(f"{tag} python 100x64K {s} {ms(small, f'{d}/{s}', s)}")
def fill(root):
    d = f"{root}/bench"; os.makedirs(f"{d}/small", exist_ok=True)
    sh(f"echo -n marker > {d}/marker.txt; head -c {256 * MIB} /dev/zero > {d}/seq.bin && sync")
    sh(LOOP.format(d=f"{d}/small", s="sync"))
def read(p):
    n = 0
    with open(p, "rb", buffering=0) as f:
        while b := f.read(MIB): n += len(b)
    return n
def verify(root, how):
    d = f"{root}/bench"
    print(f"verify[{how}] marker {sh(f'cat {d}/marker.txt')}")
    if how == "bench":
        print(f"verify[bench] sha seq.bin {sh(f'sha256sum {d}/seq.bin')}")
        print(f"verify[bench] sha small {sh(f'sha256sum {d}/small/*')}")
        print(f"verify[bench] again seq {sh(f'sha256sum {d}/seq.bin')} small {sh(f'sha256sum {d}/small/*')}")
    if how == "parallel":
        names = []; print(f"verify[parallel] listdir {ms(lambda: names.extend(sorted(os.listdir(d + '/small'))))}")
        first = [ms(read, f"{d}/small/{n}") for n in names[:10]]
        print(f"verify[parallel] ten one by one {first}")
        with ThreadPoolExecutor(16) as p: print(f"verify[parallel] 90 by 16 {ms(lambda: list(p.map(read, [f'{d}/small/{n}' for n in names[10:]])))}")
        print(f"verify[parallel] cat seq.bin {sh(f'cat {d}/seq.bin > /dev/null')} then sha {sh(f'sha256sum {d}/seq.bin')}")
    if how == "ranges":
        fd = os.open(f"{d}/seq.bin", os.O_RDONLY)
        def part(i):
            o = i * 16 * MIB
            for k in range(16): os.pread(fd, MIB, o + k * MIB)
        with ThreadPoolExecutor(8) as p: print(f"verify[ranges] seq.bin 16 parts by 8 {ms(lambda: list(p.map(part, range(16))))}")
    print("mem", " ".join(l.strip() for l in open("/proc/meminfo") if l.startswith(("MemFree", "Cached"))))
def out(c): 
    r = subprocess.run(["sh", "-c", c], capture_output=True, text=True); return (r.stdout + r.stderr).strip()
def starts():
    print("LANG etc", {k: v for k, v in os.environ.items() if k == "LANG" or k.startswith("LC_")}, out("grep -m1 'model name' /proc/cpuinfo; ldd --version | head -1; grep -c ld-linux /proc/mounts; cat /sys/kernel/security/lsm; cat /proc/sys/kernel/randomize_va_space"))
    print(out("grep . /sys/devices/system/cpu/vulnerabilities/* | grep -v 'Not affected' | sed 's/.*vulnerabilities.//'"))
    n = 1000
    for name, body in (("empty loop", ":"), ("subshell", "(:)"), ("true", "/bin/true"), ("head null", "head -c 65536 /dev/zero >/dev/null"), ("head 1 byte", "head -c 1 /dev/zero >/dev/null"), ("sync", "sync"), ("true LANG=C.UTF-8", "LANG=C.UTF-8 /bin/true"), ("head static-ish busybox", "command -v busybox >/dev/null && busybox true || :"), ("head file", "head -c 65536 /dev/zero >/var/tmp/x"), ("head file+sync", "head -c 65536 /dev/zero >/var/tmp/x$i && sync")):
        t = [sh(f"for i in $(seq {n}); do {body}; done") for _ in range(3)]
        print(f"start {name}: {min(t) / n * 1000:.0f} us each (of three: {[round(x) for x in t]} ms)")
    print(out("apt-get update -qq && apt-get install -y -qq linux-perf 2>&1 | tail -1; echo 0 > /proc/sys/kernel/kptr_restrict; echo -1 > /proc/sys/kernel/perf_event_paranoid; ls /usr/bin/perf*"))
    for name, body in (("head null", "head -c 65536 /dev/zero >/dev/null"), ("head file+sync", "head -c 65536 /dev/zero >/var/tmp/x$i && sync")):
        print(f"==== profile {name}\n" + out(f"perf record -e cpu-clock -F 5000 -a -g -o /tmp/p.data -- sh -c 'for i in $(seq 3000); do {body}; done' 2>&1 | tail -1; perf report -i /tmp/p.data --no-children -g none --sort sym 2>/dev/null | grep -v '^#' | grep . | head -90; echo; echo CHILDREN; perf report -i /tmp/p.data --children -g none --sort sym 2>/dev/null | grep -v '^#' | grep . | head -70"))
def gaps(d="/var/tmp/g"):
    os.makedirs(d, exist_ok=True); data = bytes(65536); n = [0]
    H = "/sys/module/haltpoll/parameters/"
    print("guest haltpoll", {f: open(H + f).read().strip() for f in os.listdir(H)} if os.path.isdir(H) else None)
    def one(gap):
        n[0] += 1; fd = os.open(f"{d}/{n[0]}", os.O_WRONLY | os.O_CREAT); os.write(fd, data); os.close(fd)
        e = time.perf_counter() + gap * 1e-6
        while time.perf_counter() < e: pass
        s = time.perf_counter(); os.sync(); return (time.perf_counter() - s) * 1e6
    def row(tag):
        print(tag, "sync after a gap of us:", " ".join(f"{g}:{st.median(one(g) for _ in range(100)):.0f}" for g in (0, 50, 100, 150, 200, 300, 500, 1000, 2000)))
    def io(f):
        def seen(): return {l.split()[2]: [int(x) for x in l.split()[3:]] for l in open("/proc/diskstats") if l.split()[2].startswith("vd")}
        a = seen(); f(); b = seen()
        return {k: dict(writes=b[k][4] - a[k][4], merged=b[k][5] - a[k][5], kib=(b[k][6] - a[k][6]) // 2, ms_busy=b[k][9] - a[k][9]) for k in b if b[k][4] != a[k][4]}
    page = mmap.mmap(-1, 65536); page.write(bytes(65536))
    fd = os.open(f"{d}/direct", os.O_RDWR | os.O_CREAT | os.O_DIRECT)
    for i in range(16): os.pwrite(fd, page, i * 65536)
    os.fsync(fd)
    def direct(gap, size):
        e = time.perf_counter() + gap * 1e-6
        while time.perf_counter() < e: pass
        s = time.perf_counter(); os.pwrite(fd, memoryview(page)[:size], 65536 * (n[0] % 16)); n[0] += 1; return (time.perf_counter() - s) * 1e6
    for r in range(2):
        for size in (4096, 65536): print(f"one direct write of {size} after a gap of us:", " ".join(f"{g}:{st.median(direct(g, size) for _ in range(200)):.0f}" for g in (0, 50, 100, 200, 300, 500, 1000, 3000)))
    print("disk, 100 python writes+sync", io(lambda: [one(0) for _ in range(100)]))
    print("disk, bench loop of 100", io(lambda: sh(LOOP.format(d=f"{d}/io", s="sync"))))
    for r in range(3): row(f"guest poll as it is, {r}")
    for r in range(3): print("bench loop ms", sh(LOOP.format(d=f"{d}/l{r}", s="sync")))
    try:
        for us in (1000, 0, 200):
            open(H + "guest_halt_poll_ns", "w").write(str(us * 1000)); row(f"guest poll at most {us}"); print("bench loop ms", [sh(LOOP.format(d=f"{d}/m{us}-{r}", s="sync")) for r in range(3)])
    except OSError as e: print("no haltpoll knob", e)
    print(out("cat /proc/interrupts | head -40; uptime"))
def dirty(d="/var/tmp/d"):
    os.makedirs(d, exist_ok=True)
    V = "/proc/sys/vm/"
    for r in range(3):
        for ratio, back in ((20, 10), (60, 10), (60, 50), (20, 5), (20, 10)):
            open(V + "dirty_ratio", "w").write(str(ratio)); open(V + "dirty_background_ratio", "w").write(str(back))
            p = f"{d}/x"; a = sh(f"head -c {256 * MIB} /dev/zero > {p}"); b = ms(os.sync); os.unlink(p); os.sync()
            c = ms(write, p, 256 * MIB, MIB, False); e = ms(os.sync); os.unlink(p); os.sync()
            print(f"dirty {ratio}/{back}: head {a} + sync {b} = {a + b:.0f} ms; 1 MiB blocks {c} + {e} = {c + e:.0f} ms")
def loops():
    n = 1000; got = []
    for body in ("(:)", "/bin/true", "head -c 65536 /dev/zero >/dev/null", "sync"):
        t = min(sh(f"for i in $(seq {n}); do {body}; done") for _ in range(4)); got.append(f"{body.split()[0]} {t / n * 1000:.0f}")
    big = ms(lambda: [os.getppid() for _ in range(300000)]); return f"us each: {', '.join(got)}; 300k getppid {big} ms; bench loop {[sh(LOOP.format(d=f'/var/tmp/z{time.time_ns()}', s='sync')) for _ in range(3)]}"
def cost():
    print("as it is:", loops())
    print(out("ls /dev/cpu/0; grep -c . /proc/kallsyms"))
    try:
        if not os.path.exists("/dev/cpu/0/msr"): os.makedirs("/dev/cpu/0", exist_ok=True); os.mknod("/dev/cpu/0/msr", 0o020600, os.makedev(202, 0))
        fd = os.open("/dev/cpu/0/msr", os.O_RDWR); was = int.from_bytes(os.pread(fd, 8, 0x48), "little"); print("SPEC_CTRL", hex(was))
        os.pwrite(fd, (was & ~(1 << 10)).to_bytes(8, "little"), 0x48); print("reads", hex(int.from_bytes(os.pread(fd, 8, 0x48), "little"))); print("without that bit:", loops())
        os.pwrite(fd, was.to_bytes(8, "little"), 0x48); print("as it was:", loops())
    except OSError as e: print("no msr", e)
    print(out("apt-get update -qq && apt-get install -y -qq linux-perf 2>&1 | tail -1; echo 0 > /proc/sys/kernel/kptr_restrict; echo -1 > /proc/sys/kernel/perf_event_paranoid"))
    for name, body in (("head null", "head -c 65536 /dev/zero >/dev/null"), ("bench loop", "head -c 65536 /dev/zero >/var/tmp/y$i && sync")):
        subprocess.run(["sh", "-c", f"perf record -e cpu-clock -F 10000 -a -g -o /tmp/p.data -- sh -c 'for i in $(seq 4000); do {body}; done'"], capture_output=True)
        said = out("perf report -i /tmp/p.data --no-children -g none --sort sym 2>/dev/null | grep -v '^#' | grep .").splitlines()
        sums = {}
        for line in said:
            part, kind, sym = line.split()[0], line.split()[1], line.split()[2]
            group = "user" if kind == "[.]" else next((g for g, k in (("security", ("selinux", "avc_", "security_", "sidtab", "cap_")), ("memcg", ("memcg", "page_counter", "charge", "lruvec")), ("maple", ("mas_", "mt_")), ("fault", ("fault",)), ("fork/mm", ("zap", "unmap", "rmap", "tlb", "vma", "mmap", "pte")), ("slab", ("kmem", "slab", "kfree", "kmalloc")), ("rcu", ("rcu",)), ("idle", ("poll_idle", "halt")), ("perf", ("perf",)), ("ext4/jbd2", ("ext4", "jbd2")), ("block", ("blk", "bio", "virtio", "vm_notify", "virtqueue"))) if any(x in sym for x in k)), "other kernel")
            sums[group] = sums.get(group, 0) + float(part.rstrip("%"))
        print(f"==== {name} by kind", {k: round(v, 1) for k, v in sorted(sums.items(), key=lambda x: -x[1])})
        print("\n".join(l for l in said[:45])); print("CHILDREN")
        print(out("perf report -i /tmp/p.data --children -g none --sort sym 2>/dev/null | grep -v '^#' | grep '\\[k\\]' | grep -E 'ksys_sync|iterate_supers|ext4|jbd2|sync_|writeback|wait|blk_mq|x64_sys|exc_page|security|schedule|softirq|irq' | head -60"))
def big(root, how):
    """The first 256 MB a new sandbox writes, as the bench does: how is the dirty limit, and whether to profile."""
    ratio, prof = how.rstrip("p"), how.endswith("p"); open("/proc/sys/vm/dirty_ratio", "w").write(ratio)
    q = "/sys/block/vdc/queue/"; print("queue", {k: out(f"cat {q}{k}") for k in ("wbt_lat_usec", "scheduler", "max_segments", "max_sectors_kb", "nr_requests", "nomerges")})
    if prof:
        print(out("apt-get update -qq && apt-get install -y -qq linux-perf 2>&1 | tail -1; echo 0 > /proc/sys/kernel/kptr_restrict; echo -1 > /proc/sys/kernel/perf_event_paranoid"))
    def once(i):
        was = [int(x) for x in out("grep ' vdc ' /proc/diskstats").split()[3:]]
        s = time.perf_counter(); subprocess.run(["sh", "-c", f"head -c {256 * MIB} /dev/zero > {root}/big{i} && sync"]); t = (time.perf_counter() - s) * 1000
        now = [int(x) for x in out("grep ' vdc ' /proc/diskstats").split()[3:]]
        print(f"big {how} write {i}: {t:.0f} ms, {256 * 1.048576 / t * 1000:.0f} MB/s, writes {now[4] - was[4]}, KiB each {(now[6] - was[6]) // 2 // max(1, now[4] - was[4])}, free {out('grep MemFree /proc/meminfo')}")
    if not prof:
        for i in range(3): once(i); os.unlink(f"{root}/big{i}"); os.sync()
        return
    subprocess.run(["sh", "-c", f"perf record -e cpu-clock -F 10000 -a -g -o /tmp/p.data -- sh -c 'head -c {256 * MIB} /dev/zero > {root}/bigp && sync'"], capture_output=True)
    print(out("perf report -i /tmp/p.data --no-children -g none --sort sym 2>/dev/null | grep -v '^#' | grep . | head -45; echo CHILDREN; perf report -i /tmp/p.data --children -g none --sort sym 2>/dev/null | grep -v '^#' | grep . | head -70; perf report -i /tmp/p.data --header-only | grep -i duration"))
def alt():
    """Settings turned on and off by turns, so a machine that drifts moves them all alike."""
    print(out("mkdir -p /sys/kernel/debug; mountpoint -q /sys/kernel/debug || mount -t debugfs none /sys/kernel/debug; cat /sys/kernel/debug/fault_around_bytes"))
    F, H = "/sys/kernel/debug/fault_around_bytes", "/sys/module/haltpoll/parameters/guest_halt_poll_ns"
    def put(p, v): open(p, "w").write(str(v))
    sets = {"as it is": (65536, 200000), "around 256K": (262144, 200000), "around 1M": (1048576, 200000), "around 4M": (4194304, 200000), "poll 0": (65536, 0), "around 1M, poll 0": (1048576, 0)}
    loops = {"true": "for i in $(seq 300); do /bin/true; done", "head": "for i in $(seq 300); do head -c 65536 /dev/zero >/dev/null; done", "python": "for i in $(seq 8); do python3 -c 1; done", "bench": None}
    got = {(a, b): [] for a in sets for b in loops}; n = 0
    for r in range(12):
        for name in (list(sets) if r % 2 else list(sets)[::-1]):
            put(F, sets[name][0]); put(H, sets[name][1])
            for l, body in loops.items():
                n += 1; got[name, l].append(sh(body or LOOP.format(d=f"/var/tmp/alt{n}", s="sync")))
    for name in sets: print(f"alt {name:20}", "  ".join(f"{l} {st.median(got[name, l]):.1f} ({min(got[name, l]):.1f})" for l in loops), "ms, median (least) of 12")
root, what = sys.argv[1], sys.argv[2]
if what == "facts": facts()
elif what == "starts": starts()
elif what == "cost": cost()
elif what == "gaps": gaps()
elif what == "alt": alt()
elif what.startswith("big"): big(root, what[3:])
elif what == "dirty": dirty()
elif what == "writes": writes("/var/tmp", "root"); writes(root, "volume")
elif what == "fill": fill(root)
else: verify(root, what)
