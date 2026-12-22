"""Topic branches of the assistant's main conversation.

The person often runs several subjects in the one conversation. Each subject
gets a **branch**: a chat session of its own on the conversation's seat (folder,
model, stance, "always allow"), registered as a side thread of the main
conversation so it stays out of every chat list and answers as the lead. A
message sent to the main conversation is routed (:mod:`.routing`) into the
branch of its subject, where it runs or queues on its own: work in one branch
never holds up a message for another.

The main conversation keeps:

* one ``kael_topic_message`` notice per routed message: the message and the
  label of its branch, which the person can move (:func:`move_message`);
* one ``kael_topic_question`` notice per message the router was unsure about:
  "topic X or a new subject?", answered with one tap (:func:`answer_question`);
  the person may also pick any other open topic of the conversation.
  The message waits in the store until then; unanswered after
  :data:`ASK_WAIT_S`, or when the person sends their next message, it goes to
  topic X, where it would have gone by default (:func:`settle_questions`);
* in every one of its turns, a digest of each branch (:func:`main_note`): title,
  state and the last exchanges, so it answers "where are we on X" from the
  branch itself, and the routes to read a whole branch or act in one.

A branch's first turn starts on a brief of the main conversation (as a side
thread does); its later turns are its own conversation.

The person can archive a branch (:func:`archive_topic`): its chip goes, the
router never sends a new message there (a message on that subject opens a new
branch), and the digest leaves it out once it stops working. Nothing is
deleted or stopped: its messages stay in the merged thread, and work running
there goes on.

A message already answered can be put under another topic without running it
again (:func:`reclassify_message`): its exchange (the message and every turn
that answered it) stays in the chat session where it ran, and the store records
that range of events under its new topic. The merged thread draws it in the new
topic's colour, and every reader of a topic (its card, the digest, the router)
reads it there (:func:`topic_events`). A message still waiting or running moves
as before (:func:`move_message`): it runs again in its new branch.

The person can clear the whole conversation (:func:`clear_conversation`): the
model starts fresh (no earlier exchange in the next turn), every branch is
archived, a message still waiting on a question is dropped unsent, and the
thread shows nothing from before (``cleared_ms`` in :func:`overview`); the
digest leaves out every branch opened before the clear. Nothing is deleted and
nothing is stopped: every chat session stays in the archive, and a branch still
working finishes its work.
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Final

from dodaios_kael.topics import routing
from dodaios_kael.topics.store import RoutedMessage, Topic, TopicQuestion, get_store, now_ms

log = logging.getLogger("dodaios_kael")

#: Status of a branch's row in ``agent_chat_side_threads`` (never ``running``,
#: so the side-thread recovery and the "running beside you" note leave it alone).
BRANCH_STATUS: Final[str] = "topic"
#: Notice kinds; mirrored in ``frontend/src/kael/topics/topicNotices.ts``.
MESSAGE_NOTICE: Final[str] = "kael_topic_message"
MOVED_NOTICE: Final[str] = "kael_topic_moved"
MOVED_OUT_NOTICE: Final[str] = "kael_topic_moved_out"
QUESTION_NOTICE: Final[str] = "kael_topic_question"
#: How long a question waits for the person before the message goes to topic X (seconds).
ASK_WAIT_S: Final[float] = 10 * 60.0
#: Card states.
RUNNING, WAITING, BLOCKED, DONE = "running", "waiting", "blocked", "done"

_LINE_CHARS: Final[int] = 180
_TAIL_EVENTS: Final[int] = 120
_DIGEST_TOPICS: Final[int] = 8
_DIGEST_CHARS: Final[int] = 1_600
_READ_CHARS: Final[int] = 24_000
_RECENT_FOR_ROUTING: Final[int] = 4
#: What a placed exchange is read from in the session where it ran (no tool output).
_SPAN_KINDS: Final[tuple[str, ...]] = (
    "user_message",
    "assistant_text",
    "turn_started",
    "turn_finished",
)
#: What locating an exchange reads: messages, turns, and the queue's notices.
_LOCATE_KINDS: Final[tuple[str, ...]] = ("user_message", "turn_started", "notice")


# ------------------------------------------------------------------ reading


def is_main(svc: Any, session_id: str) -> bool:
    """Whether ``session_id`` is the assistant's one conversation (the lead's)."""
    from dodaios.agent_chat.lead import is_lead

    try:
        return bool(is_lead(svc, session_id))
    except Exception:  # noqa: BLE001 - an unreadable lead pointer: an ordinary chat
        log.debug("kael topics: lead check failed for %s", session_id, exc_info=True)
        return False


def _events(svc: Any, session_id: str, tail: int = _TAIL_EVENTS) -> list[dict[str, Any]]:
    try:
        return list(svc.store.list_events(session_id, tail=tail))
    except Exception:  # noqa: BLE001 - a branch whose log cannot be read shows as empty
        log.warning("kael topics: events of %s not read", session_id, exc_info=True)
        return []


def exchanges(events: list[dict[str, Any]]) -> list[tuple[str, str, int]]:
    """``(who, text, ts_ms)`` of what was said: the person's messages and the answers."""
    said: list[tuple[str, str, int]] = []
    for event in events:
        payload = event.get("payload") or {}
        if payload.get("agent_id"):
            continue  # a sub-agent's own conversation
        kind = event.get("kind")
        text = str(payload.get("text") or "").strip()
        if not text:
            continue
        stamp = int(event.get("ts_ms") or 0)
        if kind == "user_message":
            said.append(("person", text, stamp))
        elif kind == "assistant_text":
            if said and said[-1][0] == "assistant":
                said[-1] = ("assistant", said[-1][1] + "\n\n" + text, stamp)
            else:
                said.append(("assistant", text, stamp))
    return said


