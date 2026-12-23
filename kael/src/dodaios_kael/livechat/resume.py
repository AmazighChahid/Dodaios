"""What a new call knows of the work the person asked for before it.

The app starts a call with the chat's history. That history holds what was said
on earlier calls, but not what became of it: a request runs in its topic branch,
and its answer stays there. So a call also gets a short record of the work: what
is under way, what waits for the person, what finished since they last spoke.

A call that starts right after another one can be faster than the app files the
transcript of the first; until then the words are handed over from here.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from typing import Any, Final

from dodaios_kael.livechat.watch import DONE, FAILED, RUNNING, STOPPED, WAITING

log = logging.getLogger("dodaios_kael")

#: Its turn closed, and the agents it sent out still work.
AGENTS: Final[str] = "agents"
#: Finished work older than this is history, not news.
_RECENT_MS: Final[int] = 12 * 3_600_000
_TOPICS_READ: Final[int] = 8
#: A quarter of the smallest history budget: a longer entry would be cut (``seed_messages``).
_RECORD_TOKENS: Final[int] = 850
_REQUEST_CHARS: Final[int] = 160
_REPLY_CHARS: Final[int] = 300
_KINDS: Final[tuple[str, ...]] = (
    "user_message", "turn_started", "assistant_text", "turn_finished", "notice",
)


@dataclass(slots=True, eq=False)
class Asked:
    """One request of the person in the chat, and how far it got."""

    text: str
    session_id: str
    title: str
    since_ms: int
    state: str = WAITING
    turn_id: str = ""
    queue_id: str = ""
    ended_ms: int = 0
    reply: str = ""
    #: The agents that still work on it after its turn.
    agents: list[str] = field(default_factory=list)

    @property
    def open(self) -> bool:
        return self.state in (WAITING, RUNNING, AGENTS)


# ------------------------------------------------------------- the last call

#: ``call id -> (chat, what was said)`` of calls that ended and are not filed yet.
_ending: dict[str, tuple[str, list[dict[str, Any]]]] = {}


def call_ended(call_id: str, chat_id: str, fragments: list[dict[str, Any]]) -> None:
    if fragments:
        _ending[call_id] = (chat_id, fragments)


def call_filed(call_id: str) -> None:
    """The transcript is in the chat: its history has it from now on."""
    _ending.pop(call_id, None)


def unfiled(chat_id: str) -> list[dict[str, Any]]:
    return [
        {"role": part["role"], "delta": part["delta"]}
        for chat, fragments in list(_ending.values())
        if chat == chat_id
        for part in fragments
    ]


# ------------------------------------------------------------------ the work


def _flat(text: Any) -> str:
    return " ".join(str(text or "").split())


def _short(text: str, size: int) -> str:
    flat = _flat(text)
    return flat if len(flat) <= size else flat[: size - 1].rstrip() + "…"


def requests_of(svc: Any, session_id: str, title: str = "") -> list[Asked]:
    """What the person asked for in one chat session, oldest first."""
    asked: list[Asked] = []
    queued: dict[str, Asked] = {}
    current: Asked | None = None
    for event in svc.store.list_events_of(session_id, _KINDS):
        kind = event.get("kind")
        payload = event.get("payload") or {}
        if payload.get("agent_id") or payload.get("voice_transcript"):
            continue  # a sub-agent's own conversation; what was said on a call
        stamp = int(event.get("ts_ms") or 0)
        if kind == "notice":
            queue_id = str(payload.get("queue_id") or "")
            if payload.get("kind") == "message_queued":
                queued[queue_id] = Asked(
                    _flat(payload.get("text")), session_id, title, stamp, queue_id=queue_id
                )
            elif payload.get("kind") == "message_dequeued":
                queued.pop(queue_id, None)
        elif kind == "user_message":
            if payload.get("steered"):
                continue
            text = _flat(payload.get("typed") or payload.get("text"))
            if payload.get("origin") == "background":
                # The agents of an earlier request reported: it goes on where it was.
                start = text.rstrip("…").strip()
                current = next(
                    (one for one in reversed(asked) if start and one.text.startswith(start)), None
                )
            elif payload.get("origin"):
                current = None  # the app's own message
            else:
                current = Asked(text, session_id, title, stamp)
                asked.append(current)
        elif current is None:
            continue
        elif kind == "turn_started":
            current.turn_id = str(payload.get("turn_id") or "")
            current.state = RUNNING
        elif kind == "assistant_text":
            current.reply = str(payload.get("text") or "") or current.reply
        elif kind == "turn_finished":
            status = str(payload.get("status") or "done")
            current.state = {"done": DONE, "cancelled": STOPPED}.get(status, FAILED)
            current.ended_ms = stamp
            if current.state == FAILED:
                current.reply = str(payload.get("error") or "") or current.reply
    running = bool(svc.is_running(session_id))
    parked = {item.turn_id: item.names() for item in svc.parked_work.running(session_id)}
    for one in asked:
        if one.turn_id in parked:
            one.state, one.agents = AGENTS, parked[one.turn_id]
        elif one.open and not (running and one is asked[-1]):
            one.state = STOPPED  # cut off by a restart, or read by a turn that is over
    return [*asked, *queued.values()]


def work(svc: Any, chat_id: str) -> list[Asked]:
    """The requests of a call's chat: with the main conversation, those of its topics too."""
    from dodaios_kael.topics import service as topics
    from dodaios_kael.topics.store import get_store

    if not topics.is_main(svc, chat_id):
        return requests_of(svc, chat_id)
    store = get_store()
    since = int(time.time() * 1000) - _RECENT_MS
    cleared = store.cleared_ms(chat_id)

    def busy(session_id: str) -> bool:
        return bool(svc.is_running(session_id) or svc.parked_work.running(session_id))

    recent = [
        topic for topic in store.topics(chat_id)
        if topic.created_ms > cleared and (topic.updated_ms > since or busy(topic.session_id))
    ]
    recent.sort(key=lambda topic: (busy(topic.session_id), topic.updated_ms), reverse=True)
    found = requests_of(svc, chat_id)
    for topic in recent[:_TOPICS_READ]:
        found += requests_of(svc, topic.session_id, topic.title)
    return [one for one in found if one.since_ms > cleared]


