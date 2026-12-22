# Builds Node 22.24.0's own SQLite three ways, static, into $1: node (Node's flags), o2, pgo (trained on the scan; needs /tmp/l.db).
set -e
out=$1; here=$(cd "$(dirname "$0")" && pwd); mkdir -p "$out/src"; cd "$out"
curl -sSf https://nodejs.org/dist/v22.24.0/node-v22.24.0.tar.xz | tar xJ -C src --strip-components=3 --wildcards 'node-v22.24.0/deps/sqlite/*'
D="-w -static -DSQLITE_DEFAULT_MEMSTATUS=0 -DSQLITE_OMIT_LOAD_EXTENSION -DSQLITE_ENABLE_COLUMN_METADATA -DSQLITE_ENABLE_FTS3 -DSQLITE_ENABLE_FTS5 -DSQLITE_ENABLE_GEOPOLY -DSQLITE_ENABLE_MATH_FUNCTIONS -DSQLITE_ENABLE_PREUPDATE_HOOK -DSQLITE_ENABLE_RTREE -DSQLITE_ENABLE_SESSION -Isrc"
cp "$here/scan-sqlite.c" main.c
gcc $D -O3 -fno-omit-frame-pointer main.c src/sqlite3.c -o node -lm & gcc $D -O2 main.c src/sqlite3.c -o o2 -lm & gcc $D -O2 -fprofile-generate main.c src/sqlite3.c -o pgen -lm & wait
./pgen train > /dev/null
for f in main sqlite3; do mv "pgen-$f.gcda" "pgo-$f.gcda"; done
gcc $D -O2 -fprofile-use main.c src/sqlite3.c -o pgo -lm
ls -la node o2 pgo
