"""ntfy notifications when a chat turn the person started is over.

``apply`` wraps ``dodaios.agent_chat.attention.install``: right after upstream
attaches its attention list to the chat service, a second event listener is
attached that watches ``turn_finished``. Every runner (our brain, the provider
loop, every CLI seat) ends in the service's ``_emit``, so one listener sees
them all. Only a turn the person started by typing counts, as for the "done"
notice of the attention list: routines and agent-to-agent chats stay quiet.

Settings live in ``<data dir>/kael/ntfy.toml`` (not in code), read once when
the service starts; no topic, no notification. ``KAEL_NTFY_TOPIC`` overrides
the file's topic.

    topic = "kael-3f9a..."            # required: anyone who knows it can read the notes
    server = "https://ntfy.sh"        # or a self-hosted ntfy
    token = ""                        # Bearer token for a protected topic
    min_seconds = 15                  # shorter turns stay quiet
    include_title = false             # put the chat's title in the note (it leaves the machine)
    click_url = ""                    # the app's address; a tap opens the chat that finished
    language = "fr"                   # fr | en
    notify_errors = true              # also tell when a turn ended in error

The listener runs inline on the chat's emitting path, so it only records and
schedules; the HTTP call is a task.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
import tomllib
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType
from typing import Any
from urllib.parse import quote

log = logging.getLogger("dodaios_kael")

DEFAULT_SERVER = "https://ntfy.sh"
SETTINGS_FILE = ("kael", "ntfy.toml")
SEND_TIMEOUT_S = 10.0
#: One note per chat within this window (a turn that restarts at once is one piece of news).
DEDUPE_S = 5.0

TEXTS: dict[str, dict[str, str]] = {
    "fr": {
        "title": "Chat terminé",
        "done": "Terminé en {duration}.",
        "error": "Arrêté sur une erreur après {duration}.",
    },
    "en": {
        "title": "Chat finished",
        "done": "Finished in {duration}.",
        "error": "Stopped on an error after {duration}.",
    },
}


@dataclass(frozen=True, slots=True)
class Settings:
    topic: str
    server: str = DEFAULT_SERVER
    token: str = ""
    min_seconds: float = 15.0
    include_title: bool = False
    click_url: str = ""
    language: str = "fr"
    notify_errors: bool = True


def data_dir() -> Path:
    env = os.environ.get("JARVIS_DATA_DIR", "").strip()
    if env:
        return Path(env)
    from dodaios.core.config import DATA_DIR

    return Path(DATA_DIR)


def load_settings(path: Path | None = None) -> Settings | None:
    """The settings, or None when no topic is set (the feature stays off)."""
    path = path or data_dir().joinpath(*SETTINGS_FILE)
    raw: dict[str, Any] = {}
    if path.is_file():
        try:
            raw = tomllib.loads(path.read_text(encoding="utf-8"))
        except (OSError, tomllib.TOMLDecodeError):
            log.exception("kael ntfy: could not read %s", path)
            return None
    topic = os.environ.get("KAEL_NTFY_TOPIC", "").strip() or str(raw.get("topic") or "").strip()
    if not topic:
        return None
    language = str(raw.get("language") or "fr")
    return Settings(
        topic=topic,
        server=str(raw.get("server") or DEFAULT_SERVER).rstrip("/"),
        token=str(raw.get("token") or ""),
        min_seconds=float(raw.get("min_seconds", 15)),
        include_title=bool(raw.get("include_title", False)),
        click_url=str(raw.get("click_url") or ""),
        language=language if language in TEXTS else "fr",
        notify_errors=bool(raw.get("notify_errors", True)),
    )


def agent_of(session_id: str) -> str | None:
    """The agent a ``society:`` chat belongs to (None for the assistant's own chat)."""
    try:
        from dodaios.society.surface import agent_id_of

        return agent_id_of(session_id)
    except Exception:  # noqa: BLE001 — a link to the front page is still a link
        return None


def format_duration(seconds: float) -> str:
    total = max(0, int(round(seconds)))
    minutes, secs = divmod(total, 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f"{hours} h {minutes:02d} min"
    if minutes:
        return f"{minutes} min {secs:02d} s"
    return f"{secs} s"


class NtfyNotifier:
    """Turns chat events into ntfy notes."""

    def __init__(self, settings: Settings, service: Any = None, sender: Any = None) -> None:
        self.settings = settings
        self.service = service
        self._send = sender or self._post
        #: Chats whose next turn the person started by typing.
        self._typed: set[str] = set()
        #: Running turns the person started: session id -> turn id.
        self._person_turns: dict[str, str] = {}
        self._recent: dict[str, float] = {}
        self._tasks: set[asyncio.Task[Any]] = set()

    def listener(self, session_id: str, event: dict[str, Any]) -> None:
        kind = event.get("kind")
        payload = event.get("payload") or {}
        if not isinstance(payload, dict):
            return
        if kind == "user_message":
            # An agent writing on the person's behalf (``author``) is not the person.
            if not payload.get("author"):
                self._typed.add(session_id)
        elif kind == "turn_started":
            if session_id in self._typed:
                self._typed.discard(session_id)
                self._person_turns[session_id] = str(payload.get("turn_id") or "")
            else:
                self._person_turns.pop(session_id, None)
        elif kind == "turn_finished":
            if session_id not in self._person_turns:
                return
            self._person_turns.pop(session_id, None)
            self._on_finished(session_id, payload)

    def _on_finished(self, session_id: str, payload: dict[str, Any]) -> None:
        status = str(payload.get("status") or "")
        if status == "done":
            outcome = "done"
        elif status == "error" and self.settings.notify_errors:
            outcome = "error"
        else:
            return  # cancelled by the person, or errors switched off
        seconds = float(payload.get("duration_ms") or 0) / 1000.0
        if seconds < self.settings.min_seconds:
            return
        now = time.monotonic()
        for key, when in list(self._recent.items()):
            if now - when > DEDUPE_S:
                self._recent.pop(key, None)
        if session_id in self._recent:
            return
        self._recent[session_id] = now
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:  # emitted off the loop: no note for this one
            return
        task = loop.create_task(self._notify(session_id, outcome, seconds), name="kael-ntfy")
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def message(self, session_id: str, outcome: str, seconds: float) -> dict[str, Any]:
        texts = TEXTS[self.settings.language]
        title = texts["title"]
        if self.settings.include_title:
            chat_title = self._chat_title(session_id)
            if chat_title:
                title = chat_title
        note: dict[str, Any] = {
            "topic": self.settings.topic,
            "title": title[:80],
            "message": texts[outcome].format(duration=format_duration(seconds)),
            "tags": ["white_check_mark" if outcome == "done" else "warning"],
            "priority": 3 if outcome == "done" else 4,
        }
        link = self.chat_link(session_id)
        if link:
            note["click"] = link
        return note

    def chat_link(self, session_id: str) -> str:
        """The address that opens the chat: the front page, on the agent's chat when it is one."""
        base = self.settings.click_url.rstrip("/")
        if not base:
            return ""
        link = f"{base}/?view=chats"
        agent = agent_of(session_id)
        return f"{link}&agent={quote(agent, safe='')}" if agent else link

    def _chat_title(self, session_id: str) -> str:
        try:
            session = self.service.store.get_session(session_id)
        except Exception:  # noqa: BLE001 — an unreadable chat gets the plain title
            return ""
        return " ".join(str(getattr(session, "title", "") or "").split())

    async def _notify(self, session_id: str, outcome: str, seconds: float) -> None:
        try:
            await self._send(self.message(session_id, outcome, seconds))
        except Exception:  # noqa: BLE001 — a notification problem never breaks the chat
            log.warning("kael ntfy: could not send the note", exc_info=True)

    async def _post(self, note: dict[str, Any]) -> None:
        import httpx

        headers = {"Authorization": f"Bearer {self.settings.token}"} if self.settings.token else {}
        async with httpx.AsyncClient(timeout=SEND_TIMEOUT_S) as client:
            response = await client.post(self.settings.server, json=note, headers=headers)
            response.raise_for_status()


def attach(service: Any, settings: Settings | None = None) -> NtfyNotifier | None:
    """Attach the notifier to a chat service (idempotent); None when no topic is set."""
    existing = getattr(service, "kael_ntfy", None)
    if isinstance(existing, NtfyNotifier):
        return existing
    settings = settings or load_settings()
    if settings is None:
        log.info("kael ntfy: no topic set, notifications are off")
        return None
    notifier = NtfyNotifier(settings, service)
    service.add_event_listener(notifier.listener)
    service.kael_ntfy = notifier
    log.info("kael ntfy: notifying %s/%s", settings.server, "<topic>")
    return notifier


def apply(module: ModuleType) -> None:
    original = module.install

    def install(service: Any, *args: Any, **kwargs: Any) -> Any:
        attention = original(service, *args, **kwargs)
        try:
            attach(service)
        except Exception:  # noqa: BLE001 — without ntfy the chat and the attention list work
            log.exception("kael ntfy: not attached")
        return attention

    install.__wrapped__ = original  # type: ignore[attr-defined]
    module.install = install
