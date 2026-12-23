"""One live call's requests on their way into the chat, and the chat's replies back.

Every delegation of the voice model that is a request goes through the function
behind the chat's own message route, so it is routed, queued, stored and run
like a typed message. The delegation itself ends as soon as the chat has the
message: the call stays free while the turn works, and what comes of it is told
at the next pause (the call's own report path, which has no tools here).
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any, Final

from dodaios.live.tasks import DONE as TASK_DONE
from dodaios.live.tasks import BackgroundTask
from dodaios_kael.livechat import record, resume, watch, words
from dodaios_kael.livechat.watch import Job, Watch

log = logging.getLogger("dodaios_kael")

_JOBS_KEPT: Final[int] = 64
#: How long the caption of a spoken hang-up may trail its delegation.
_CAPTION_WAIT_S: Final[float] = 2.0
#: Without captions, how long the same words count as the same request.
_REPEAT_S: Final[float] = 60.0

#: Messages on their way into the chat (a reference keeps each alive past the call).
_sending: set[asyncio.Task[Any]] = set()


@dataclass(slots=True, eq=False)
class ChatNews(BackgroundTask):
    """Something from the chat the call still has to tell."""

    kind: str = ""
    headline: str = ""
    detail: str = ""
    still_true: Callable[[], bool] = lambda: True
    #: The person's latest caption when it was last offered.
    offered_at: str | None = None

    def offered(self, caption: str) -> None:
        """A try the person talked over does not count: the news is still owed."""
        if self.report_attempts and self.offered_at != caption:
            self.report_attempts -= 1
        self.offered_at = caption

    def prompt(self, language: str) -> str:
        from dodaios.realtime.report_prompt import report_update_prompt

        return report_update_prompt(self.headline, self.detail, language=language, kind=self.kind)


def relay_of(session: Any) -> CallRelay:
    relay = session.__dict__.get("_kael_relay")
    if relay is None:
        relay = session.__dict__["_kael_relay"] = CallRelay(session)
    return relay


class CallRelay:
    """The way between one live call and the assistant's conversation."""

    def __init__(self, session: Any) -> None:
        self._session = session
        self._svc: Any = None
        self._app: Any = None
        self._watch: Watch | None = None
        self._main = ""
        self._loop: asyncio.AbstractEventLoop | None = None
        self._closed = False
        #: One delegation at a time: messages keep their order, a repeat finds the first.
        self._lock = asyncio.Lock()
        #: Submissions of the call's composer: the text it hands on, what was typed, its files.
        self._composed: deque[tuple[str, str, list[dict[str, Any]]]] = deque(maxlen=32)
        self._appshot: tuple[bytes, str] | None = None
        #: When each request was posted (the same words much later are a new request).
        self._sent_at: dict[int, float] = {}
        self._hangup_segment = ""
        self._count = 0

    @property
    def in_use(self) -> bool:
        return self._watch is not None

    @property
    def closed(self) -> bool:
        return self._closed

    @property
    def chat_id(self) -> str:
        """The conversation the call works in; "" before it was looked up."""
        return self._main

    # ------------------------------------------------------------ the chat

    async def _connect(self) -> bool:
        """Find the conversation this call belongs to; False without a chat service."""
        if self._watch is not None:
            return True
        from fastapi import HTTPException

        from dodaios.agent_chat.voice_mirror import VoiceChatMirror
        from dodaios.core.runtime_refs import get_web_app
        from dodaios.ui.web import agent_chat_routes

        if str(getattr(self._session, "surface", "")) == "phone":
            return False  # another person may be speaking: never the owner's chat
        app = get_web_app()
        if app is None:
            return False
        try:
            svc = await agent_chat_routes._async_service(SimpleNamespace(app=app))  # noqa: SLF001
        except HTTPException as exc:
            log.warning("kael live: no chat to work through (%s); the call works alone", exc.detail)
            return False
        target = VoiceChatMirror._target_session  # noqa: SLF001 - where the call is filed too
        session = await asyncio.to_thread(target, svc, self._session.session_id)
        if session is None:
            return False
        self._app, self._svc, self._main = app, svc, session.session_id
        self._loop = asyncio.get_running_loop()
        self._watch = Watch(svc, self._tell)
        if not self._closed:
            from dodaios_kael.topics import service as topics

            svc.add_event_listener(self._on_event)
            topics.placed.append(self._on_placed)
        return True

    def take_up(self) -> None:
        """Follow what was asked for before this call: its results are told here too."""
        task = asyncio.get_running_loop().create_task(self._take_up(), name="kael-live-take-up")
        _sending.add(task)
        task.add_done_callback(_sending.discard)

    async def _take_up(self) -> None:
        try:
            async with self._lock:
                if self._closed or not await self._connect():
                    return
                assert self._watch is not None
                for one in await asyncio.to_thread(resume.work, self._svc, self._main):
                    if one.open and not self._follows(one):
                        self._follow(one)
                self._take_up_questions()
        except Exception:  # noqa: BLE001 - the call works; earlier results stay in the chat
            log.warning("kael live: the work under way is not followed", exc_info=True)

    def _follows(self, one: resume.Asked) -> bool:
        """Whether this call posted it itself, before the earlier work was read."""
        assert self._watch is not None
        return any(
            (one.turn_id and job.turn_id == one.turn_id)
            or (one.queue_id and job.queue_id == one.queue_id)
            for job in self._watch.jobs
        )

    def _follow(self, one: resume.Asked) -> None:
        assert self._watch is not None
        job = Job(one.text, session_id=one.session_id, turn_id=one.turn_id)
        self._watch.jobs.append(job)
        if one.state == resume.AGENTS:
            job.state = watch.DONE  # its agents' result opens a turn of its own
        elif one.queue_id:
            self._watch.place(job, one.session_id, queue_id=one.queue_id)
        else:
            self._watch.place(job, one.session_id, turn_id=one.turn_id)

    def _take_up_questions(self) -> None:
        """Messages that still wait for "topic X or a new subject?"."""
        from dodaios_kael.topics.store import get_store

        assert self._watch is not None
        store = get_store()
        for question in store.pending_questions(self._main):
            topic = store.topic(question.topic_id)
            job = Job(question.text)
            self._watch.jobs.append(job)
            self._held(job, {
                "question_id": question.question_id,
                "title": topic.title if topic is not None else "",
                "new_title": question.new_title,
            })

    def close(self) -> None:
        """The call ended. What it asked for goes on in the chat."""
        self._closed = True
        if self._svc is None:
            return
        from dodaios_kael.topics import service as topics

        self._svc.remove_event_listener(self._on_event)
        if self._on_placed in topics.placed:
            topics.placed.remove(self._on_placed)

    async def _in_chat(self, work: Callable[[], Awaitable[Any]]) -> Any:
        """Run ``work`` on the chat's event loop; it finishes even when the call ends."""
        from dodaios.agent_chat import service as chat

        async def run() -> Any:
            return await work()

        home = getattr(chat, "_KNOWN_LOOP", None)
        here = asyncio.get_running_loop()
        if home is None or home is here or not home.is_running():
            task = here.create_task(run())
            _sending.add(task)
            task.add_done_callback(_sending.discard)
            return await asyncio.shield(task)
        future = asyncio.run_coroutine_threadsafe(run(), home)
        return await asyncio.shield(asyncio.wrap_future(future))

    def _here(self, step: Callable[..., None], *args: Any) -> None:
        """Run ``step`` on the call's loop, from whichever loop the chat speaks on."""
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:  # a plain thread
            running = None
        if self._loop is None or self._loop is running:
            step(*args)
        elif not self._loop.is_closed():
            self._loop.call_soon_threadsafe(step, *args)

    def _on_event(self, session_id: str, event: dict[str, Any]) -> None:
        if self._watch is not None and self._watch.jobs:
            self._here(self._watch.observe, session_id, event)

    def _on_placed(self, result: dict[str, Any]) -> None:
        self._here(self._placed, result)

    def _placed(self, result: dict[str, Any]) -> None:
        """A held message went to its topic: the person answered, or its time was up."""
        assert self._watch is not None
        ref = result["question_id"]
        job = next((j for j in self._watch.jobs if j.question_id == ref), None)
        if job is not None and job.state == watch.HELD:
            self._routed(job, result)

    # ------------------------------------------------------- one delegation

    def composed(
        self, handed_on: str, typed: str, files: list[dict[str, Any]]
    ) -> Callable[[], None]:
        """The call's composer submits text with files; returns how to take that back."""
        entry = (handed_on, typed, files)
        self._composed.append(entry)

        def undo() -> None:
            if entry in self._composed:
                self._composed.remove(entry)

        return undo

    def appshot(self, image: bytes, mime: str) -> None:
        """A picture of the screen goes with the next request, as in the chat."""
        self._appshot = (image, mime)

    async def carry(self, identifier: str, prompt: str) -> bool:
        """Take one delegation; False when there is no chat to take it to."""
        async with self._lock:
            if not await self._connect():
                return False
            self._session._queued_requests.pop(identifier, None)  # noqa: SLF001
            try:
                await self._take(identifier, prompt)
            except Exception as exc:  # noqa: BLE001 - told to the person, never run a second time
                log.warning("kael live: a request did not reach the chat", exc_info=True)
                self._tell(
                    "chat_failure", "The user's request did not reach the chat.",
                    str(getattr(exc, "detail", "") or exc), lambda: True,
                )
            return True

    async def _take(self, identifier: str, prompt: str) -> None:
        session = self._session
        local = identifier in session._local_delegations  # noqa: SLF001
        files: list[dict[str, Any]] = []
        if local:
            tagged, text = False, prompt.strip()
            entry = next((e for e in self._composed if e[0][:32000].strip() == text), None)
            if entry is not None:
                self._composed.remove(entry)
                text, files = entry[1].strip(), list(entry[2])
        else:
            tagged, text = words.answer_of(prompt)
            text = self._own_words(text)
        if not files and await self._hang_up(identifier, text):
            return
        if not text and not files:
            await self._note(identifier, "No words arrived. Ask the user to say it again.")
            return
        segment = str(session._tools._caption_segment_id or "")  # noqa: SLF001
        if not files and (known := self._repeated(text, segment, local)) is not None:
            log.info("kael live: a repeated delegation was not sent again")
            await self._note(
                identifier,
                "The chat already has this request; it was not sent again. "
                + ("It is still at work; its result follows." if known.active else
                   "It has already answered it."),
            )
            return
        if not files and await self._answers(identifier, text, segment, tagged):
            return
        if self._appshot is not None:
            files += await self._store_appshot()
        if not files and await self._ritual(identifier, text, segment):
            return
        await self._send(identifier, Job(text, segment), files)

    def _own_words(self, text: str) -> str:
        """The person's words when the voice model translated the request."""
        from dodaios.core.turn_language import detect_conversation_language

        spoken = str(self._session._tools.user_text or "").strip()  # noqa: SLF001
        language = self._session._conversation_language  # noqa: SLF001
        if not text:
            return spoken
        if not language or not spoken:
            return text
        written = detect_conversation_language(text)
        translated = written not in ("", "unknown", language)
        if translated and detect_conversation_language(spoken) == language:
            return spoken
        return text

    def _repeated(self, text: str, segment: str, local: bool) -> Job | None:
        """The request this delegation says once more, when the person did not ask again.

        Typed words always count as a new request. Spoken ones repeat a request
        that is still open, or one said in the same breath (same caption).
        """
        if local:
            return None
        assert self._watch is not None
        said = words.plain(text)
        for job in reversed(self._watch.jobs):
            if job.state == watch.FAILED:
                continue
            same = words.plain(job.request) == said
            if segment and segment == job.segment and (same or words.alike(job.request, text)):
                return job
            recent = time.monotonic() - self._sent_at.get(id(job), 0.0) < _REPEAT_S
            if same and (job.active or (not segment and recent)):
                return job
        return None

    def _remember(self, job: Job) -> None:
        """Keep a request, and mark its words as taken care of by the chat."""
        assert self._watch is not None
        self._watch.jobs.append(job)
        self._sent_at[id(job)] = time.monotonic()
        while len(self._watch.jobs) > _JOBS_KEPT:
            self._sent_at.pop(id(self._watch.jobs.pop(0)), None)
        tools = self._session._tools  # noqa: SLF001
        if job.segment:
            tools._remembered_segments.add(job.segment)  # noqa: SLF001 - learned from the chat turn
        record.add(self._session.session_id, job.request, str(tools.user_text or "").strip())

    async def _send(
        self, identifier: str, job: Job, files: list[dict[str, Any]], session_id: str = ""
    ) -> None:
        """Post the request the way the chat's composer does."""
        from dodaios.ui.web.agent_chat_routes import threads
        from dodaios.ui.web.agent_chat_routes.models import MessageBody

        post = getattr(threads, "kael_post_message", None) or threads.post_message
        body = MessageBody(text=job.request, attachments=files)
        request = SimpleNamespace(app=self._app)
        self._remember(job)
        try:
            answer = await self._in_chat(lambda: post(session_id or self._main, body, request))
        except Exception:
            job.state = watch.FAILED
            raise
        await self._sent(identifier, job, answer, session_id or self._main)

    async def _sent(
        self, identifier: str, job: Job, answer: dict[str, Any], session_id: str
    ) -> None:
        assert self._watch is not None
        topic = answer.get("topic")
        note = "The chat has the request and works on it. Its result follows as an update."
        if isinstance(topic, dict):
            job.message_id = str(topic.get("message_id") or "")
            if topic.get("asked"):
                self._held(job, topic)
                note = "The chat has the request and asks where it belongs; the question follows."
            else:
                self._routed(job, topic)
        elif answer.get("side_thread"):
            self._watch.place(job, session_id, side_id=str(answer["side_thread"]))
        elif answer.get("queue_id"):
            self._watch.place(job, session_id, queue_id=str(answer["queue_id"]))
        elif answer.get("turn_id"):
            self._watch.place(job, session_id, turn_id=str(answer["turn_id"]))
        else:  # read by the running turn, or a card in the chat is the whole answer
            job.state = watch.DONE
            note = "The chat took the message; what comes of it is written there."
        await self._note(identifier, note)

    def _routed(self, job: Job, topic: dict[str, Any]) -> None:
        from dodaios_kael.topics.store import get_store

        assert self._watch is not None
        job.message_id = str(topic.get("message_id") or "")
        message = get_store().message(job.message_id)
        self._watch.place(
            job,
            str(topic.get("branch_session") or ""),
            turn_id=str(topic.get("turn_id") or ""),
            queue_id=message.queue_id if message is not None else "",
        )

    def _held(self, job: Job, topic: dict[str, Any]) -> None:
        """The chat's "topic X or a new subject?" card, put to the person."""
        job.state = watch.HELD
        job.question_id = str(topic.get("question_id") or "")
        job.title = str(topic.get("title") or "")
        job.new_title = str(topic.get("new_title") or "")
        self._ask_topic(job)

    def _ask_topic(self, job: Job) -> None:
        self._tell(
            "question",
            "The chat asks where the user's request belongs. Put it to them, then delegate "
            "'Answer: same topic' or 'Answer: new topic'. Without an answer it continues the "
            "existing topic in a moment.",
            f'Request: {job.request[:400]}\nExisting topic: "{job.title}"\n'
            f'Or a new topic: "{job.new_title}"',
            lambda: job.state == watch.HELD,
        )

    # ------------------------------------------------- answers to the chat

    async def _answers(self, identifier: str, text: str, segment: str, tagged: bool) -> bool:
        """Take ``text`` as the answer to an open card; False when it is a message."""
        from dodaios_kael.topics import routing
        from dodaios_kael.topics import service as topics

        assert self._watch is not None
        held = next((j for j in reversed(self._watch.jobs) if j.state == watch.HELD), None)
        cards = list(self._watch.cards.values())
        question = next((c for c in reversed(cards) if c.kind == "question"), None)
        if question is not None and not question.questions:
            question = None
        option = words.picked_option(text, question.options) if question is not None else ""
        if question is not None and (tagged or option or question.session_id == self._main):
            outcome = await self._in_chat(
                lambda: self._svc.answer_by_message(question.session_id, text)
            )
            answer = Job(text, segment, state=watch.DONE)
            if outcome.get("consumed"):
                self._remember(answer)
                await self._note(identifier, "The chat has the answer and goes on.")
            else:  # a card at the end of a turn: the answer is the next message there
                self._watch.cards.pop(question.ref, None)
                await self._send(identifier, Job(text, segment), [], question.session_id)
            return True
        if held is not None:
            choice = ""
            if tagged:
                choice = words.topic_choice(text, held.title, held.new_title)
            elif routing.says_new_subject(text) == "":
                choice = "new"
            elif routing.says_same_subject(text) and len(text.split()) <= 6:
                choice = "same"
            if choice:
                self._remember(Job(text, segment, state=watch.DONE))
                try:
                    await self._in_chat(
                        lambda: topics.answer_question(
                            self._svc, held.question_id, new=choice == "new"
                        )
                    )
                except topics.QuestionSettled:
                    log.info("kael live: the topic question was already settled")
                await self._note(identifier, "The chat has the answer and works on the request.")
                return True
            if tagged:
                self._ask_topic(held)
                return True
        if words.bare_decision(text) and any(c.kind == "approval" for c in cards):
            await self._note(
                identifier,
                "Not passed on: this permission is given or refused on the card in the chat. "
                "Tell the user so in one short sentence.",
            )
            return True
        return False

    async def _ritual(self, identifier: str, text: str, segment: str) -> bool:
        """A ritual's phrase starts the ritual; what it gathered is spoken as it is."""
        from dodaios.rituals import said

        started = await self._in_chat(
            lambda: said.live_start(text, language=self._session._language)  # noqa: SLF001
        )
        if not started.get("started"):
            return False
        self._remember(Job(text, segment, state=watch.DONE))
        await self._append("session.commentary.append", identifier, str(started.get("say") or ""))
        return True

    async def _store_appshot(self) -> list[dict[str, Any]]:
        """The screen picture as a file of the conversation, like one dropped in the chat."""
        from dodaios.agent_chat import attachments

        assert self._appshot is not None
        (image, mime), self._appshot = self._appshot, None
        chat = await asyncio.to_thread(self._svc.store.get_session, self._main)
        name = "appshot." + {"image/jpeg": "jpg", "image/webp": "webp"}.get(mime, "png")
        try:
            found = await self._in_chat(
                lambda: attachments.ingest(chat.cwd, uploads=[(name, image)], always_copy=True)
            )
        except attachments.AttachmentError:  # the words still go
            log.warning("kael live: the screen picture was not stored", exc_info=True)
            return []
        return [item.to_dict() for item in found]

    # ------------------------------------------------------------- hanging up

    async def _hang_up(self, identifier: str, text: str) -> bool:
        """Hanging up belongs to the call: its own question, then the person's yes."""
        from dodaios.live import tools as live_tools

        session = self._session
        tools = session._tools  # noqa: SLF001
        asked = live_tools.user_asked_to_hang_up
        pending = tools._hangup_confirmation.pending_turn is not None  # noqa: SLF001

        def heard() -> bool:
            said, segment = tools.user_text, tools._caption_segment_id  # noqa: SLF001
            if pending and live_tools.confirms_hangup(said):
                return True
            return asked(said) and (not segment or segment != self._hangup_segment)

        if pending and self._hangup_segment and asked(text) and not heard():
            await self._note(identifier, "Dodaios already asks the user to confirm hanging up.")
            return True
        wanted = asked(text) or (pending and live_tools.confirms_hangup(text))
        if not wanted and not (heard() and len(text.split()) <= 12):
            return False
        for _ in range(int(_CAPTION_WAIT_S / 0.1)):
            if heard():
                break
            await asyncio.sleep(0.1)
        self._hangup_segment = tools._caption_segment_id  # noqa: SLF001
        # The call's own tool decides from the person's words, and asks its question.
        result = await tools.execute(f"kael-{identifier}", "end_call", {}, tools.revision)
        if tools.end_requested:
            await session.end(reason="tool_hangup")
        elif result.get("confirmation_required"):
            await self._note(
                identifier,
                "Dodaios asks the user to confirm hanging up. Do not ask it yourself; delegate "
                "their yes.",
            )
        else:
            await self._note(
                identifier, "The call goes on: ask the user to say clearly that you hang up."
            )
        return True

    # ------------------------------------------------------ back to the voice

    def _tell(
        self, kind: str, headline: str, detail: str, still_true: Callable[[], bool]
    ) -> None:
        """Have the voice say something at the next pause of the call."""
        session = self._session
        if self._closed or session._closing or session._tools is None:  # noqa: SLF001
            return
        self._count += 1
        done: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        done.set_result(None)
        session._on_task_finished(  # noqa: SLF001
            ChatNews(
                task_id=f"chat-{self._count}", tool="chat", arguments={}, summary=kind,
                request_text="", revision=session._tools.revision,  # noqa: SLF001
                epoch=session._wire_epoch, work=done, status=TASK_DONE, result={},  # noqa: SLF001
                kind=kind, headline=headline, detail=detail, still_true=still_true,
            )
        )

    async def _note(self, identifier: str, content: str) -> None:
        """Let the voice model know where its delegation stands, without a report."""
        await self._append("session.thinking.append", identifier, content)

    async def _append(self, kind: str, identifier: str, content: str) -> None:
        session = self._session
        connection = session._connection  # noqa: SLF001
        if session._closing or connection is None or not content:  # noqa: SLF001
            return
        local = identifier in session._local_delegations  # noqa: SLF001
        try:
            await connection.send({
                "type": kind, "delegation_id": None if local else identifier, "content": content,
            })
        except (OSError, RuntimeError, ValueError):
            # The chat has the request either way, and its result is told on its own.
            log.warning("kael live: a status did not reach the voice", exc_info=True)
