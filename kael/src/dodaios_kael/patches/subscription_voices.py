"""Adds the GPT-Live voices ChatGPT lists for this account to the subscription voice list.

Source: GET chatgpt.com/backend-api/settings/voices?voice_mode=wingman (2026-12-04);
each one opened a call. Callers read ``SUBSCRIPTION_VOICES`` at call time.
"""

from __future__ import annotations

from types import ModuleType

EXTRA_VOICES = (
    "rivage", "aube", "bubbie", "rio", "viola", "sonna", "miko", "neer", "leher",
    "rindo", "himari", "hanul", "haetsal", "faro", "tonada", "tinta", "arrullo",
)


def apply(module: ModuleType) -> None:
    shipped = tuple(module.SUBSCRIPTION_VOICES)
    module.SUBSCRIPTION_VOICES = shipped + tuple(v for v in EXTRA_VOICES if v not in shipped)
