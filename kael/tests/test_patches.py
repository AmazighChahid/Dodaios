"""Checks every Kael patch against the Dodaios installed in this venv.

Run after each upstream update: python -m pytest kael/tests
A failure means the upstream module changed and the patch must follow it.
"""

from __future__ import annotations

import importlib

import dodaios_kael.boot as boot
from dodaios_kael.patches import PATCHES


def test_every_patch_applied():
    for name in PATCHES:
        importlib.import_module(name)
    assert sorted(set(boot.APPLIED)) == sorted(PATCHES)


def test_subscription_voices_extended():
    module = importlib.import_module("dodaios.plugins.realtime.openai_subscription_live")
    assert "arbor" in module.SUBSCRIPTION_VOICES
    assert "rivage" in module.SUBSCRIPTION_VOICES


def test_french_yes_approves():
    module = importlib.import_module("dodaios.live.tools")
    owner = next(v for v in vars(module).values() if isinstance(v, type) and "_user_approved" in vars(v))
    probe = owner.__new__(owner)
    cases = (("Oui", True), ("oui, vas-y", True), ("non", False), ("oui mais attends", False))
    for text, expected in cases:
        probe._recent_user = [text]  # what the user_text property reads
        assert owner._user_approved(probe) is expected, text
