"""Applies each Kael patch right after its target Dodaios module is imported.

Loaded by ``dodaios_kael.pth`` at interpreter start. It imports nothing from
Dodaios itself: a meta-path finder waits for the target module, lets it load
normally, then calls the patch. Boot cost stays a dictionary lookup per import.
Set ``DODAIOS_KAEL_DISABLE=1`` to start Dodaios without any patch.
"""

from __future__ import annotations

import importlib.abc
import importlib.machinery
import logging
import os
import sys
from collections.abc import Callable
from types import ModuleType

from dodaios_kael.patches import PATCHES

log = logging.getLogger("dodaios_kael")
APPLIED: list[str] = []


class _PatchingLoader(importlib.abc.Loader):
    def __init__(self, inner: importlib.abc.Loader, patch: Callable[[ModuleType], None]) -> None:
        self._inner = inner
        self._patch = patch

    def create_module(self, spec: importlib.machinery.ModuleSpec) -> ModuleType | None:
        return self._inner.create_module(spec)

    def exec_module(self, module: ModuleType) -> None:
        self._inner.exec_module(module)
        try:
            self._patch(module)
            APPLIED.append(module.__name__)
        except Exception:
            # A patch that no longer fits the upstream code must not stop Dodaios.
            log.exception("kael: patch for %s failed; module left as shipped", module.__name__)


class _PatchingFinder(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path, target=None):  # noqa: ANN001, ANN201
        patch = PATCHES.get(fullname)
        if patch is None:
            return None
        spec = importlib.machinery.PathFinder.find_spec(fullname, path)
        if spec is None or spec.loader is None:
            return None
        spec.loader = _PatchingLoader(spec.loader, patch)
        return spec


def install() -> None:
    if os.environ.get("DODAIOS_KAEL_DISABLE") == "1":
        return
    if any(isinstance(f, _PatchingFinder) for f in sys.meta_path):
        return
    sys.meta_path.insert(0, _PatchingFinder())


install()
