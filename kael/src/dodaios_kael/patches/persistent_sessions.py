"""Keep the web sessions across restarts and browser closes.

Upstream issues each login a random token held only in the server's memory
(``SurfaceSecurity._local_session_tokens``) and sets it as a session cookie with no
lifetime. Every restart of Dodaios, and every time a phone browser drops its session
cookies, sends the person back to the Control Key prompt.

Two changes, no upstream file touched:

* the set of issued tokens becomes a file-backed set (``<data dir>/kael/sessions.json``,
  owner-only, each token with its issue time, dropped after ``SESSION_DAYS``), loaded
  when the boundary starts, so a restart keeps the logins it had;
* the session cookie gets a ``Max-Age`` of the same length, so the browser keeps it.

``KAEL_PERSISTENT_SESSIONS=0`` keeps the shipped behaviour. To log every device out,
delete the file and restart.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import time
from pathlib import Path
from types import ModuleType

from dodaios_kael.paths import kael_file

log = logging.getLogger("dodaios_kael")

SESSION_DAYS = 30
SESSION_SECONDS = SESSION_DAYS * 86400


class PersistentTokens(set):
    """A set of session tokens that survives a restart (add and discard are written through)."""

    def __init__(self, path: Path, ttl: float = SESSION_SECONDS) -> None:
        super().__init__()
        self._path = path
        self._ttl = ttl
        self._issued: dict[str, float] = {}
        self._load()

    def _load(self) -> None:
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return
        except (OSError, ValueError):
            log.warning("kael sessions: unreadable %s, starting with none", self._path, exc_info=True)
            return
        now = time.time()
        for token, issued in (raw.items() if isinstance(raw, dict) else ()):
            if isinstance(token, str) and isinstance(issued, (int, float)) and now - issued < self._ttl:
                self._issued[token] = float(issued)
                super().add(token)

    def _save(self) -> None:
        now = time.time()
        for token in [t for t, issued in self._issued.items() if now - issued >= self._ttl]:
            self._issued.pop(token, None)
            super().discard(token)
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            handle, temp = tempfile.mkstemp(dir=self._path.parent, prefix=".sessions-")
            with os.fdopen(handle, "w", encoding="utf-8") as out:
                json.dump(self._issued, out)
            os.chmod(temp, 0o600)
            os.replace(temp, self._path)
        except OSError:
            log.warning("kael sessions: could not write %s", self._path, exc_info=True)

    def add(self, token: str) -> None:
        super().add(token)
        self._issued.setdefault(token, time.time())
        self._save()

    def discard(self, token: str) -> None:
        had = token in self._issued
        super().discard(token)
        self._issued.pop(token, None)
        if had:
            self._save()


def with_max_age(cookie: str) -> str:
    return cookie if "max-age" in cookie.lower() else f"{cookie}; Max-Age={SESSION_SECONDS}"


def apply(module: ModuleType) -> None:
    if os.environ.get("KAEL_PERSISTENT_SESSIONS") == "0":
        return

    build = module.build_set_cookie_header
    module.build_set_cookie_header = lambda token, secure: with_max_age(build(token, secure))

    init = module.SurfaceSecurity.__init__

    def __init__(self, *args, **kwargs) -> None:  # type: ignore[no-untyped-def]
        init(self, *args, **kwargs)
        self._local_session_tokens = PersistentTokens(kael_file("sessions.json"))

    module.SurfaceSecurity.__init__ = __init__
