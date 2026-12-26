// Work done in turns, with all CPUs and kept to one: synced writes, SQLite commits and pipes. Prints numbers only.
import { FlooClient } from 'floo-sandbox';

const PY = `
import glob, os, sqlite3, statistics as st, subprocess, time
os.makedirs("/root/w", exist_ok=True); os.chdir("/root/w"); n = os.cpu_count()
subprocess.run("head -c 60M /dev/urandom | base64 > /dev/shm/a", shell=True)
def sh(c, per=1):
    a = time.perf_counter(); subprocess.run(["sh", "-c", c], check=True, capture_output=True); return (time.perf_counter() - a) * 1e6 / per
def fsync():
    fd = os.open("w", os.O_CREAT | os.O_WRONLY); a = time.perf_counter()
    for _ in range(200): os.write(fd, b"x" * 4096); os.fsync(fd)
    os.close(fd); return (time.perf_counter() - a) * 1e6 / 200
def commits():
    c = sqlite3.connect("q.db"); c.execute("pragma journal_mode=wal"); c.execute("pragma synchronous=full"); c.execute("create table if not exists t(a,b)")
    a = time.perf_counter()
    for i in range(200): c.execute("insert into t values(?,?)", (i, "y" * 100)); c.commit()
    r = (time.perf_counter() - a) * 1e6 / 200; c.close(); return r
T = {
 "small file": lambda: sh('mkdir -p s; cd s; for i in $(seq 1 100); do f=f$i; head -c 65536 /dev/zero > "$f" && sync; done', 100),
 "fsync": fsync, "sqlite commit": commits,
 "head|sha256sum": lambda: sh("head -c 384M /dev/zero | sha256sum"),
 "cat|gzip|gunzip": lambda: sh("head -c 30M /dev/shm/a | gzip -1 | gzip -dc | cat > /dev/null"),
 "sort|uniq|wc": lambda: sh("head -c 8M /dev/shm/a | sort | uniq | wc"),
 "grep|awk": lambda: sh("grep a /dev/shm/a | awk '{n+=length()} END {print n}'"),
}
def keep(one):
    m = "1" if one else "%x" % ((1 << n) - 1); s = {0} if one else set(range(n))
    open("/sys/devices/virtual/workqueue/cpumask", "w").write(m)
    for c in glob.glob("/proc/[0-9]*/comm"):
        try:
            if open(c).read().startswith("jbd2"): os.sched_setaffinity(int(c.split("/")[2]), s)
        except OSError: pass
    os.sched_setaffinity(0, s)
R = {}
for r in range(5):
    for one in (0, 1):
        keep(one)
        for k, f in T.items(): R.setdefault((k, one), []).append(f())
        subprocess.run("rm -rf s w q.db*; sync", shell=True)
for k in T: print("%-16s all CPUs %8.0f best %8.0f | one %8.0f best %8.0f" % (k, st.median(R[k, 0]), min(R[k, 0]), st.median(R[k, 1]), min(R[k, 1])))
`;
const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName('idle-cpu-check', { createIfMissing: true });
const image = client.images.fromRegistry('node:22');
const uname = async (sb) => { const p = await sb.exec(['uname', '-v']); const [out] = await Promise.all([p.stdout.readText(), p.wait()]); return out.trim(); };
for (const [cpu, memoryMiB] of [[2, 4096], [4, 8192]]) {
  const sb = await client.sandboxes.create(app, image, { timeoutMs: 600_000, cpu, memoryMiB });
  try {
    const p = await sb.exec(['python3', '-c', PY]);
    const [out, err] = await Promise.all([p.stdout.readText(), p.stderr.readText(), p.wait()]);
    console.log(`us, ${cpu}x${memoryMiB}, ${(await uname(sb))}\n${out}${err.slice(-400)}`);
  } finally {
    await sb.terminate();
  }
}
