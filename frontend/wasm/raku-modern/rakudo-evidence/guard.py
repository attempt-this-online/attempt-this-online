#!/usr/bin/env python3
"""Bound a local build process group; callers place TMPDIR inside the work root."""
import os, resource, signal, subprocess, sys, time
root, baseline, *cmd = sys.argv[1:]
MiB = 2 ** 20
MAX = 236 * MiB
MIN = int(15.6 * 2 ** 30) + 64 * MiB
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
resource.setrlimit(resource.RLIMIT_FSIZE, (64 * MiB, 64 * MiB))

def sample():
    disk = os.statvfs(root)
    used = int(subprocess.check_output(['du', '-sB1', '--', root]).split()[0]) - int(baseline)
    return used, disk.f_bavail * disk.f_frsize

peak, floor = sample()
if peak > MAX or floor < MIN:
    raise SystemExit('Not enough space to start bounded build')
process = subprocess.Popen(cmd, start_new_session=True)

def stop(signum, frame):
    raise SystemExit(128 + signum)

signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
try:
    while True:
        used, free = sample()
        peak, floor = max(peak, used), min(floor, free)
        status = process.poll()
        if used > MAX or free < MIN:
            print('DISK GUARD STOP', flush=True)
            status = 98
            break
        if status is not None:
            break
        time.sleep(0.20)
finally:
    if process.poll() is None:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()
    print(f'Disk guard: peak incremental allocated {peak}, minimum free {floor}', flush=True)
raise SystemExit(status)