def _last_call_ms(svc: Any, chat_id: str) -> int:
    for event in reversed(svc.store.list_events_of(chat_id, ("turn_finished",))):
        if (event.get("payload") or {}).get("voice_transcript"):
            return int(event.get("ts_ms") or 0)
    return 0


def _ago(ms: int) -> str:
    minutes = max(0, ms) // 60_000
    if minutes < 1:
        return "less than a minute"
    return f"{minutes} min" if minutes < 90 else f"{round(minutes / 60)} h"


def _cards(svc: Any, session_id: str) -> str:
    """What the chat asks the person there, in a word; "" for nothing."""
    if svc.pending_questions(session_id):
        return "a question"
    if svc.pending_approvals(session_id):
        return "a permission"
    return "an access" if svc.pending_credential_requests(session_id) else ""


def record(svc: Any, chat_id: str, found: list[Asked]) -> str:
    """Where the work stands, for the voice model: the most pressing first."""
    from dodaios.core.live_limits import estimated_tokens

    now = int(time.time() * 1000)
    last_call = _last_call_ms(svc, chat_id)
    lines: list[str] = []
    under_way = sorted((one for one in found if one.open), key=lambda one: -one.since_ms)
    for one in under_way:
        line = f'- Under way for {_ago(now - one.since_ms)}: "{_short(one.text, _REQUEST_CHARS)}"'
        card = _cards(svc, one.session_id) if one.state == RUNNING else ""
        if card:
            line += f". It waits for the user: {card} in the chat"
        elif one.state == WAITING:
            line += ". It starts once the request before it is done"
        elif one.agents:
            line += f". Agents work on it: {_short(', '.join(one.agents), 80)}"
        lines.append(line + ".")
    if not under_way:
        lines.append("- Nothing is under way.")
    over = [
        one for one in found
        if one.state in (DONE, FAILED) and one.ended_ms > now - _RECENT_MS
    ]
    for one in sorted(over, key=lambda one: -one.ended_ms):
        when = f"{_ago(now - one.ended_ms)} ago"
        if last_call and one.ended_ms > last_call:
            when += ", since the last call"
        how = "Failed" if one.state == FAILED else "Finished"
        lines.append(
            f'- {how} {when}: "{_short(one.text, _REQUEST_CHARS)}". '
            f"Outcome: {_short(one.reply, _REPLY_CHARS) or 'nothing was written.'}"
        )
    text = (
        "[Record kept by Dodaios, not said by the user: the work they asked for in the chat, "
        "as this call starts.]"
    )
    for line in lines:
        if estimated_tokens(f"{text}\n{line}") > _RECORD_TOKENS:
            break
        text += "\n" + line
    return text


# ------------------------------------------------------------------ one call


def chat_of(call_id: str) -> tuple[Any, str]:
    """The chat service and the conversation a call belongs to; ``(None, "")`` without one."""
    from dodaios.agent_chat.app_service import service_from_state
    from dodaios.agent_chat.voice_mirror import VoiceChatMirror
    from dodaios.core.runtime_refs import get_web_app

    app = get_web_app()
    svc = service_from_state(app.state) if app is not None else None
    if svc is None:
        return None, ""
    session = VoiceChatMirror._target_session(svc, call_id)  # noqa: SLF001 - where it is filed
    return (svc, session.session_id) if session is not None else (None, "")


def context(call_id: str, history: list[dict[str, Any]], said: list[dict[str, Any]]) -> list[dict]:
    """``history`` with the call that is not filed yet, and the record of the work.

    Blocking (SQLite): call it off the event loop.
    """
    svc, chat_id = chat_of(call_id)
    if svc is None:
        return [*history, *said]
    # As the person's, like the summary of the conversation: beside the last
    # reply, it would be one entry with it and push its words out.
    text = record(svc, chat_id, work(svc, chat_id))
    return [*history, *said, {"role": "user", "delta": text}]
