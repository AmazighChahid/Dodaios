"""A GPT-Live call on the ChatGPT subscription works through the chat (``dodaios_kael/livechat``).

Kael patches, with no upstream files changed:

* ``dodaios.live.subscription``: a delegation of the voice model is posted as the
  person's message in the assistant's conversation instead of running in the
  call's own reasoning loop, which has other tools and asks for a spoken yes.
  That loop only words what comes back, without tools. Without a chat service,
  and on a phone call, the call works as shipped. A new call carries on from the
  last one: it is told what came of the work asked for before it, and follows
  what still runs (``livechat/resume.py``).
* ``dodaios.live.config``: the voice model is told so.
* ``dodaios.ui.web.live_routes``: files given to the call's composer go with the
  message as the chat's own attachments.
* ``dodaios.agent_chat.service_parts.voice``: the transcript filed after the call
  says which requests already ran, and does not raise their reminders again.
"""

from __future__ import annotations

import asyncio
import contextvars
import logging
from collections import OrderedDict
from types import ModuleType
from typing import Any, Final

log = logging.getLogger("dodaios_kael")

#: What the call hands on for files without words (``LiveVoiceSession.submit_composer``).
_FILES_ONLY: Final[str] = "Describe the attached file or image and its relevant contents."
_UPLOADS_KEPT: Final[int] = 256

#: The chat's own record of each file given to a call, by the key the call knows it under.
_uploads: OrderedDict[str, dict[str, Any]] = OrderedDict()


def apply_session(module: ModuleType) -> None:
    """Patch for ``dodaios.live.subscription``."""
    from dodaios_kael.livechat import resume
    from dodaios_kael.livechat.relay import ChatNews, relay_of

    cls = module.SubscriptionLiveVoiceSession
    shipped_run = cls._run_client_delegation
    shipped_current = cls._task_report_current
    shipped_deliver = cls._deliver_task_report
    shipped_composer = cls.submit_composer
    shipped_appshot = cls.attach_appshot
    shipped_end = cls.end
    shipped_start = cls._start
    shipped_context = cls._take_initial_context

    async def _run_client_delegation(self: Any, identifier: str, prompt: str, **kw: Any) -> None:
        relay = relay_of(self)
        if kw.get("application_event"):
            if relay.in_use:
                kw["continuation"] = False  # only worded: the chat does the work
            await shipped_run(self, identifier, prompt, **kw)
            return
        if not await relay.carry(identifier, prompt):
            await shipped_run(self, identifier, prompt, **kw)
            return
        current = asyncio.current_task()
        self._thinking = any(task is not current and not task.done() for task in self._jobs)
        if not self._closing:
            await self._publish_phase()

    def _task_report_current(self: Any, task: Any) -> bool:
        if isinstance(task, ChatNews):
            return bool(task.still_true())
        return shipped_current(self, task)

    async def _deliver_task_report(self: Any, task: Any) -> bool:
        if not isinstance(task, ChatNews):
            return await shipped_deliver(self, task)
        if not self._floor_open:
            return False
        task.offered(next(reversed(self._user_caption_segments), ""))
        return await self._submit_report(task.prompt(self._conversation_language), {})

    async def submit_composer(
        self: Any, *, request_id: str, text: str, attachments: list[Any], **kw: Any
    ) -> None:
        files = [_uploads[key] for key, _content, _note in attachments if key in _uploads]
        undo = None
        if files and request_id not in self._composer_requests:
            undo = relay_of(self).composed(text or _FILES_ONLY, text, files)
        try:
            await shipped_composer(
                self, request_id=request_id, text=text, attachments=attachments, **kw
            )
        except BaseException:
            if undo is not None:
                undo()
            raise

    async def attach_appshot(self: Any, image: bytes, mime: str, note: str) -> bool:
        taken = await shipped_appshot(self, image, mime, note)
        if taken:
            relay_of(self).appshot(image, mime)
        return taken

    async def _ask_voice_hangup(self: Any, question: str) -> None:
        # Shipped with the locale of system phrases, which French does not have.
        await self._send_json({
            "type": "error_spoken", "text": question, "spoken_kind": "clarify",
            "language": self._conversation_language or self._language,
        })

    def _take_initial_context(self: Any) -> list[dict]:
        if not self._shares_desktop_voice:
            return shipped_context(self)
        # Read before the history: a call filed in between is there twice, never missing.
        last = resume.unfiled(resume.chat_of(self.session_id)[1])
        history = shipped_context(self)
        try:
            return resume.context(self.session_id, history, last)
        except Exception:  # noqa: BLE001 - a call without the record beats no call
            log.warning("kael live: the work under way is not told to the call", exc_info=True)
            return [*history, *last]

    async def _start(self: Any, message: dict) -> None:
        await shipped_start(self, message)
        if not self._closing and self._shares_desktop_voice:
            relay_of(self).take_up()

    async def end(self: Any, *, reason: str = "client_stop") -> None:
        relay = relay_of(self)
        again = relay.closed
        relay.close()
        if again or self._ended or self._ledger is None:
            await shipped_end(self, reason=reason)
            return
        try:
            said = await asyncio.to_thread(self._ledger.transcript, self.session_id)
            resume.call_ended(self.session_id, relay.chat_id, said)
        except Exception:  # noqa: BLE001 - the next call finds it in the chat a moment later
            log.warning("kael live: the words of the call were not handed over", exc_info=True)
        try:
            await shipped_end(self, reason=reason)
        finally:
            resume.call_filed(self.session_id)

    cls._run_client_delegation = _run_client_delegation
    cls._task_report_current = _task_report_current
    cls._deliver_task_report = _deliver_task_report
    cls.submit_composer = submit_composer
    cls.attach_appshot = attach_appshot
    cls._ask_voice_hangup = _ask_voice_hangup
    cls.end = end
    cls._start = _start
    cls._take_initial_context = _take_initial_context


