"""Replacing tracked files whole: one atomic write, one all-or-nothing batch."""
from __future__ import annotations

import os
import tempfile
from pathlib import Path


def atomic_write(path: str | os.PathLike[str], value: str | bytes) -> None:
    """Replace a file in one step, keeping its mode (0644 for a new one).

    mkstemp creates its file private to the user; without the chmod every
    regenerated page became unreadable to any other account serving it.
    """
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=f".{target.name}.", dir=target.parent)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(value.encode("utf-8") if isinstance(value, str) else value)
        os.chmod(temporary, target.stat().st_mode & 0o777 if target.exists() else 0o644)
        os.replace(temporary, target)
    finally:
        Path(temporary).unlink(missing_ok=True)


def snapshot(paths) -> dict[Path, bytes | None]:
    """What each file holds now; None where there is none."""
    return {Path(path): Path(path).read_bytes() if Path(path).exists() else None for path in paths}


def restore(before: dict[Path, bytes | None]) -> None:
    """Put a snapshot back, touching only what has changed since."""
    for path, value in before.items():
        if value is None:
            path.unlink(missing_ok=True)
        elif not path.exists() or path.read_bytes() != value:
            atomic_write(path, value)


def install(outputs: dict[Path, bytes]) -> None:
    """Write every file, or leave them all as they were."""
    before = snapshot(outputs)
    try:
        for path, value in outputs.items():
            if before[Path(path)] != value:
                atomic_write(path, value)
    except BaseException:
        restore(before)
        raise
