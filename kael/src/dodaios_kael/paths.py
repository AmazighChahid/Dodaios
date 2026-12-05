"""Where Kael keeps its own files: ``<Dodaios data dir>/kael/``."""

from __future__ import annotations

import os
from pathlib import Path


def data_dir() -> Path:
    """Dodaios's data directory (``JARVIS_DATA_DIR`` wins)."""
    env = os.environ.get("JARVIS_DATA_DIR", "").strip()
    if env:
        return Path(env)
    from dodaios.core.config import DATA_DIR

    return Path(DATA_DIR)


def kael_file(*parts: str) -> Path:
    return data_dir().joinpath("kael", *parts)
