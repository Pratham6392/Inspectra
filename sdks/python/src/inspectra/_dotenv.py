"""Tiny .env loader so `inspectra.init()` works with zero setup.

Only reads simple KEY=VALUE lines, never overrides variables already set in the
environment, and never fails: observability must not break the user's app.
"""

import os
from pathlib import Path
from typing import Optional


def find_dotenv(start: Optional[Path] = None, max_depth: int = 6) -> Optional[Path]:
    directory = (start or Path.cwd()).resolve()
    for _ in range(max_depth):
        candidate = directory / ".env"
        if candidate.is_file():
            return candidate
        if directory.parent == directory:
            return None
        directory = directory.parent
    return None


def load_dotenv(path: Optional[Path] = None) -> Optional[Path]:
    """Loads KEY=VALUE pairs from the nearest .env into os.environ (without overriding)."""
    path = path or find_dotenv()
    if path is None:
        return None
    try:
        for raw in path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            if line.startswith("export "):
                line = line[len("export ") :]
            key, _, value = line.partition("=")
            key, value = key.strip(), value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
                value = value[1:-1]
            if key and key not in os.environ:
                os.environ[key] = value
    except OSError:
        return None
    return path
