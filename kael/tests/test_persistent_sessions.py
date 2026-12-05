"""Persistent sessions patch: a login survives a restart and the cookie outlives the browser."""

from __future__ import annotations

import json
import time
from pathlib import Path

import dodaios_kael.boot  # noqa: F401  (installs the patches before Dodaios loads)
import pytest
from dodaios_kael.patches import persistent_sessions as ps

from dodaios.ui.web import surface_security


def test_tokens_are_written_through_and_reloaded(tmp_path: Path) -> None:
    path = tmp_path / "kael" / "sessions.json"
    first = ps.PersistentTokens(path)
    first.add("tok-1")
    first.add("tok-2")
    first.discard("tok-2")
    assert oct(path.stat().st_mode & 0o777) == "0o600"
    second = ps.PersistentTokens(path)
    assert "tok-1" in second and "tok-2" not in second


def test_expired_and_unreadable_entries_are_dropped(tmp_path: Path) -> None:
    path = tmp_path / "sessions.json"
    path.write_text(json.dumps({"old": time.time() - ps.SESSION_SECONDS - 5, "new": time.time(), "bad": "x"}))
    tokens = ps.PersistentTokens(path)
    assert set(tokens) == {"new"}
    path.write_text("not json")
    assert set(ps.PersistentTokens(path)) == set()


def test_the_cookie_carries_a_lifetime() -> None:
    cookie = surface_security.build_set_cookie_header("abc_DEF-123", True)
    assert f"Max-Age={ps.SESSION_SECONDS}" in cookie
    assert cookie.count("Max-Age") == 1
    assert "HttpOnly" in cookie and "Secure" in cookie


def test_a_new_boundary_keeps_the_logins_of_the_last_one(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("JARVIS_DATA_DIR", str(tmp_path))
    first = surface_security.SurfaceSecurity(app=lambda *a: None)
    first._local_session_tokens.add("tok-live")
    restarted = surface_security.SurfaceSecurity(app=lambda *a: None)
    assert "tok-live" in restarted._local_session_tokens
