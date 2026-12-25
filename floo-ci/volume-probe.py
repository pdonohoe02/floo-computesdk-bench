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
root, what = sys.argv[1], sys.argv[2]
if what == "facts": facts()
elif what == "starts": starts()
elif what == "writes": writes("/var/tmp", "root"); writes(root, "volume")
elif what == "fill": fill(root)
else: verify(root, what)
