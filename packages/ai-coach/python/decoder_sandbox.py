import ctypes
import errno
import os
import resource
import sys


def restrict_network():
    seccomp = ctypes.CDLL("libseccomp.so.2")
    seccomp.seccomp_init.argtypes = [ctypes.c_uint32]
    seccomp.seccomp_init.restype = ctypes.c_void_p
    seccomp.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    seccomp.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    seccomp.seccomp_load.argtypes = [ctypes.c_void_p]
    seccomp.seccomp_release.argtypes = [ctypes.c_void_p]
    ctx = seccomp.seccomp_init(0x7fff0000)
    if not ctx:
        raise OSError("seccomp init failed")
    try:
        deny = 0x00050000 | errno.EPERM
        for name in (b"socket", b"socketcall", b"socketpair", b"connect", b"io_uring_setup"):
            syscall = seccomp.seccomp_syscall_resolve_name(name)
            if name == b"socket" and syscall < 0:
                raise OSError("cannot resolve socket")
            if syscall >= 0 and seccomp.seccomp_rule_add(ctx, deny, syscall, 0) != 0:
                raise OSError("seccomp rule failed")
        if seccomp.seccomp_load(ctx) != 0:
            raise OSError("seccomp load failed")
    finally:
        seccomp.seccomp_release(ctx)


def restrict_files(paths, output_dirs=()):
    # Linux Landlock syscall numbers from the x86-64 and arm64 UAPI.
    if os.uname().machine not in ("x86_64", "aarch64"):
        raise OSError("Landlock architecture unsupported")
    libc = ctypes.CDLL(None, use_errno=True)
    abi = libc.syscall(444, 0, 0, 1)
    if abi < 3:
        raise OSError("Landlock ABI 3 required")
    rights = ctypes.c_uint64((1 << 15) - 1)
    fd = libc.syscall(444, ctypes.byref(rights), ctypes.sizeof(rights), 0)
    if fd < 0:
        raise OSError("Landlock ruleset failed")

    class PathRule(ctypes.Structure):
        _pack_ = 1
        _fields_ = [("allowed_access", ctypes.c_uint64), ("parent_fd", ctypes.c_int32)]

    try:
        file_read = 1 << 2
        output_write = sum(1 << bit for bit in (1, 5, 8, 13, 14))
        for path, access in [*((p, file_read) for p in paths), *((p, output_write) for p in output_dirs)]:
            target = os.open(path, os.O_PATH | os.O_NOFOLLOW)
            try:
                rule = PathRule(access, target)
                if libc.syscall(445, fd, 1, ctypes.byref(rule), 0) != 0:
                    raise OSError("Landlock path rule failed")
            finally:
                os.close(target)
        if libc.prctl(38, 1, 0, 0, 0) != 0 or libc.syscall(446, fd, 0) != 0:
            raise OSError("Landlock restriction failed")
    finally:
        os.close(fd)


def limit_resources():
    if sys.platform != "linux" or os.geteuid() == 0:
        raise OSError("a non-root Linux decoder is required")
    for kind, value in ((resource.RLIMIT_CPU, 90), (resource.RLIMIT_AS, 3 * 1024**3),
                        (resource.RLIMIT_FSIZE, 512 * 1024**2), (resource.RLIMIT_NOFILE, 128),
                        (resource.RLIMIT_CORE, 0)):
        _, hard = resource.getrlimit(kind)
        limit = min(hard, value) if hard != resource.RLIM_INFINITY else value
        resource.setrlimit(kind, (limit, limit))
    restrict_network()
