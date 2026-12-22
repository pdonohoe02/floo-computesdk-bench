"""Runs inside a sandbox: how many device interrupts small writes and a large one take, and what one
read of a virtio device's (constant) magic register costs, which a guest pays twice an interrupt."""
import ctypes, mmap, os, re, struct, subprocess, time

now = time.perf_counter

def irqs():
    out = {}
    for l in open("/proc/interrupts"):
        f = l.split()
        if "virtio" in l or f[0] in ("LOC:", "RES:", "CAL:"):
            out[f[0] + (f[-1] if "virtio" in l else "")] = sum(int(x) for x in f[1:] if x.isdigit())
    return out

print("IRQ transports", open("/proc/interrupts").read().count("virtio"), "pci:", os.listdir("/sys/bus/pci/devices") if os.path.isdir("/sys/bus/pci/devices") else None)
os.makedirs("/root/ip", exist_ok=True)
for name, cmd in [
    ("100 small (head;sync)", "for i in $(seq 1 100); do head -c 4096 /dev/zero > /root/ip/f$i; sync; done"),
    ("256 MB (head;sync)", "head -c 268435456 /dev/zero > /root/ip/s; sync"),
    ("100 small again", "for i in $(seq 1 100); do head -c 4096 /dev/zero > /root/ip/g$i; sync; done"),
]:
    a, t = irqs(), now()
    subprocess.run(cmd, shell=True)
    ms = (now() - t) * 1000
    print("IRQ %-24s ms=%.0f %s" % (name, ms, {k: v - a.get(k, 0) for k, v in irqs().items() if v - a.get(k, 0)}))
try:
    where = [re.search(r"virtio_mmio.device=4K@(0x[0-9a-f]+)", open("/proc/cmdline").read()).group(1)]
    fd = os.open("/dev/mem", os.O_RDONLY | os.O_SYNC)
    m = mmap.mmap(fd, 4096, mmap.MAP_SHARED, mmap.PROT_READ, offset=int(where[0], 16))
    reg = ctypes.c_uint32.from_buffer_copy(m[:4]).value
    view = memoryview(m).cast("I")
    for _ in range(3):
        t = now()
        for _ in range(2000): view[0]
        d = now() - t
        t = now()
        b = memoryview(bytearray(4096)).cast("I")
        for _ in range(2000): b[0]
        print("IRQ register read us=%.2f (loop alone %.3f) magic=%#x" % (d / 2000 * 1e6, (now() - t) / 2000 * 1e6, reg))
except (OSError, AttributeError, ValueError) as e:
    print("IRQ register read not possible:", repr(e))
