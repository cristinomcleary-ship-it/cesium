"""Observe workers across service restarts without terminating or guessing process IDs."""
from __future__ import annotations
from contextlib import contextmanager
import os
from pathlib import Path


ACTIVE = {"QUEUED", "RUNNING"}


@contextmanager
def worker_lease(folder: Path):
    # The OS releases this per-job lock even on abnormal termination. Do not
    # delete the marker: replacing a locked file would create a second identity.
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / "worker.lock").open("a+b") as stream:
        stream.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def worker_alive(folder: Path) -> bool:
    if not (folder / "worker.lock").is_file():
        return False
    try:
        with worker_lease(folder):
            return False
    except OSError:
        # An occupied or inaccessible lease is not proof that the worker exited.
        return True
