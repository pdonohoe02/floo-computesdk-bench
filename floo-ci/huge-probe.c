/* What a large guest's first touch of its memory waits for on a host whose memory is page cache.
   huge-probe fill <file> <MiB>: read 4 KiB pages of a sparse file in random order.
   huge-probe touch <MiB> <MiB/s>: touch madvised memory with 4 threads at that pace, timing each 2 MiB. */
#define _GNU_SOURCE
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>
#define BLOCK (2UL << 20)
#define THREADS 4
static char *mem; static size_t blocks; static double pace; static double *took; static size_t next_block; static double began;
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }
static void *touch(void *arg) {
  (void)arg; size_t i;
  while ((i = __atomic_fetch_add(&next_block, 1, __ATOMIC_RELAXED)) < blocks) {
    double due = began + i / pace, at = now();
    if (due > at) usleep((due - at) * 1e6);
    at = now();
    for (size_t p = 0; p < BLOCK; p += 4096) mem[i * BLOCK + p] = 1;
    took[i] = now() - at;
  }
  return 0;
}
static int by(const void *a, const void *b) { double d = *(double *)a - *(double *)b; return d < 0 ? -1 : d > 0; }
int main(int argc, char **argv) {
  if (argc == 4 && !strcmp(argv[1], "fill")) {
    size_t pages = strtoul(argv[3], 0, 10) << 8; char buf[4096];
    int fd = open(argv[2], O_RDONLY); posix_fadvise(fd, 0, 0, POSIX_FADV_RANDOM);
    /* a full-period walk: each page once, none beside the one before */
    size_t step = 2654435761UL % pages | 1, at = 0;
    for (size_t i = 0; i < pages; i++) { if (pread(fd, buf, 4096, at << 12) < 0) return 1; at = (at + step) % pages; }
    return 0;
  }
  blocks = strtoul(argv[2], 0, 10) / 2; pace = atof(argv[3]) / 2;
  char *raw = mmap(0, (blocks + 1) * BLOCK, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  mem = (char *)(((size_t)raw + BLOCK - 1) & ~(BLOCK - 1)); madvise(mem, blocks * BLOCK, MADV_HUGEPAGE);
  took = calloc(blocks, sizeof *took); began = now(); pthread_t t[THREADS];
  for (int i = 0; i < THREADS; i++) pthread_create(&t[i], 0, touch, 0);
  for (int i = 0; i < THREADS; i++) pthread_join(t[i], 0);
  double all = now() - began, sum = 0; for (size_t i = 0; i < blocks; i++) sum += took[i];
  qsort(took, blocks, sizeof *took, by);
  printf("wall_s=%.2f touching_s=%.2f p50_us=%.0f p99_us=%.0f max_ms=%.1f", all, sum, took[blocks / 2] * 1e6, took[blocks * 99 / 100] * 1e6, took[blocks - 1] * 1e3);
  return 0;
}
