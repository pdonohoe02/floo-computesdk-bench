"""How much a busy 4 vCPU sandbox slows a 2 vCPU one that runs beside it.

    python3 neighbours-large.py

Four small sandboxes, one at a time, time a two-worker job alone, then while each of two large ones
in turn runs eight busy workers. Prints how many cores' work each large one got, and every sandbox's id.
Takes about 3 minutes and ends every sandbox.
"""

import os
import statistics
import time
from concurrent.futures import ThreadPoolExecutor

import floo_sandbox as floo

ROUNDS = 7
WORK = """
import hashlib, multiprocessing as m, os, time
def unit(_):
    data = bytes(1 << 20)
    for _ in range(150): hashlib.sha256(data).digest()
    sum(i * i for i in range(400000))
def timed(workers):
    with m.Pool(workers) as pool:
        began = time.monotonic(); pool.map(unit, range(16), chunksize=1)
        return time.monotonic() - began
print(os.cpu_count(), timed(2), timed(os.cpu_count()))
"""
BUSY = """
import multiprocessing as m, os, time
def f(seconds):
    n, end = 0, time.time() + seconds
    while time.time() < end: sum(range(10000)); n += 1
    return n / seconds
one = f(3)
print(os.cpu_count(), sum(m.Pool(8).map(f, [{seconds}] * 8)) / one)
"""


def run(sandbox, code):
    process = sandbox.exec("python3", "-c", code)
    out = process.stdout.read()
    if process.wait():
        raise SystemExit(f"{sandbox.object_id}: {process.stderr.read()}")
    return out


def rounds(sandbox, said):
    seen = [[float(n) for n in run(sandbox, WORK).split()] for _ in range(ROUNDS)]
    cpus, two, each = zip(*seen)
    print(
        f"{said}: cpus={cpus[0]:g}"
        f" two workers p50={statistics.median(two):.2f}s max={max(two):.2f}s |"
        f" one per CPU p50={statistics.median(each):.2f}s max={max(each):.2f}s"
    )


def main():
    app = floo.App.lookup(os.environ["FLOO_APP_NAME"], create_if_missing=True)
    image = floo.Image.debian_slim()
    boxes = []
    try:
        for cpu, memory in ((2, 2048),) * 4 + ((4, 4096),) * 2:
            boxes.append(
                floo.Sandbox.create(app=app, image=image, cpu=cpu, memory=memory, timeout=900)
            )
        victims, others = boxes[:4], boxes[4:]
        print("victims", [box.object_id for box in victims])
        print("bursters", [box.object_id for box in others])
        for box in boxes:
            run(box, "print(1)")
        for victim in victims:
            rounds(victim, f"{victim.object_id} alone")
        for other in others:
            with ThreadPoolExecutor(1) as pool:
                busy = pool.submit(run, other, BUSY.format(seconds=42))
                time.sleep(5)
                for victim in victims:
                    rounds(victim, f"{victim.object_id} while {other.object_id} is busy")
                still = not busy.done()
                cpus, cores = busy.result().split()
            print(
                f"{other.object_id}: cpus={cpus}, did the work of {float(cores):.1f} cores,"
                f" busy to the end: {still}"
            )
    finally:
        for box in boxes:
            box.terminate()


main()