def useful_line(text: str) -> str:
    """The last line of an answer that says something, without markdown marks."""
    for raw in reversed(text.splitlines()):
        line = re.sub(r"^[\s>#*\-•\d.)]+", "", raw).strip()
        line = re.sub(r"[*_`]+", "", line).strip()
        if len(line) >= 3 and not line.startswith(("```", "|---", "---")):
            return line if len(line) <= _LINE_CHARS else line[: _LINE_CHARS - 1] + "…"
    return ""


def _last_turn_status(events: list[dict[str, Any]]) -> str:
    for event in reversed(events):
        payload = event.get("payload") or {}
        if event.get("kind") == "turn_finished" and not payload.get("agent_id"):
            return str(payload.get("status") or "")
    return ""


def _pending(svc: Any, session_id: str) -> bool:
    """A card in the branch waits for the person (approval, question, credential)."""
    for name in ("pending_approvals", "pending_questions", "pending_credential_requests"):
        read = getattr(svc, name, None)
        if not callable(read):
            continue
        try:
            if read(session_id):
                return True
        except Exception:  # noqa: BLE001 - a card source that cannot be read counts as none
            log.debug("kael topics: %s of %s not read", name, session_id, exc_info=True)
    return False


def _waiting_queue(svc: Any, session_id: str) -> bool:
    from dodaios.agent_chat.send_queue import has_waiting

    try:
        return bool(has_waiting(svc, session_id))
    except Exception:  # noqa: BLE001 - no queue state: nothing waits
        return False