def apply_config(module: ModuleType) -> None:
    """Patch for ``dodaios.live.config``."""
    from dodaios_kael.livechat.words import RELAY_RULE

    shipped = module.build_session_config

    def build_session_config(cfg: Any, **kw: Any) -> dict:
        session = shipped(cfg, **kw)
        if cfg.auth_mode == "chatgpt_subscription":
            session["instructions"] += RELAY_RULE
        return session

    setattr(module, "build_session_config", build_session_config)  # noqa: B010


def apply_composer(module: ModuleType) -> None:
    """Patch for ``dodaios.ui.web.live_routes``."""
    shipped = module._composer_attachments

    def _composer_attachments(cwd: str, raw: list[dict]) -> list[Any]:
        built = shipped(cwd, raw)
        for (key, *_rest), entry in zip(built, raw, strict=True):
            _uploads[key] = entry
            _uploads.move_to_end(key)
        while len(_uploads) > _UPLOADS_KEPT:
            _uploads.popitem(last=False)
        return built

    module._composer_attachments = _composer_attachments


def apply_transcript(module: ModuleType) -> None:
    """Patch for ``dodaios.agent_chat.service_parts.voice``."""
    from dodaios_kael.livechat.record import carried

    cls = module.VoiceMixin
    shipped_import = cls.import_voice_turn
    shipped_cues = cls._read_voice_cues
    heard: contextvars.ContextVar[tuple[str, ...]] = contextvars.ContextVar(
        "kael_live_heard", default=()
    )

    async def import_voice_turn(
        self: Any, session_id: str, user_text: str, assistant_text: str, **kw: Any
    ) -> str | None:
        requests = carried(str(kw.get("voice_call_id") or ""))
        if requests:
            listed = "; ".join(f'"{" ".join(text.split())[:200]}"' for text, _words in requests)
            assistant_text = (
                f"{assistant_text}\n\n[Record: during this call these requests were posted in "
                f"this conversation as the user's own messages and handled there. Nothing here "
                f"is still open: {listed}]"
            ).strip()
        token = heard.set(tuple(part for pair in requests for part in pair if part))
        try:
            return await shipped_import(self, session_id, user_text, assistant_text, **kw)
        finally:
            heard.reset(token)

    async def _read_voice_cues(self: Any, session_id: str, user_text: str, *rest: Any) -> None:
        """Only from what the chat did not get as a message (it read the cues of those)."""
        for part in sorted(heard.get(), key=len, reverse=True):
            user_text = user_text.replace(part, " ")
        if user_text.strip():
            await shipped_cues(self, session_id, user_text, *rest)

    cls.import_voice_turn = import_voice_turn
    cls._read_voice_cues = _read_voice_cues
