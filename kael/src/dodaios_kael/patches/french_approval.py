"""Lets a spoken French "oui" approve a pending action in a live call.

Upstream classifies approvals in de/en/es/pt only, so "Oui" was refused twice
in a live call (2026-12-04). Adds French go-ahead words and accepts the turn
when one of the plain French yes words is in it.
"""

from __future__ import annotations

import re
from types import ModuleType

FRENCH_GO_AHEAD = frozenset({
    "oui", "ouais", "d", "accord", "vas", "y", "confirme", "lance", "envoie",
    "fais", "le", "bien", "sûr", "absolument",
})
FRENCH_YES = frozenset({"oui", "ouais", "accord", "confirme", "sûr", "absolument"})


def _owner_of_user_approved(module: ModuleType) -> type:
    for value in vars(module).values():
        if isinstance(value, type) and "_user_approved" in vars(value):
            return value
    raise LookupError("no class defines _user_approved in dodaios.live.tools")


def apply(module: ModuleType) -> None:
    module._GO_AHEAD_WORDS = frozenset(module._GO_AHEAD_WORDS) | FRENCH_GO_AHEAD
    owner = _owner_of_user_approved(module)
    shipped = owner._user_approved

    def _user_approved(self) -> bool:  # noqa: ANN001
        if shipped(self):
            return True
        words = re.sub(r"[^\w\s]", " ", self.user_text.casefold()).split()
        if not words or any(w not in module._GO_AHEAD_WORDS for w in words):
            return False
        return bool(FRENCH_YES.intersection(words))

    owner._user_approved = _user_approved
