"""在托管基准外层记录整组进程的资源消耗，不向插件注入采样器。"""
import json
import os
from pathlib import Path
import subprocess
import sys
import time


def windows(command):
    import ctypes as c
    from ctypes import wintypes as w

    class Accounting(c.Structure):
        _fields_ = [(key, c.c_int64) for key in ('user', 'kernel', 'period_user', 'period_kernel')] + [
            (key, w.DWORD) for key in ('faults', 'total', 'active', 'terminated')
        ] + [(key, c.c_uint64) for key in ('reads', 'writes', 'other', 'read_bytes', 'write_bytes', 'other_bytes')]

    kernel = c.WinDLL('kernel32', use_last_error=True)
    kernel.CreateJobObjectW.restype = w.HANDLE
    kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
    kernel.QueryInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD, c.c_void_p]
    kernel.CloseHandle.argtypes = [w.HANDLE]
    job = kernel.CreateJobObjectW(None, None)
    if not job:
        raise c.WinError(c.get_last_error())
    try:
        # 先归入独立作业再放行子进程，避免短命孙进程早于采样器退出。
        gate = 'import sys,subprocess; sys.exit(subprocess.call(sys.argv[1:]) if sys.stdin.buffer.read(1)==b"1" else 1)'
        with subprocess.Popen([sys.executable, '-c', gate, *command], stdin=subprocess.PIPE) as child:
            if not kernel.AssignProcessToJobObject(job, int(child._handle)):
                raise c.WinError(c.get_last_error())
            child.communicate(b'1')
            if child.returncode:
                raise subprocess.CalledProcessError(child.returncode, command)
        info = Accounting()
        if not kernel.QueryInformationJobObject(job, 8, c.byref(info), c.sizeof(info), None):
            raise c.WinError(c.get_last_error())
        if info.active:
            raise RuntimeError(f'测量结束仍有 {info.active} 个进程')
        return dict(coverage='job', treeCpuUs=(info.user + info.kernel) // 10,
                    userUs=info.user // 10, systemUs=info.kernel // 10, processes=info.total,
                    readBytes=info.read_bytes, writeBytes=info.write_bytes)
    finally:
        kernel.CloseHandle(job)


def posix(command):
    import resource
    subprocess.run(command, check=True)
    # 只涵盖已等待的子孙进程，不把脱离的任务计作已测。
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    user = round(usage.ru_utime * 1e6)
    system = round(usage.ru_stime * 1e6)
    return dict(coverage='waited', treeCpuUs=user + system, userUs=user, systemUs=system,
                maxRssBytes=usage.ru_maxrss * (1 if sys.platform == 'darwin' else 1024),
                inputBlocks=usage.ru_inblock, outputBlocks=usage.ru_oublock)


if __name__ == '__main__':
    if os.environ.get('RUNNER_ENVIRONMENT') != 'github-hosted':
        raise SystemExit('仅限 GitHub 托管 CI')
    output, *args = sys.argv[1:]
    start = time.monotonic_ns()
    row = (windows if os.name == 'nt' else posix)(args)
    row['elapsedMs'] = (time.monotonic_ns() - start) / 1e6
    row['oneCorePercent'] = row['treeCpuUs'] / (10 * row['elapsedMs'])
    row['commit'] = os.environ.get('GITHUB_SHA')
    if output == '-':
        print(json.dumps(row))
    else:
        Path(output).write_text(json.dumps(row, indent=2) + '\n', encoding='utf8')
