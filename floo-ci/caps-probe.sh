#!/bin/bash
# What the OS-capabilities bench warns on in a default floo sandbox, and why.
s() { printf '\n---- %s\n' "$*"; }
s preflight warns and fails
bash /root/docker-preflight.sh -v 2>&1 | grep -E '^(WARN|FAIL)|^ +' | head -40
bash /root/docker-preflight.sh 2>&1 | tail -3
s root and mounts
id; uname -r; cat /proc/cmdline
echo "root inode: $(stat -c %i /)  pid1 root: $(readlink /proc/1/root)"
head -3 /proc/self/mountinfo; grep -E ' / | /sys | cgroup' /proc/self/mountinfo
s user namespaces
cat /proc/sys/user/max_user_namespaces 2>&1
unshare --user --map-root-user true; echo "unshare -U exit $?"
unshare --user true; echo "unshare -U (no map) exit $?"
python3 - <<'PY' 2>&1
import ctypes, os
libc = ctypes.CDLL(None, use_errno=True)
r = libc.unshare(0x10000000)
print("unshare(CLONE_NEWUSER)", r, os.strerror(ctypes.get_errno()) if r else "ok")
PY
s cgroup
stat -c '%A %U %n' /sys/fs/cgroup; [ -w /sys/fs/cgroup ] && echo "test -w: yes" || echo "test -w: no"
cat /proc/self/cgroup; cat /sys/fs/cgroup/cgroup.controllers; cat /sys/fs/cgroup/cgroup.subtree_control
mkdir /sys/fs/cgroup/probe-$$ && echo "mkdir ok" && rmdir /sys/fs/cgroup/probe-$$
touch /sys/fs/cgroup/probe-file 2>&1
s fuse
ls -l /dev/fuse; command -v fuse-overlayfs fusermount3 fusermount
cat /etc/os-release | head -2
(apt-get update -qq >/dev/null 2>&1 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq fuse-overlayfs >/dev/null 2>&1) ; echo "apt install fuse-overlayfs exit $?"
if command -v fuse-overlayfs >/dev/null; then
  d=$(mktemp -d); mkdir -p $d/{l,u,w,m}; fuse-overlayfs -o lowerdir=$d/l,upperdir=$d/u,workdir=$d/w $d/m; echo "fuse-overlayfs mount exit $?"; umount $d/m 2>/dev/null
fi
s kvm
grep -cE ' vmx | svm ' /proc/cpuinfo; ls -l /dev/kvm 2>&1
