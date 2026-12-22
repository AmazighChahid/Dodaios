"""Follows the chat turns that carry the requests of one call.

Fed with every stored chat event (``add_event_listener``), on the call's event
loop. It keeps one :class:`Job` per request and reports what the person should
hear: the reply of the turn, a card the turn waits on, a failure. A request
whose delegates report later is continued by the chat in a turn of its own;
its reply is reported too.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Coroutine
from dataclasses import dataclass, field
from typing import Any, Final

log = logging.getLogger("dodaios_kael")

SENDING, HELD, WAITING, RUNNING = "sending", "held", "waiting", "running"
DONE, FAILED, STOPPED = "done", "failed", "stopped"

_KINDS: Final[frozenset[str]] = frozenset({
    "user_message", "turn_started", "assistant_text", "tool_call", "turn_finished", "notice",
    "approval_required", "approval_resolved", "question_required", "question_progress",
    "question_resolved", "credential_required", "credential_resolved",
})
#: How much of a chat is read back when a turn is found after it began.
_TAIL: Final[int] = 300
_CARDS_KEPT: Final[int] = 64


@dataclass(slots=True, eq=False)
class Job:
    """One request of the call, and where the chat carries it."""

    request: str
    #: The caption segment it was said in ("" when unknown).
    segment: str = ""
    state: str = SENDING
    session_id: str = ""
    turn_id: str = ""
    queue_id: str = ""
    side_id: str = ""
    #: The topic branches' ids of the message and of the question about it.
    message_id: str = ""
    question_id: str = ""
    title: str = ""
    new_title: str = ""
    #: What the turn wrote since its last tool call, and everything it wrote.
    closing: list[str] = field(default_factory=list)
    said: list[str] = field(default_factory=list)
    #: Events that arrive while the turn's beginning is read back; ``None`` otherwise.
    early: list[dict[str, Any]] | None = None
    #: Names of the actions its cards asked for: the chat titles their result with them.
    labels: list[str] = field(default_factory=list)

    @property
    def active(self) -> bool:
        return self.state in (SENDING, HELD, WAITING, RUNNING)


@dataclass(slots=True, eq=False)
class Card:
    """A card in the chat that waits for the person."""

    kind: str
    ref: str
    session_id: str
    turn_id: str
    questions: list[dict[str, Any]] = field(default_factory=list)
    #: The question being asked, among ``questions``.
    index: int = 0
    deferred: bool = False

    @property
    def options(self) -> list[str]:
        rows = self.questions[self.index].get("options") if self.questions else None
        labels = [str(r.get("label") or "") for r in rows or [] if isinstance(r, dict)]
        return [label for label in labels if label]


#: ``news(kind, headline, detail, still_true)``: something the person should hear.
News = Callable[[str, str, str, Callable[[], bool]], None]


def _always() -> bool:
    return True


def _flat(text: Any) -> str:
    return " ".join(str(text or "").split())


class Watch:
    """The requests of one call, and what the chat makes of them."""

    def __init__(self, svc: Any, news: News) -> None:
        self._svc = svc
        self._news = news
        self.jobs: list[Job] = []
        self.cards: dict[str, Card] = {}
        #: The job whose turn starts next in a chat (its message was just stored).
        self._next: dict[str, Job] = {}
        self._reads: set[asyncio.Task[None]] = set()

    def place(
        self, job: Job, session_id: str, *, turn_id: str = "", queue_id: str = "",
        side_id: str = "",
    ) -> None:
        """Where the chat took the request: a turn, its queue, or a side thread of its own."""
        parent = session_id
        job.session_id, job.queue_id, job.side_id = side_id or session_id, queue_id, side_id
        job.turn_id = ""
        if turn_id:
            self._bind(job, turn_id)
            return
        job.state = RUNNING if side_id else WAITING
        # It may have started, or even ended, before its id was known here.
        self._spawn(self._read_notices(parent, queue_id or side_id))

    def moved(self, message_id: str, session_id: str) -> None:
        """The person put a routed message under another topic: it runs again there."""
        from dodaios_kael.topics.store import get_store

        job = next((j for j in self.jobs if message_id and j.message_id == message_id), None)
        message = get_store().message(message_id) if job is not None else None
        if job is not None and message is not None and session_id:
            self.place(job, session_id, turn_id=message.turn_id, queue_id=message.queue_id)

    def _spawn(self, work: Coroutine[Any, Any, None]) -> None:
        task = asyncio.get_running_loop().create_task(work)
        self._reads.add(task)
        task.add_done_callback(self._reads.discard)

    async def _events(self, session_id: str) -> list[dict[str, Any]]:
        try:
            return await asyncio.to_thread(self._svc.store.list_events, session_id, tail=_TAIL)
        except Exception:  # noqa: BLE001 - the live events still tell how it ends
            log.warning("kael live: chat %s not read back", session_id, exc_info=True)
            return []

    async def _read_notices(self, session_id: str, ref: str) -> None:
        for event in await self._events(session_id):
            payload = event.get("payload") or {}
            if event.get("kind") == "notice" and ref in (
                payload.get("queue_id"), payload.get("side_id")
            ):
                self._notice(session_id, payload)

    def _bind(self, job: Job, turn_id: str) -> None:
        """The request runs as ``turn_id``: read what it did so far, then follow it."""
        job.turn_id, job.state, job.early = turn_id, RUNNING, []
        job.closing, job.said = [], []
        self._spawn(self._read_back(job, turn_id))

    async def _read_back(self, job: Job, turn_id: str) -> None:
        events = await self._events(job.session_id)
        if job.turn_id != turn_id:
            return  # moved elsewhere meanwhile
        early, job.early = job.early or [], None
        seen: set[int] = set()
        for event in [*events, *early]:
            payload = event.get("payload") or {}
            seq = int(event.get("seq") or 0)
            if str(payload.get("turn_id") or "") != turn_id or (seq and seq in seen):
                continue
            seen.add(seq)
            self._fold(job, str(event.get("kind") or ""), payload)

    # ------------------------------------------------------------- events

    def observe(self, session_id: str, event: dict[str, Any]) -> None:
        kind = str(event.get("kind") or "")
        if kind not in _KINDS or not self.jobs:
            return
        payload = event.get("payload") or {}
        if payload.get("voice_transcript"):
            return  # the call's own transcript
        if kind == "notice":
            self._notice(session_id, payload)
        elif kind == "user_message":
            self._message(session_id, payload)
        elif kind == "turn_started":
            self._turn_started(session_id, str(payload.get("turn_id") or ""))
        else:
            job = self._job_of(session_id, str(payload.get("turn_id") or ""))
            if job is None:
                return
            if job.early is not None:
                job.early.append(event)
            else:
                self._fold(job, kind, payload)

    def _job_of(self, session_id: str, turn_id: str) -> Job | None:
        for job in reversed(self.jobs):
            if job.session_id != session_id:
                continue
            if job.turn_id == turn_id or (job.side_id and job.state == RUNNING):
                return job
        return None

    def _message(self, session_id: str, payload: dict[str, Any]) -> None:
        """A message opens a turn: a later result of one of our requests, or not ours."""
        self._next.pop(session_id, None)
        text = _flat(payload.get("typed") or payload.get("text")).rstrip("…").strip()
        later = payload.get("origin") == "background"
        for job in reversed(self.jobs):
            if job.session_id != session_id or not text:
                continue
            if later:
                ours = _flat(job.request).startswith(text) or text in job.labels
            else:  # moved out of a side thread: it runs as the chat's next turn
                ours = job.state == WAITING and not job.queue_id and _flat(job.request) == text
            if ours:
                self._next[session_id] = job
                return

    def _turn_started(self, session_id: str, turn_id: str) -> None:
        job = self._next.pop(session_id, None)
        if job is not None and turn_id:
            job.turn_id, job.state, job.early, job.side_id = turn_id, RUNNING, None, ""
            job.closing, job.said = [], []

    def _notice(self, session_id: str, payload: dict[str, Any]) -> None:
        kind = str(payload.get("kind") or "")
        if kind == "message_dequeued":
            self._dequeued(payload)
        elif kind == "side_thread_finished":
            self._side_finished(session_id, payload)
        elif kind == "kael_topic_moved":
            branch = str(payload.get("branch_session") or "")
            self.moved(str(payload.get("message_id") or ""), branch)
        elif kind == "browser_takeover":
            if any(j.session_id == session_id and j.state == RUNNING for j in self.jobs):
                self._news(
                    "browser_help_needed",
                    "The chat's browser needs the user to do something in it themselves.",
                    str(payload.get("text") or ""),
                    _always,
                )

    def _dequeued(self, payload: dict[str, Any]) -> None:
        queue_id = str(payload.get("queue_id") or "")
        job = next((j for j in self.jobs if queue_id and j.queue_id == queue_id), None)
        if job is None or job.state != WAITING:
            return
        status = str(payload.get("status") or "")
        if status == "sent" and payload.get("turn_id"):
            self._bind(job, str(payload["turn_id"]))
        elif status == "failed":
            self._failed(job, "The waiting message could not be started.")
        else:
            job.state = STOPPED  # taken back by the person, or read by the running turn

    def _side_finished(self, session_id: str, payload: dict[str, Any]) -> None:
        side_id = str(payload.get("side_id") or "")
        job = next((j for j in self.jobs if side_id and j.side_id == side_id), None)
        if job is None or job.state != RUNNING:
            return
        self._drop_cards(side_id, "")
        status = str(payload.get("status") or "")
        if status == "moved":
            job.session_id, job.side_id, job.state = session_id, "", WAITING
        elif status == "done":
            self._answered(job, str(payload.get("answer") or ""))
        elif status == "stopped":
            job.state = STOPPED
        else:
            self._failed(job, str(payload.get("error") or ""))

    # ---------------------------------------------------------- one turn

    def _fold(self, job: Job, kind: str, payload: dict[str, Any]) -> None:
        if kind in ("assistant_text", "tool_call"):
            if payload.get("agent_id"):
                return  # a sub-agent's own conversation is not the reply
            if kind == "tool_call":
                job.closing = []
                return
            text = str(payload.get("text") or "").strip()
            if text:
                job.closing.append(text)
                job.said.append(text)
        elif kind == "turn_finished":
            self._drop_cards(job.session_id, job.turn_id)
            if job.side_id or job.state != RUNNING:
                return  # its notice in the conversation carries the answer
            status = str(payload.get("status") or "done")
            if status == "cancelled":
                job.state = STOPPED  # the person stopped it, they know
            elif status == "done":
                self._answered(job, "\n\n".join(job.closing or job.said))
            else:
                self._failed(job, str(payload.get("error") or ""))
        elif kind == "question_progress":
            self._next_question(payload)
        elif kind.endswith("_resolved"):
            ref = payload.get("approval_id") or payload.get("question_id")
            self.cards.pop(str(ref or payload.get("request_id") or ""), None)
        else:
            self._card(job, kind, payload)

    def _answered(self, job: Job, reply: str) -> None:
        job.state = DONE
        self._news(
            "chat_reply",
            f'The chat answered the user\'s request "{_flat(job.request)[:400]}". '
            "Say the gist; the whole reply is in the chat.",
            reply or "The chat finished it without writing anything.",
            _always,
        )

    def _failed(self, job: Job, error: str) -> None:
        job.state = FAILED
        self._news(
            "chat_failure",
            f'The user\'s request "{_flat(job.request)[:400]}" did not go through in the chat.',
            error or "No reason was given.",
            _always,
        )

    # -------------------------------------------------------------- cards

    def _drop_cards(self, session_id: str, turn_id: str) -> None:
        for ref, card in list(self.cards.items()):
            ended = card.session_id == session_id and (not turn_id or card.turn_id == turn_id)
            if ended and not card.deferred:
                del self.cards[ref]

    def _open(self, card: Card) -> bool:
        if not card.ref or card.ref in self.cards:
            return False
        self.cards[card.ref] = card
        while len(self.cards) > _CARDS_KEPT:
            del self.cards[next(iter(self.cards))]
        return True

    def _card(self, job: Job, kind: str, payload: dict[str, Any]) -> None:
        turn_id = str(payload.get("turn_id") or "")
        if kind == "question_required":
            rows = payload.get("questions")
            questions = [q for q in rows if isinstance(q, dict)] if isinstance(rows, list) else []
            card = Card(
                "question", str(payload.get("question_id") or ""), job.session_id, turn_id,
                questions, deferred=bool(payload.get("deferred")),
            )
            if questions and self._open(card):
                self._ask(card)
        elif kind == "approval_required":
            preview = payload.get("preview")
            compact = preview.get("compact") if isinstance(preview, dict) else ""
            job.labels.append(_flat(payload.get("summary") or payload.get("name")))
            ref = str(payload.get("approval_id") or "")
            if self._open(Card("approval", ref, job.session_id, turn_id)):
                self._news(
                    "permission_needed",
                    "The chat waits for the user's permission. Say what it is about, and that "
                    "they allow or refuse it on the card in the chat, not by voice.",
                    str(compact or payload.get("summary") or payload.get("name") or ""),
                    lambda: ref in self.cards,
                )
        elif kind == "credential_required":
            ref = str(payload.get("request_id") or "")
            label = _flat(payload.get("label") or payload.get("env"))
            job.labels.append(label)
            if self._open(Card("credential", ref, job.session_id, turn_id)):
                self._news(
                    "credential_needed",
                    "The chat needs an access from the user. They enter it on the card in the "
                    "chat; a secret is never said aloud.",
                    f"{label}\n{payload.get('description') or ''}",
                    lambda: ref in self.cards,
                )

    def _next_question(self, payload: dict[str, Any]) -> None:
        card = self.cards.get(str(payload.get("question_id") or ""))
        answers = payload.get("answers")
        if card is None or not isinstance(answers, list):
            return
        index = next((i for i, answer in enumerate(answers) if answer is None), len(answers))
        if index != card.index and index < len(card.questions):
            card.index = index
            self._ask(card)

    def _ask(self, card: Card) -> None:
        index = card.index
        lines = [str(card.questions[index].get("question") or ""), *(
            f"- {label}" for label in card.options
        )]
        self._news(
            "question",
            "The chat asks the user a question. Put it to them with its options, then delegate "
            "'Answer: ' and their words.",
            "\n".join(lines),
            lambda: card.ref in self.cards and card.index == index,
        )
