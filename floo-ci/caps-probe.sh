#!/bin/bash
# Does a sandbox get user namespaces once its root is its mount namespace's root, not a chroot?
s() { printf '\n---- %s\n' "$*"; }
s as the agent runs commands today
unshare --user --map-root-user true; echo "unshare -U from the sandbox root: exit $?"
s from the machine root, which is the namespace root
chroot /proc/1/root unshare --user --map-root-user true; echo "unshare -U from the machine root: exit $?"
s 'the change: the sandbox root cloned onto / (rshared), entered with chroot .'
cat > /tmp/stack.py <<'PY'
import ctypes, os, subprocess, sys
libc = ctypes.CDLL(None, use_errno=True)
def ok(r, what):
    if r < 0:
        e = ctypes.get_errno(); print(what, "failed:", os.strerror(e)); sys.exit(1)
    return r
root = next(l.split()[4] for l in open("/proc/self/mountinfo") if " - overlay overlay " in l)
print("sandbox root on the machine:", root)
machine = os.open("/", os.O_RDONLY | os.O_DIRECTORY)
MS_REC, MS_SHARED, MS_PRIVATE = 0x4000, 1 << 20, 1 << 18
ok(libc.mount(None, b"/", None, MS_REC | MS_PRIVATE, None), "make / rprivate")
ok(libc.mount(None, root.encode(), None, MS_REC | MS_SHARED, None), "make root rshared")
fd = ok(libc.syscall(428, -100, root.encode(), 1 | 0x8000 | 0x80000), "open_tree")  # CLONE|AT_RECURSIVE|CLOEXEC
os.fchdir(fd)
ok(libc.syscall(429, fd, b"", -100, b"/", 4), "move_mount")
os.chroot("."); os.chdir("/")
print("root now:", next(l.split()[4] + " " + l.split(" - ")[1].split()[0] for l in open("/proc/self/mountinfo") if l.split()[4] == "/"))
def sh(cmd):
    r = subprocess.run(["sh", "-c", cmd], capture_output=True, text=True)
    print(f"$ {cmd}\n{r.stdout}{r.stderr}exit {r.returncode}")
sh("unshare --user --map-root-user true")
sh("unshare --user --map-root-user --mount --pid --fork sh -c 'mount -t proc proc /proc && ps -e | wc -l'")
sh("cat /etc/os-release | head -1; ls /tmp/stack.py; df -T / /tmp | tail -2")
# a mount the agent makes from the machine's root, at the sandbox root's path there (volumes, /tmp resize)
os.fchdir(machine)
r = libc.mount(b"probe", (root.lstrip("/") + "/srv").encode(), b"tmpfs", 0, None)
print("tmpfs at", root + "/srv", "from the machine root:", "ok" if r == 0 else os.strerror(ctypes.get_errno()))
os.chdir("/")
sh("grep -c ' /srv ' /proc/self/mountinfo; findmnt -n -o FSTYPE /srv")
# the docker preset's dockerd wrapper: from the machine's root, a private namespace whose root
# is the sandbox's root pivoted onto, as images.py DOCKERD does
sys.stdout.flush()
pid = os.fork()
if pid == 0:
    os.fchdir(machine); os.chroot("."); os.dup2(1, 2)
    inner = "umount -l /.floo-machine && rmdir /.floo-machine; unshare --user --map-root-user true; echo pivoted userns $?; head -1 /etc/os-release; ls /proc/self/root/tmp/stack.py"
    os.execvp("unshare", ["unshare", "--mount", "--propagation", "private", "--", "/bin/sh", "-c",
        'cd "$1" && mkdir -p .floo-machine && pivot_root . .floo-machine && exec /usr/sbin/chroot . /bin/sh -c "$0"', inner, root])
print("docker-style pivot exit", os.waitpid(pid, 0)[1])
PY
chroot /proc/1/root unshare --mount python3 /proc/$$/root/tmp/stack.py 2>&1