def card(svc: Any, topic: Topic, events: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """One branch as the main conversation shows it: title, state, last useful line."""
    events = topic_events(svc, topic) if events is None else events
    said = exchanges(events)
    running = bool(svc.is_running(topic.session_id)) or _waiting_queue(svc, topic.session_id)
    last_answer = next((text for who, text, _ in reversed(said) if who == "assistant"), "")
    last_said = said[-1] if said else None
    status = _last_turn_status(events)
    if _pending(svc, topic.session_id):
        state = WAITING
    elif running:
        state = RUNNING
    elif status and status not in ("done", "cancelled"):
        state = BLOCKED
    elif (
        last_said is not None
        and last_said[0] == "assistant"
        and useful_line(last_answer).endswith("?")
    ):
        state = WAITING
    else:
        state = DONE
    line = useful_line(last_answer) if last_answer else ""
    if not line and last_said is not None:
        line = useful_line(last_said[1])
    return {
        "topic_id": topic.topic_id,
        "session_id": topic.session_id,
        "title": topic.title,
        "state": state,
        "last_line": line,
        "last_from": "assistant" if last_answer else ("person" if last_said else ""),
        "updated_ms": max(topic.updated_ms, last_said[2] if last_said else 0),
        "created_ms": topic.created_ms,
        "archived": topic.archived,
    }


def overview(svc: Any, parent_id: str) -> dict[str, Any]:
    """Every branch of a conversation as cards, and where each routed message went."""
    store = get_store()
    topics = store.topics(parent_id)
    placed = placements(svc, parent_id)
    cards = [card(svc, topic, topic_events(svc, topic, placed)) for topic in topics]
    cards.sort(key=lambda item: item["updated_ms"], reverse=True)
    titles = {topic.topic_id: topic.title for topic in topics}
    messages = {
        message.message_id: {
            "topic_id": message.topic_id,
            "title": titles.get(message.topic_id, ""),
            "moved": bool(message.moved_from),
        }
        for message in store.messages(parent_id)
    }
    # A question the person answered (or that took its default) is a routed
    # message under the question's id: its card turns into the message's label.
    # ``placements``: exchanges drawn under another topic than the session they
    # ran in (the thread colours them by this; ``to_seq`` 0 = still open).
    # ``cleared_ms``: the thread shows nothing from before it, and no branch opened before it.
    return {
        "session_id": parent_id,
        "cleared_ms": store.cleared_ms(parent_id),
        "topics": cards,
        "messages": messages,
        "placements": [
            {
                "message_id": span.message_id,
                "session_id": span.placed_session,
                "from_seq": span.placed_from,
                "to_seq": span.placed_to,
                "text": span.text,
                "topic_id": span.topic_id,
            }
            for span in placed
        ],
    }


def transcript(events: list[dict[str, Any]], max_chars: int) -> str:
    """What was said in a branch, newest last, cut from the front to ``max_chars``."""
    lines = [
        f"{'Person' if who == 'person' else 'You'}: {text}" for who, text, _ in exchanges(events)
    ]
    out = "\n\n".join(lines)
    return out if len(out) <= max_chars else "…" + out[-max_chars:]


def read_topic(svc: Any, topic: Topic, max_chars: int = _READ_CHARS) -> dict[str, Any]:
    events = topic_events(svc, topic, tail=2_000)
    return {**card(svc, topic, events), "transcript": transcript(events, max_chars)}


# ------------------------------------------------- reclassified exchanges


def _said_text(payload: dict[str, Any]) -> str:
    """What the person wrote, as their bubble shows it (``typed`` without the files' text)."""
    typed = payload.get("typed")
    if isinstance(typed, str) and typed.strip():
        return typed.strip()
    return str(payload.get("text") or "").strip()


def _is_user_message(event: dict[str, Any]) -> bool:
    """A message that opens a turn of this chat (not one steered into a running turn)."""
    payload = event.get("payload") or {}
    return (
        event.get("kind") == "user_message"
        and not payload.get("steered")
        and not payload.get("agent_id")
    )


def _is_person(event: dict[str, Any]) -> bool:
    """A message the person wrote (a background result reopens an earlier request instead)."""
    return _is_user_message(event) and (event.get("payload") or {}).get("origin") != "background"


def _span_of(spans: list[RoutedMessage], seq: int) -> RoutedMessage | None:
    for span in spans:
        if seq >= span.placed_from and (not span.placed_to or seq < span.placed_to):
            return span
    return None


def attribute(
    events: list[dict[str, Any]], default: str, spans: list[RoutedMessage]
) -> list[tuple[str, dict[str, Any]]]:
    """``(topic_id, event)`` for events of one session, ``default`` outside every span.

    A span is a placed exchange of this session (``placed_from`` to
    ``placed_to``). The result of an earlier request that comes back later
    (a background message, after its agents finished) follows that request.
    Mirrored in ``frontend/src/kael/topics/topicThread.ts`` (``placeItems``).
    """
    if not spans:
        return [(default, event) for event in events]
    by_text = {span.text.strip(): span.topic_id for span in spans}
    first = _span_of(spans, int(events[0].get("seq") or 0)) if events else None
    current = first.topic_id if first else default
    out: list[tuple[str, dict[str, Any]]] = []
    for event in events:
        span = _span_of(spans, int(event.get("seq") or 0))
        if _is_user_message(event):
            payload = event.get("payload") or {}
            if span is not None:
                current = span.topic_id
            elif payload.get("origin") == "background":
                current = by_text.get(_said_text(payload), default)
            else:
                current = default
        elif span is not None:
            current = span.topic_id
        out.append((current, event))
    return out


#: Events of closed spans, by ``(session, from, to)``: an exchange that ended never changes.
_span_cache: dict[tuple[str, int, int], list[dict[str, Any]]] = {}
_SPAN_CACHE_SIZE: Final[int] = 128


def _span_events(svc: Any, span: RoutedMessage) -> list[dict[str, Any]]:
    """What was said in a placed exchange, read from the session where it ran."""
    key = (span.placed_session, span.placed_from, span.placed_to)
    if span.placed_to and key in _span_cache:
        return _span_cache[key]
    try:
        events = list(
            svc.store.list_events_of(
                span.placed_session, _SPAN_KINDS, after_seq=max(0, span.placed_from - 1)
            )
        )
    except Exception:  # noqa: BLE001 - a log that cannot be read shows the exchange as empty
        log.warning("kael topics: exchange %s not read", span.message_id, exc_info=True)
        return []
    if span.placed_to:
        events = [event for event in events if int(event.get("seq") or 0) < span.placed_to]
    else:
        later = next(
            (event for event in events[1:] if _is_person(event)),
            None,
        )
        if later is not None:
            events = [event for event in events if event["seq"] < later["seq"]]
    if span.placed_to:
        if len(_span_cache) >= _SPAN_CACHE_SIZE:
            _span_cache.pop(next(iter(_span_cache)))
        _span_cache[key] = events
    return events


def placements(svc: Any, parent_id: str) -> list[RoutedMessage]:
    """The placed exchanges of a conversation; an open one is closed once the person wrote again."""
    store = get_store()
    placed = store.placements(parent_id)
    for span in placed:
        if span.placed_to:
            continue
        try:
            later = svc.store.list_events_of(
                span.placed_session, ("user_message",), after_seq=span.placed_from
            )
        except Exception:  # noqa: BLE001 - it stays open; the next read tries again
            log.debug("kael topics: placement %s not checked", span.message_id, exc_info=True)
            continue
        nxt = next((event for event in later if _is_person(event)), None)
        if nxt is not None:
            span.placed_to = int(nxt["seq"])
            store.close_placement(span.message_id, span.placed_to)
    return placed


def topic_events(
    svc: Any,
    topic: Topic,
    placed: list[RoutedMessage] | None = None,
    tail: int = _TAIL_EVENTS,
) -> list[dict[str, Any]]:
    """A topic's events, by where its messages are placed now.

    Its own session's events, without the exchanges placed under another
    topic, with the exchanges of other sessions placed under it, in time order.
    """
    placed = placements(svc, topic.parent_session) if placed is None else placed
    own = _events(svc, topic.session_id, tail)
    spans = [span for span in placed if span.placed_session == topic.session_id]
    if spans:
        own = [
            event
            for owner, event in attribute(own, topic.topic_id, spans)
            if owner == topic.topic_id
        ]
    imported = [
        event
        for span in placed
        if span.topic_id == topic.topic_id and span.placed_session != topic.session_id
        for event in _span_events(svc, span)
    ]
    if not imported:
        return own
    return sorted([*own, *imported], key=lambda event: int(event.get("ts_ms") or 0))


# ------------------------------------------------------- what turns are told


def main_note(svc: Any, session_id: str) -> str:
    """The digest of every branch, for a turn of the main conversation; ``""`` with none."""
    store = get_store()
    topics = store.topics(session_id)
    placed = placements(svc, session_id)
    # A branch opened before the person cleared the conversation is left out,
    # even while it still works: the conversation starts over.
    cleared = store.cleared_ms(session_id)
    # An archived branch is left out, unless it still works (it is only hidden).
    topics = [
        topic
        for topic in topics
        if topic.created_ms > cleared
        and (
            not topic.archived
            or bool(svc.is_running(topic.session_id))
            or _waiting_queue(svc, topic.session_id)
        )
    ][:_DIGEST_TOPICS]
    if not topics:
        return ""
    parts = [
        "[Topic branches of this conversation (recorded, not new requests). The person's "
        "messages about each subject are routed to that subject's branch and answered "
        "there; this main conversation oversees every branch. When asked where a subject "
        "stands, answer from its branch below, not from memory. To read a whole branch, "
        'use run-app-action with action_id "kael_topic_read" and params {"topic_id": ...}; '
        'to have a branch do something, action_id "kael_topic_send" with params '
        '{"topic_id": ..., "body": {"text": ...}}: the instruction runs there, on its own. '
        "To put a past message under another topic without running it again, action_id "
        '"kael_topic_reclassify" (the messages and their ids: "kael_topic_exchanges"); '
        'to rename a topic, "kael_topic_rename".'
    ]
    for topic in topics:
        events = topic_events(svc, topic, placed)
        state = card(svc, topic, events)["state"]
        body = transcript(events, _DIGEST_CHARS) or "(nothing said yet)"
        parts.append(f'\n### "{topic.title}" (topic_id={topic.topic_id}, state: {state})\n{body}')
    return "\n".join(parts) + "]"


def branch_note(svc: Any, session_id: str) -> str:
    """What a branch's turn is told about being a branch; ``""`` for any other chat."""
    store = get_store()
    topic = store.topic_of_session(session_id)
    if topic is None:
        return ""
    note = (
        f'[Topic branch "{topic.title}" of your one conversation with the person. '
        "Their messages about this subject come here; other subjects have branches of "
        "their own, and the main conversation oversees them all. Keep to this subject "
        "and answer completely: the person reads this branch as a conversation of its own."
    )
    if topic.brief:
        note += "\n\nWhere the main conversation stood when this branch opened:\n" + topic.brief
        store.forget_brief(topic.topic_id)
    return note + "]"


# ----------------------------------------------------------------- acting


def _display(text: str, attachments: list[dict[str, Any]] | None) -> str:
    return text.strip() or ", ".join(str(item.get("name", "")) for item in attachments or [])


def sync_topic_model(svc: Any, session: Any) -> Any:
    """Use the main chat's current model while keeping the topic's own history."""
    topic = get_store().topic_of_session(session.session_id)
    if topic is None:
        return session
    parent = svc.store.get_session(topic.parent_session)
    if parent is None:
        return session
    fields = {
        key: getattr(parent, key)
        for key in ("provider", "model", "effort", "speed", "account_id", "runtime")
        if getattr(parent, key) != getattr(session, key)
    }
    if not fields:
        return session
    if fields.keys() & {"provider", "model", "account_id", "runtime"}:
        fields["vendor_session"] = ""
    return svc.store.update_session(session.session_id, **fields) or session


async def open_topic(svc: Any, parent_id: str, title: str) -> Topic:
    """A new branch of ``parent_id``: its chat session on the conversation's seat."""
    from dodaios.agent_chat import side_threads
    from dodaios.agent_chat.service import NoSuchSession

    parent = svc.store.get_session(parent_id)
    if parent is None:
        raise NoSuchSession(parent_id)
    title = " ".join(title.split())[:80] or "Sujet"
    session = svc.store.create_session(
        provider=parent.provider,
        model=parent.model,
        effort=parent.effort,
        speed=getattr(parent, "speed", ""),
        cwd=parent.cwd,
        permission_mode=parent.permission_mode,
        title=title,
        surface=parent.surface,
        account_id=getattr(parent, "account_id", ""),
        runtime=getattr(parent, "runtime", ""),
    )
    branch_id = session.session_id
    # A side-thread row keeps the branch out of every chat list and lets it
    # answer as the lead; its status is never "running".
    svc.store.save_side_thread(branch_id, parent_id, title)
    svc.store.close_side_thread(branch_id, BRANCH_STATUS)
    allowed = getattr(svc, "_always_allowed", None)
    if isinstance(allowed, dict):
        allowed[branch_id] = svc.always_allowed(parent_id)
    try:
        brief = await asyncio.to_thread(side_threads._brief, svc, parent_id)  # noqa: SLF001
    except Exception:  # noqa: BLE001 - the branch still works, with less context
        log.warning("kael topics: brief of %s not built", parent_id, exc_info=True)
        brief = ""
    return get_store().add_topic(parent_id, branch_id, title, brief)


def _views(svc: Any, parent_id: str) -> list[routing.TopicView]:
    store = get_store()
    by_topic: dict[str, list[str]] = {}
    routed = store.messages(parent_id, limit=200)
    for message in routed:
        by_topic.setdefault(message.topic_id, []).append(message.text)
    previous = routed[-1].topic_id if routed else ""
    openers = store.openers(parent_id)
    placed = placements(svc, parent_id)
    views = []
    # An archived branch takes no new message: one on its subject opens a new branch.
    for topic in store.topics(parent_id, archived=False):
        recent = by_topic.get(topic.topic_id, [])[-_RECENT_FOR_ROUTING:]
        said = exchanges(topic_events(svc, topic, placed, 40))
        last = next((text for who, text, _ in reversed(said) if who == "assistant"), "")
        if last:
            recent = [*recent, last[-400:]]
        active = max([topic.updated_ms, *(stamp for _, _, stamp in said)])
        views.append(
            routing.TopicView(
                topic.topic_id,
                topic.title,
                recent,
                active,
                previous=topic.topic_id == previous,
                about=openers.get(topic.topic_id, ""),
            )
        )
    return views


async def _send(
    svc: Any,
    session_id: str,
    text: str,
    attachments: list[dict[str, Any]] | None,
    tool_choices: list[str] | None,
) -> tuple[str, str]:
    from dodaios.agent_chat.send_queue import send_or_queue

    return await send_or_queue(svc, session_id, text, attachments, tool_choices=tool_choices)


async def route_message(
    svc: Any,
    parent_id: str,
    text: str,
    attachments: list[dict[str, Any]] | None = None,
    *,
    tool_choices: list[str] | None = None,
) -> dict[str, Any] | None:
    """Send a message of the main conversation into its branch; ``None`` = main answers.

    When the router is unsure whether the message continues the previous topic
    or starts a new subject, the message is held and the person is asked
    (``asked`` in the answer). Raises what ``send`` raises; a branch opened for
    the message stays (the person sees it and can send again).
    """
    display = _display(text, attachments)
    if not display:
        return None
    # The person moved on without answering: earlier messages take their default
    # first, so they stay in the order they were sent.
    await settle_questions(svc, parent_id)
    views = await asyncio.to_thread(_views, svc, parent_id)
    decision = await routing.decide(display, views)
    if decision.target == routing.MAIN:
        return None
    store = get_store()
    if decision.target == routing.ASK:
        candidate = store.topic(decision.topic_id)
        if candidate is not None and not candidate.archived:
            return await _ask(
                svc, parent_id, candidate, decision, text, display, attachments, tool_choices
            )
    topic = (
        store.topic(decision.target) if decision.target not in (routing.NEW, routing.ASK) else None
    )
    if topic is None or topic.archived:
        topic = await open_topic(svc, parent_id, decision.title or routing.title_from(display))
    turn_id, queue_id = await _send(svc, topic.session_id, text, attachments, tool_choices)
    message = store.add_message(
        parent_id, topic.topic_id, display, queue_id=queue_id, turn_id=turn_id
    )
    store.touch(topic.topic_id)
    await svc.post_notice(
        parent_id,
        {
            "kind": MESSAGE_NOTICE,
            "message_id": message.message_id,
            "topic_id": topic.topic_id,
            "title": topic.title,
            "branch_session": topic.session_id,
            "text": display,
            "via": decision.via,
        },
    )
    return {
        "message_id": message.message_id,
        "topic_id": topic.topic_id,
        "branch_session": topic.session_id,
        "title": topic.title,
        "turn_id": turn_id,
        "queued": bool(queue_id),
    }


# ---------------------------------------------------------------- asking


class QuestionSettled(Exception):
    """The question was already answered, or took its default."""


#: Called with the result when a held message was sent (a live call waits for it).
placed: list[Callable[[dict[str, Any]], None]] = []

#: Timers of the open questions (a reference keeps each task alive).
_timers: set[asyncio.Task[None]] = set()


async def _ask(
    svc: Any,
    parent_id: str,
    candidate: Topic,
    decision: routing.Decision,
    text: str,
    display: str,
    attachments: list[dict[str, Any]] | None,
    tool_choices: list[str] | None,
) -> dict[str, Any]:
    """Hold the message and ask the person: topic ``candidate`` or a new subject?"""
    new_title = decision.title or routing.title_from(display)
    question = get_store().add_question(
        parent_id,
        display,
        text,
        candidate.topic_id,
        new_title,
        attachments=attachments,
        tool_choices=tool_choices,
    )
    await svc.post_notice(
        parent_id,
        {
            "kind": QUESTION_NOTICE,
            "question_id": question.question_id,
            # The routed message it becomes keeps this id (its label, its moves).
            "message_id": question.question_id,
            "topic_id": candidate.topic_id,
            "title": candidate.title,
            "branch_session": candidate.session_id,
            "new_title": new_title,
            "wait_s": int(ASK_WAIT_S),
            "text": display,
            "via": decision.via,
        },
    )
    timer = asyncio.get_running_loop().create_task(_default_later(svc, question.question_id))
    _timers.add(timer)
    timer.add_done_callback(_timers.discard)
    return {
        "message_id": question.question_id,
        "question_id": question.question_id,
        "asked": True,
        "topic_id": candidate.topic_id,
        "branch_session": candidate.session_id,
        "title": candidate.title,
        "new_title": new_title,
        "turn_id": "",
        "queued": False,
    }


async def _default_later(svc: Any, question_id: str) -> None:
    await asyncio.sleep(ASK_WAIT_S)
    try:
        await answer_question(svc, question_id, new=False, via="default")
    except QuestionSettled:
        return  # the person answered in time
    except Exception:  # noqa: BLE001 - the question still waits; the next read settles it
        log.warning("kael topics: question %s not settled", question_id, exc_info=True)


async def answer_question(
    svc: Any, question_id: str, *, new: bool, topic_id: str = "", via: str = "person"
) -> dict[str, Any]:
    """Send a held message where the person said: topic X, another topic, or a new topic.

    ``topic_id`` is the open topic the person picked instead of the one the
    question named (empty: that one). The message becomes a routed message
    under the question's id, so its card in the main conversation turns into
    its label (movable as any other). Raises :class:`LookupError` for an
    unknown question, or a picked topic that is not an open topic of the
    conversation; :class:`QuestionSettled` when it was already routed; and what
    ``send`` raises (the question then waits again).
    """
    store = get_store()
    question = store.question(question_id)
    if question is None:
        raise LookupError("question")
    picked = None
    if not new and topic_id and topic_id != question.topic_id:
        picked = _target(store, question.parent_session, topic_id)
    if not store.claim_question(question_id):
        raise QuestionSettled(question_id)
    try:
        topic = None if new else picked or store.topic(question.topic_id)
        if topic is None or topic.archived:  # archived while the question waited
            title = question.new_title or routing.title_from(question.text)
            topic = await open_topic(svc, question.parent_session, title)
        turn_id, queue_id = await _send(
            svc,
            topic.session_id,
            question.body,
            question.attachments or None,
            question.tool_choices,
        )
    except BaseException:
        store.release_question(question_id)
        raise
    store.add_message(
        question.parent_session,
        topic.topic_id,
        question.text,
        queue_id=queue_id,
        turn_id=turn_id,
        message_id=question.question_id,
    )
    store.finish_question(question_id)
    store.touch(topic.topic_id)
    log.info("kael topics: question %s answered (%s) -> %s", question_id, via, topic.topic_id)
    result = {
        "message_id": question.question_id,
        "question_id": question.question_id,
        "topic_id": topic.topic_id,
        "branch_session": topic.session_id,
        "title": topic.title,
        "turn_id": turn_id,
        "queued": bool(queue_id),
        "via": via,
    }
    for listener in list(placed):
        try:
            listener(result)
        except Exception:  # noqa: BLE001 - a listener never breaks the message it follows
            log.warning("kael topics: listener of %s failed", question_id, exc_info=True)
    return result


async def settle_questions(svc: Any, parent_id: str, *, older_than_s: float = 0.0) -> int:
    """Send the conversation's pending questions to their default topic.

    ``older_than_s`` keeps the younger ones waiting (the overview's read, which
    settles questions whose timer did not survive a restart). How many were sent.
    """
    store = get_store()
    pending: list[TopicQuestion] = await asyncio.to_thread(store.pending_questions, parent_id)
    limit = now_ms() - int(older_than_s * 1000)
    settled = 0
    for question in pending:
        if older_than_s and question.created_ms > limit:
            continue
        try:
            await answer_question(svc, question.question_id, new=False, via="default")
        except QuestionSettled:
            continue  # answered meanwhile
        except Exception:  # noqa: BLE001 - it waits again; never blocks the next message
            log.warning("kael topics: question %s not settled", question.question_id, exc_info=True)
            continue
        settled += 1
    return settled


async def _take_out(svc: Any, topic: Topic, message: RoutedMessage) -> None:
    """Stop the message's work in the branch it leaves, when that work is still its own."""
    from dodaios.agent_chat.send_queue import discard

    if message.queue_id and await discard(svc, topic.session_id, message.queue_id):
        return
    if not svc.is_running(topic.session_id):
        return
    run = getattr(svc, "_running", {}).get(topic.session_id)
    running_turn = str(getattr(run, "turn_id", "") or "")
    newest = [
        m for m in get_store().messages(message.parent_session) if m.topic_id == topic.topic_id
    ]
    ours = (message.turn_id and message.turn_id == running_turn) or (
        bool(newest) and newest[-1].message_id == message.message_id
    )
    if ours:
        await svc.cancel(topic.session_id)


async def move_message(
    svc: Any, message_id: str, *, topic_id: str = "", new_title: str = ""
) -> dict[str, Any]:
    """Move a routed message to another branch, or to a new one when ``topic_id`` is empty.

    Its work in the branch it leaves stops (a waiting message is dropped, a
    running answer to it is stopped); the branch keeps a line saying where it
    went. It starts again in the target branch.
    """
    store = get_store()
    message = store.message(message_id)
    if message is None:
        raise LookupError("message")
    source = store.topic(message.topic_id)
    target = store.topic(topic_id) if topic_id else None
    if topic_id and (
        target is None or target.parent_session != message.parent_session or target.archived
    ):
        raise LookupError("topic")
    if target is not None and source is not None and target.topic_id == source.topic_id:
        return {
            "message_id": message_id,
            "topic_id": target.topic_id,
            "title": target.title,
            "moved": False,
        }
    if target is None:
        target = await open_topic(
            svc, message.parent_session, new_title or routing.title_from(message.text)
        )
    if source is not None:
        await _take_out(svc, source, message)
        await svc.post_notice(
            source.session_id,
            {
                "kind": MOVED_OUT_NOTICE,
                "text": message.text,
                "topic_id": target.topic_id,
                "title": target.title,
                "branch_session": target.session_id,
            },
        )
    turn_id, queue_id = await _send(svc, target.session_id, message.text, None, None)
    store.move_message(message_id, target.topic_id, queue_id=queue_id, turn_id=turn_id)
    store.touch(target.topic_id)
    await svc.post_notice(
        message.parent_session,
        {
            "kind": MOVED_NOTICE,
            "message_id": message_id,
            "topic_id": target.topic_id,
            "title": target.title,
            "branch_session": target.session_id,
            "text": message.text,
        },
    )
    return {
        "message_id": message_id,
        "topic_id": target.topic_id,
        "title": target.title,
        "branch_session": target.session_id,
        "moved": True,
    }


def archive_topic(svc: Any, topic: Topic) -> dict[str, Any]:
    """Hide a branch: its chip goes and the router sends it nothing new.

    Nothing is deleted and nothing is stopped: its messages stay in the merged
    thread, a turn running there finishes, messages queued there still run.
    """
    store = get_store()
    store.archive(topic.topic_id)
    archived = store.topic(topic.topic_id) or topic
    log.info("kael topics: topic %s archived", topic.topic_id)
    return card(svc, archived)


class NotReady(Exception):
    """The conversation has no archive yet: its model cannot start fresh."""


def clear_conversation(svc: Any, parent_id: str) -> dict[str, Any]:
    """Clear the whole conversation: nothing from before shows, is routed to or is told.

    The model starts fresh (the lead's ``fresh_start``: its next turn carries
    no earlier exchange), every branch is archived (the router sends it
    nothing new), a message waiting on a question is dropped unsent, and the
    clear is recorded: the thread hides what came before, the digest leaves out
    every branch opened before. Nothing is deleted, nothing is stopped: a
    branch still working finishes (``running``: their titles). Blocking
    (SQLite). Raises :class:`LookupError` when ``parent_id`` is not the main
    conversation, :class:`NotReady` when its model cannot start fresh yet.
    """
    from dodaios.agent_chat.lead import fresh_start

    if not is_main(svc, parent_id):
        raise LookupError("conversation")
    store = get_store()
    # First the model: when it cannot start fresh, nothing else changes.
    if fresh_start(svc) is None:
        raise NotReady(parent_id)
    running = [
        topic.title
        for topic in store.topics(parent_id)
        if bool(svc.is_running(topic.session_id)) or _waiting_queue(svc, topic.session_id)
    ]
    dropped = store.drop_questions(parent_id)
    archived = store.archive_all(parent_id)
    cleared_ms = store.mark_cleared(parent_id)
    log.info(
        "kael topics: conversation %s cleared (%d topics archived, %d still running, "
        "%d questions dropped)",
        parent_id,
        len(archived),
        len(running),
        dropped,
    )
    return {
        "session_id": parent_id,
        "cleared_ms": cleared_ms,
        "archived": len(archived),
        "running": running,
        "dropped": dropped,
    }


# ------------------------------------------------------------ reclassifying


class ExchangeRunning(Exception):
    """A message written straight into a chat is still being answered: no move yet."""


@dataclass(slots=True)
class Exchange:
    """A message the person wrote in one chat session, and the turns that answered it."""

    session_id: str
    #: The ``seq`` of the message, and of the next one the person wrote there (0: none yet).
    from_seq: int
    to_seq: int
    text: str
    ts_ms: int
    turn_ids: list[str] = field(default_factory=list)
    #: Queue ids of the messages of this exchange that waited before running.
    queue_ids: list[str] = field(default_factory=list)
    running: bool = False


def session_exchanges(svc: Any, session_id: str) -> list[Exchange]:
    """Every message the person wrote in a chat session, with the turns that answered it."""
    try:
        events = list(svc.store.list_events_of(session_id, _LOCATE_KINDS))
    except Exception:  # noqa: BLE001 - an unreadable log has nothing to place
        log.warning("kael topics: exchanges of %s not read", session_id, exc_info=True)
        return []
    found: list[Exchange] = []
    by_text: dict[str, Exchange] = {}
    current: Exchange | None = None
    queued: dict[str, str] = {}  # turn id -> queue id of the message that started it
    for event in events:
        payload = event.get("payload") or {}
        seq = int(event.get("seq") or 0)
        if _is_person(event):
            if current is not None:
                current.to_seq = seq
            stamp = int(event.get("ts_ms") or 0)
            current = Exchange(session_id, seq, 0, _said_text(payload), stamp)
            found.append(current)
            by_text[current.text] = current
        elif _is_user_message(event):
            # A background result belongs to the request it answers, when it is in this chat.
            current = by_text.get(_said_text(payload), current)
        elif event.get("kind") == "turn_started" and current is not None:
            turn_id = str(payload.get("turn_id") or "")
            if turn_id and not payload.get("agent_id"):
                current.turn_ids.append(turn_id)
        elif (
            event.get("kind") == "notice"
            and payload.get("kind") == "message_dequeued"
            and payload.get("status") == "sent"
            and payload.get("turn_id")
        ):
            queued[str(payload["turn_id"])] = str(payload.get("queue_id") or "")
    for exchange in found:
        exchange.queue_ids = [queued[turn] for turn in exchange.turn_ids if queued.get(turn)]
    if found and svc.is_running(session_id):
        run = getattr(svc, "_running", {}).get(session_id)
        running_turn = str(getattr(run, "turn_id", "") or "")
        for exchange in found:
            # The running turn's exchange; unknown, the newest one.
            exchange.running = (
                running_turn in exchange.turn_ids if running_turn else exchange is found[-1]
            )
    return found


def _exchange_of(svc: Any, session_id: str, message: RoutedMessage) -> Exchange | None:
    """Where a routed message ran in ``session_id``; ``None`` while it waits in the queue."""
    found = session_exchanges(svc, session_id)
    for exchange in found:
        if (message.turn_id and message.turn_id in exchange.turn_ids) or (
            message.queue_id and message.queue_id in exchange.queue_ids
        ):
            return exchange
    if message.queue_id and not message.turn_id:
        return None  # not dequeued yet: it is still waiting
    # No turn recorded: the newest exchange with its words, written after it was routed.
    candidates = [
        exchange
        for exchange in found
        if exchange.text == message.text.strip() and exchange.ts_ms >= message.created_ms - 60_000
    ]
    return candidates[-1] if candidates else None


def _target(store: Any, parent_id: str, topic_id: str) -> Topic | None:
    """The topic a message goes to (``None``: a new one); :class:`LookupError` for a wrong id."""
    if not topic_id:
        return None
    target = store.topic(topic_id)
    if target is None or target.parent_session != parent_id or target.archived:
        raise LookupError("topic")
    return target


def _result(message_id: str, target: Topic, *, moved: bool) -> dict[str, Any]:
    return {
        "message_id": message_id,
        "topic_id": target.topic_id,
        "title": target.title,
        "branch_session": target.session_id,
        "moved": moved,
        "reran": False,
    }


async def reclassify_message(
    svc: Any, message_id: str, *, topic_id: str = "", new_title: str = "", parent_id: str = ""
) -> dict[str, Any]:
    """Put a message under another topic (a new one for ``topic_id`` ""), not running it again.

    ``message_id`` is a routed message's id, or the first turn id of a message
    written straight into a chat (in a branch, or answered by the main
    conversation ``parent_id``), as :func:`list_exchanges` gives them. Its
    exchange stays where it ran and is read under the new topic from now on;
    no turn starts, no notice is posted. A routed message still waiting or
    running moves as before (:func:`move_message`: it runs again in its new
    branch); a message written straight into a chat and still running raises
    :class:`ExchangeRunning`. :class:`LookupError` for an unknown message or topic.
    """
    store = get_store()
    message = store.message(message_id)
    if message is not None:
        target = _target(store, message.parent_session, topic_id)
        if target is not None and target.topic_id == message.topic_id:
            return _result(message_id, target, moved=False)
        source = store.topic(message.topic_id)
        holder = message.placed_session or (source.session_id if source is not None else "")
        if message.placed:
            span = (message.placed_from, message.placed_to)
        else:
            exchange = (
                await asyncio.to_thread(_exchange_of, svc, holder, message) if holder else None
            )
            if exchange is None or exchange.running:
                moved = await move_message(svc, message_id, topic_id=topic_id, new_title=new_title)
                return {**moved, "reran": bool(moved.get("moved"))}
            span = (exchange.from_seq, exchange.to_seq)
        if target is None:
            target = await open_topic(
                svc, message.parent_session, new_title or routing.title_from(message.text)
            )
        home = target.session_id == holder
        store.place_message(
            message_id,
            target.topic_id,
            session_id="" if home else holder,
            from_seq=0 if home else span[0],
            to_seq=0 if home else span[1],
            moved_from=message.topic_id,
        )
        log.info("kael topics: message %s placed under %s", message_id, target.topic_id)
        return _result(message_id, target, moved=True)

    # A message never routed: found by the first turn that answered it.
    if not parent_id:
        raise LookupError("message")
    sessions = [parent_id, *(topic.session_id for topic in store.topics(parent_id))]
    found: Exchange | None = None
    for session_id in sessions:
        exchanges_here = await asyncio.to_thread(session_exchanges, svc, session_id)
        found = next((item for item in exchanges_here if message_id in item.turn_ids), None)
        if found is not None:
            break
    if found is None:
        raise LookupError("message")
    if found.running:
        raise ExchangeRunning(message_id)
    home_topic = store.topic_of_session(found.session_id)
    target = _target(store, parent_id, topic_id)
    if target is not None and home_topic is not None and target.topic_id == home_topic.topic_id:
        return _result(message_id, target, moved=False)
    if target is None:
        target = await open_topic(svc, parent_id, new_title or routing.title_from(found.text))
    store.add_message(
        parent_id,
        target.topic_id,
        found.text,
        turn_id=message_id,
        moved_from=home_topic.topic_id if home_topic is not None else "",
        message_id=message_id,
        created_ms=found.ts_ms,
        placed_session=found.session_id,
        placed_from=found.from_seq,
        placed_to=found.to_seq,
    )
    log.info("kael topics: exchange %s placed under %s", message_id, target.topic_id)
    return _result(message_id, target, moved=True)


def rename_topic(svc: Any, topic: Topic, title: str) -> dict[str, Any]:
    """Give a branch a new title (its chip, its labels, the router's view of it)."""
    title = " ".join(title.split())[:80]
    if not title:
        raise ValueError("a title is needed")
    store = get_store()
    store.rename(topic.topic_id, title)
    renamed = store.topic(topic.topic_id) or topic
    log.info("kael topics: topic %s renamed", topic.topic_id)
    return card(svc, renamed)


def list_exchanges(svc: Any, parent_id: str, max_chars: int = 240) -> dict[str, Any]:
    """Every message the person wrote in a conversation, with the topic it stands under now.

    For re-sorting: each entry's ``message_id`` is what :func:`reclassify_message`
    takes. ``topic_id`` "" is the main conversation; ``state`` is ``done``,
    ``running`` or ``waiting`` (queued: it moves by running again).
    """
    store = get_store()
    topics = store.topics(parent_id)
    titles = {topic.topic_id: topic.title for topic in topics}
    routed = store.messages(parent_id, limit=5_000)
    placed = {(m.placed_session, m.placed_from): m for m in routed if m.placed}
    by_turn = {m.turn_id: m for m in routed if m.turn_id}
    by_queue = {m.queue_id: m for m in routed if m.queue_id}
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for session_id, home in [("", parent_id), *((t.topic_id, t.session_id) for t in topics)]:
        for exchange in session_exchanges(svc, home):
            message = placed.get((home, exchange.from_seq)) or next(
                (
                    m
                    for m in (
                        *(by_turn.get(turn) for turn in exchange.turn_ids),
                        *(by_queue.get(queue) for queue in exchange.queue_ids),
                    )
                    if m is not None
                ),
                None,
            )
            if message is None and not exchange.turn_ids:
                continue  # never answered (a command, a cancelled send): nothing to place
            message_id = message.message_id if message is not None else exchange.turn_ids[0]
            if message_id in seen:
                continue
            seen.add(message_id)
            topic_id = message.topic_id if message is not None else session_id
            out.append(
                {
                    "message_id": message_id,
                    "routed": message is not None,
                    "session_id": home,
                    "seq": exchange.from_seq,
                    "ts_ms": exchange.ts_ms,
                    "text": exchange.text[:max_chars],
                    "topic_id": topic_id,
                    "title": titles.get(topic_id, ""),
                    "state": RUNNING if exchange.running else DONE,
                }
            )
    for message in routed:
        if message.message_id not in seen:  # still in a queue, not run yet
            out.append(
                {
                    "message_id": message.message_id,
                    "routed": True,
                    "session_id": "",
                    "seq": 0,
                    "ts_ms": message.created_ms,
                    "text": message.text[:max_chars],
                    "topic_id": message.topic_id,
                    "title": titles.get(message.topic_id, ""),
                    "state": WAITING,
                }
            )
    out.sort(key=lambda item: item["ts_ms"])
    return {"session_id": parent_id, "topics": titles, "exchanges": out}


async def send_to_topic(svc: Any, topic: Topic, text: str) -> dict[str, Any]:
    """An instruction into a branch (from the main conversation or the person)."""
    turn_id, queue_id = await _send(svc, topic.session_id, text, None, None)
    get_store().touch(topic.topic_id)
    return {"topic_id": topic.topic_id, "turn_id": turn_id, "queued": bool(queue_id)}
