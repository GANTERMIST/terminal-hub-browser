"""Run PowerShell with bounded output and a Windows job for child cleanup."""
import ctypes as c
from ctypes import wintypes as w
import json
import os
from pathlib import Path
import subprocess
import sys
import threading

KERNEL = c.WinDLL("kernel32", use_last_error=True)
KERNEL.CreateJobObjectW.argtypes = [c.c_void_p, w.LPCWSTR]
KERNEL.CreateJobObjectW.restype = w.HANDLE
KERNEL.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD]
KERNEL.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
KERNEL.GetCurrentProcess.restype = w.HANDLE
KERNEL.CloseHandle.argtypes = [w.HANDLE]


class BasicLimits(c.Structure):
    _fields_ = [
        ("ProcessTime", c.c_longlong), ("JobTime", c.c_longlong),
        ("Flags", w.DWORD), ("MinWorkingSet", c.c_size_t),
        ("MaxWorkingSet", c.c_size_t), ("ActiveProcessLimit", w.DWORD),
        ("Affinity", c.c_size_t), ("Priority", w.DWORD), ("Scheduling", w.DWORD),
    ]


class ExtendedLimits(c.Structure):
    _fields_ = [
        ("Basic", BasicLimits), ("IoCounters", c.c_ulonglong * 6),
        ("ProcessMemory", c.c_size_t), ("JobMemory", c.c_size_t),
        ("PeakProcessMemory", c.c_size_t), ("PeakJobMemory", c.c_size_t),
    ]


def own_job():
    job = KERNEL.CreateJobObjectW(None, None)
    if not job:
        raise c.WinError(c.get_last_error())
    limits = ExtendedLimits()
    limits.Basic.Flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not (KERNEL.SetInformationJobObject(job, 9, c.byref(limits), c.sizeof(limits))
            and KERNEL.AssignProcessToJobObject(job, KERNEL.GetCurrentProcess())):
        error = c.get_last_error()
        KERNEL.CloseHandle(job)
        raise c.WinError(error)
    # Keep the non-inheritable handle open until this wrapper exits.
    return job


def drain(pipe, output, truncated, index):
    with pipe:
        while block := pipe.read1(8192):
            free = 65536 - len(output)
            output.extend(block[:free])
            if len(block) > free:
                truncated[index] = True


def main():
    job = own_job()
    shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    child = subprocess.Popen(
        [str(shell), "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", sys.argv[2]],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    streams = [bytearray(), bytearray()]
    truncated = [False, False]
    readers = []
    for index, pipe in enumerate((child.stdout, child.stderr)):
        reader = threading.Thread(target=drain, args=(pipe, streams[index], truncated, index), daemon=True)
        reader.start()
        readers.append(reader)
    if sys.argv[3:4] == ["preview"]:
        def previews():
            last = 0
            for _ in range(32):
                if threading.Event().wait(2) or child.poll() is not None:
                    return
                if len(streams[0]) != last:
                    last = len(streams[0])
                    print(json.dumps(streams[0][-2048:].decode("utf-8", errors="replace")), file=sys.stderr, flush=True)
        threading.Thread(target=previews, daemon=True).start()
    timed_out = False
    try:
        child.wait(timeout=int(sys.argv[1]) / 1000)
    except subprocess.TimeoutExpired:
        timed_out = True
        child.kill()
        child.wait()
    for reader in readers:
        reader.join(0.25)
    print(json.dumps({
        "exit_code": None if timed_out else child.returncode,
        "timed_out": timed_out,
        "stdout": streams[0].decode("utf-8", errors="replace"),
        "stderr": streams[1].decode("utf-8", errors="replace"),
        "truncated": any(truncated) or any(reader.is_alive() for reader in readers),
    }), flush=True)


if __name__ == "__main__":
    main()

