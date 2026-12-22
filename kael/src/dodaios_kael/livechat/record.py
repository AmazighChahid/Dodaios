"""What each live call had the chat do, for the transcript that is filed after it."""

from __future__ import annotations

from collections import OrderedDict
from typing import Final

_CALLS_KEPT: Final[int] = 32

#: ``(message posted, words heard)`` of every request, by call id.
_carried: OrderedDict[str, list[tuple[str, str]]] = OrderedDict()


def add(call_id: str, message: str, heard: str) -> None:
    _carried.setdefault(call_id, []).append((message, heard))
    while len(_carried) > _CALLS_KEPT:
        _carried.popitem(last=False)


def carried(call_id: str) -> list[tuple[str, str]]:
    return list(_carried.get(call_id, ()))
