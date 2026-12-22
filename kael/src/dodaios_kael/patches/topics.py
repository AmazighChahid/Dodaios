"""Topic branches: route the main conversation's messages, and tell its turns about them.

Kael patches, with no upstream files changed:

* ``dodaios.ui.web.agent_chat_routes.threads`` (before the app includes its
  router): ``POST /sessions/{id}/messages`` of the main conversation first
  routes the message into the branch of its subject; a message for the main
  conversation itself (a question about the topics, a greeting) goes on as
  shipped. The answer carries ``aside`` (the routed message's id): the
  frontend then draws no turn of the main conversation for it
  (``store/agentChat.ts``). When the router asks the person "topic X or a
  new subject?", ``topic.asked`` is set and the message waits for the answer
  (``POST /kael/topics/questions/{id}/answer``); ``POST /kael/topics/{id}/archive``
  hides a branch, ``POST /kael/topics/{id}/rename`` retitles it, and
  ``POST /kael/topics/messages/{id}/reclassify`` puts an answered message under
  another topic without running it again (``GET /kael/topics/exchanges`` lists
  the messages and their ids). ``POST /kael/topics/clear`` clears the whole
  conversation: nothing from before shows, is routed to or is told (nothing
  deleted, nothing stopped). The routes the topic cards and
  the main conversation use are added under ``/api/agent-chat/kael/topics``.
* ``dodaios.agent_chat.side_threads``: ``context_note`` also tells a branch's
  turn that it is a branch (with the main conversation's brief on its first
  turn), and ``running_note`` also gives each main-conversation turn the
  digest of every branch. Every runner that reads these notes (the brain
  runner and the CLI seats) gets them.
"""

# No ``from __future__ import annotations``: FastAPI reads the route functions'
# annotations, which name classes imported inside ``apply_routes``.
import asyncio
import logging
from types import ModuleType
from typing import Any, Literal

log = logging.getLogger("dodaios_kael")

MESSAGES_PATH = "/sessions/{session_id}/messages"


def apply_model_selection(module: ModuleType) -> None:
    """Apply the main conversation's model choice when a topic starts a turn."""
    send_mixin = module.SendMixin
    shipped_pick = send_mixin._send_pick_seat

    async def pick_seat(svc: Any, state: Any) -> None:
        if (
            state.session.surface == "jarvis"
            and state.session_id not in svc._preparing
            and not svc.is_running(state.session_id)
        ):
            from dodaios_kael.topics.service import sync_topic_model

            state.session = sync_topic_model(svc, state.session)
        await shipped_pick(svc, state)

    send_mixin._send_pick_seat = pick_seat


def apply_notes(module: ModuleType) -> None:
    """Patch for ``dodaios.agent_chat.side_threads``."""
    shipped_context = module.context_note
    shipped_running = module.running_note

    def context_note(svc: Any, session_id: str) -> str:
        note = shipped_context(svc, session_id)
        try:
            from dodaios_kael.topics.service import branch_note

            extra = branch_note(svc, session_id)
        except Exception:  # noqa: BLE001 - the turn runs without the branch note
            log.warning("kael topics: branch note of %s failed", session_id, exc_info=True)
            extra = ""
        return "\n\n".join(part for part in (note, extra) if part)

    def running_note(svc: Any, session_id: str) -> str:
        note = shipped_running(svc, session_id)
        try:
            from dodaios_kael.topics.service import is_main, main_note

            extra = main_note(svc, session_id) if is_main(svc, session_id) else ""
        except Exception:  # noqa: BLE001 - the turn runs without the digest
            log.warning("kael topics: digest for %s failed", session_id, exc_info=True)
            extra = ""
        return "\n\n".join(part for part in (note, extra) if part)

    setattr(module, "context_note", context_note)  # noqa: B010
    setattr(module, "running_note", running_note)  # noqa: B010


def apply_routes(module: ModuleType) -> None:
    """Patch for ``dodaios.ui.web.agent_chat_routes.threads``."""
    from fastapi import HTTPException, Request
    from fastapi.routing import APIRoute
    from pydantic import BaseModel, Field

    from dodaios.agent_chat.send_queue import QueueFull
    from dodaios.agent_chat.service import NoSuchSession, SessionBusy
    from dodaios.ui.web import agent_chat_routes as _r
    from dodaios.ui.web.agent_chat_routes.models import MessageBody
    from dodaios_kael.topics import service as topics
    from dodaios_kael.topics.store import get_store

    router = module.router
    shipped = module.post_message

    def _http(exc: Exception) -> HTTPException:
        if isinstance(exc, NoSuchSession):
            return HTTPException(status_code=404, detail="session not found")
        if isinstance(exc, QueueFull):
            return HTTPException(status_code=409, detail="too many messages are waiting")
        if isinstance(exc, SessionBusy):
            return HTTPException(status_code=409, detail="a turn is already running")
        if isinstance(exc, PermissionError):
            return HTTPException(status_code=403, detail=str(exc))
        return HTTPException(status_code=400, detail=str(exc))

    async def post_message(session_id: str, body: MessageBody, request: Request) -> dict[str, Any]:
        svc = await _r._async_service(request)  # noqa: SLF001
        if not _routable(svc, session_id, body):
            return await shipped(session_id, body, request)
        from dodaios.rituals import said as ritual_said
        from dodaios.tasks.calendar import calendar_zone
        from dodaios.tasks.context import client_timezone

        if body.timezone is not None:
            try:
                calendar_zone(body.timezone)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
        token = client_timezone.set(body.timezone)
        try:
            # A ritual's phrase is the person's sequence, never a topic.
            if await ritual_said.typed(
                svc, session_id, body.text, has_attachments=bool(body.attachments)
            ):
                return await shipped(session_id, body, request)
            routed = await topics.route_message(
                svc, session_id, body.text, body.attachments, tool_choices=body.tool_choices
            )
        except (NoSuchSession, QueueFull, SessionBusy, PermissionError, ValueError) as exc:
            raise _http(exc) from exc
        finally:
            client_timezone.reset(token)
        if routed is None:
            return await shipped(session_id, body, request)
        # ``aside``: the frontend draws no turn of this chat for the message.
        return {
            "turn_id": "",
            "session_id": session_id,
            "aside": routed["message_id"],
            "topic": routed,
        }

    # A live call posts what the person says through the same function (``live_chat``).
    setattr(module, "kael_post_message", post_message)  # noqa: B010

    for index, route in enumerate(router.routes):
        if (
            isinstance(route, APIRoute)
            and route.path == MESSAGES_PATH
            and "POST" in (route.methods or ())
        ):
            router.routes.pop(index)
            router.add_api_route(
                MESSAGES_PATH,
                post_message,
                methods=["POST"],
                status_code=202,
                name=route.name,
                summary=route.summary,
                description=route.description,
                operation_id=route.operation_id,
            )
            router.routes.insert(index, router.routes.pop())
            break
    else:
        raise RuntimeError("POST /sessions/{session_id}/messages not found")

    class TopicMessage(BaseModel):
        text: str = Field(min_length=1, max_length=20_000)

    class AnswerQuestion(BaseModel):
        #: ``topic``: the topic the question named, or ``topic_id``; ``new``: a new topic.
        choice: Literal["topic", "new"]
        #: Another open topic of the conversation the person picked (only with ``topic``).
        topic_id: str = Field(default="", max_length=64)

    class MoveMessage(BaseModel):
        #: The branch to move it to; empty opens a new branch.
        topic_id: str = Field(default="", max_length=64)
        #: The new branch's title (only without ``topic_id``).
        title: str = Field(default="", max_length=80)

    class RenameTopic(BaseModel):
        title: str = Field(min_length=1, max_length=80)

    async def _main_id(svc: Any, session_id: str | None) -> str:
        if session_id:
            return session_id
        from dodaios.agent_chat.lead import lead_session

        lead = await asyncio.to_thread(lead_session, svc, create=False)
        return str(getattr(lead, "session_id", "") or "")

    async def list_topics(request: Request, session_id: str | None = None) -> dict[str, Any]:
        """The topic branches of the assistant's main conversation, as cards.

        Each card: title, state (running, waiting, blocked, done), last useful
        line; ``messages`` maps each routed message to its branch.
        """
        svc = await _r._async_service(request)  # noqa: SLF001
        main = await _main_id(svc, session_id)
        if not main:
            return {"session_id": "", "topics": [], "messages": {}}
        try:
            # A question whose timer did not survive a restart takes its default here.
            await topics.settle_questions(svc, main, older_than_s=topics.ASK_WAIT_S)
        except Exception:  # noqa: BLE001 - the cards still show; the next read tries again
            log.warning("kael topics: questions of %s not settled", main, exc_info=True)
        return await asyncio.to_thread(topics.overview, svc, main)

    def _topic(topic_id: str) -> Any:
        topic = get_store().topic(topic_id)
        if topic is None:
            raise HTTPException(status_code=404, detail="topic not found")
        return topic

    async def read_topic(topic_id: str, request: Request) -> dict[str, Any]:
        """One topic branch of the main conversation: its card and what was said there."""
        svc = await _r._async_service(request)  # noqa: SLF001
        return await asyncio.to_thread(topics.read_topic, svc, _topic(topic_id))

    async def send_to_topic(topic_id: str, body: TopicMessage, request: Request) -> dict[str, Any]:
        """Have a topic branch do something: the instruction runs there as its next turn."""
        svc = await _r._async_service(request)  # noqa: SLF001
        text = f"[Instruction from the main conversation] {body.text.strip()}"
        try:
            return await topics.send_to_topic(svc, _topic(topic_id), text)
        except (NoSuchSession, QueueFull, SessionBusy, PermissionError, ValueError) as exc:
            raise _http(exc) from exc

    async def archive_topic(topic_id: str, request: Request) -> dict[str, Any]:
        """Archive a topic branch: hidden from the chips and the router, nothing deleted.

        Work running in the branch goes on; its messages stay in the thread.
        """
        svc = await _r._async_service(request)  # noqa: SLF001
        return await asyncio.to_thread(topics.archive_topic, svc, _topic(topic_id))

    async def move_message(message_id: str, body: MoveMessage, request: Request) -> dict[str, Any]:
        """Move a message the person sent to another topic branch, or to a new one.

        An answered message is placed there without running again; one still
        waiting or running runs again in its new branch (``reran``).
        """
        svc = await _r._async_service(request)  # noqa: SLF001
        try:
            return await topics.reclassify_message(
                svc,
                message_id,
                topic_id=body.topic_id.strip(),
                new_title=body.title.strip(),
                parent_id=await _main_id(svc, None),
            )
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=f"{exc.args[0]} not found") from exc
        except topics.ExchangeRunning as exc:
            raise HTTPException(
                status_code=409, detail="still being answered: move it once answered"
            ) from exc
        except (NoSuchSession, QueueFull, SessionBusy, PermissionError, ValueError) as exc:
            raise _http(exc) from exc

    async def rename_topic(topic_id: str, body: RenameTopic, request: Request) -> dict[str, Any]:
        """Give a topic branch a new title: its chip, its labels and the router use it."""
        svc = await _r._async_service(request)  # noqa: SLF001
        try:
            return await asyncio.to_thread(topics.rename_topic, svc, _topic(topic_id), body.title)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    async def list_exchanges(request: Request, session_id: str | None = None) -> dict[str, Any]:
        """Every message the person wrote in the main conversation and its branches.

        Each with its id (what reclassify takes), the topic it stands under now
        ("" = the main conversation) and whether it is done, running or waiting.
        """
        svc = await _r._async_service(request)  # noqa: SLF001
        main = await _main_id(svc, session_id)
        if not main:
            return {"session_id": "", "topics": {}, "exchanges": []}
        return await asyncio.to_thread(topics.list_exchanges, svc, main)

    async def clear_conversation(request: Request) -> dict[str, Any]:
        """Clear the main conversation: no message, topic or question shows any more.

        The model starts fresh, every topic is archived, a message waiting on a
        question is dropped unsent. Nothing is deleted (every chat stays in the
        archive) and nothing is stopped (``running``: topics still working).
        """
        svc = await _r._async_service(request)  # noqa: SLF001
        main = await _main_id(svc, None)
        if not main:
            raise HTTPException(status_code=409, detail="The conversation is not ready yet")
        try:
            return await asyncio.to_thread(topics.clear_conversation, svc, main)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail="conversation not found") from exc
        except topics.NotReady as exc:
            raise HTTPException(
                status_code=409, detail="The conversation is not ready yet"
            ) from exc

    async def answer_question(
        question_id: str, body: AnswerQuestion, request: Request
    ) -> dict[str, Any]:
        """Answer "topic X or a new subject?": the held message goes where the person said.

        With ``topic_id``, it goes to that open topic instead of the one named.
        """
        svc = await _r._async_service(request)  # noqa: SLF001
        try:
            return await topics.answer_question(
                svc,
                question_id,
                new=body.choice == "new",
                topic_id=body.topic_id.strip() if body.choice == "topic" else "",
            )
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=f"{exc.args[0]} not found") from exc
        except topics.QuestionSettled as exc:
            raise HTTPException(status_code=409, detail="already answered") from exc
        except (NoSuchSession, QueueFull, SessionBusy, PermissionError, ValueError) as exc:
            raise _http(exc) from exc

    router.add_api_route(
        "/kael/topics",
        list_topics,
        methods=["GET"],
        operation_id="kael_topics_list",
        summary="List the topic branches",
    )
    router.add_api_route(
        "/kael/topics/clear",
        clear_conversation,
        methods=["POST"],
        operation_id="kael_topics_clear",
        summary="Clear the whole conversation (nothing deleted, nothing stopped)",
    )
    # Before ``/kael/topics/{topic_id}``, which would take "exchanges" for a topic id.
    router.add_api_route(
        "/kael/topics/exchanges",
        list_exchanges,
        methods=["GET"],
        operation_id="kael_topic_exchanges",
        summary="List the person's messages with their topic and id (for reclassifying)",
    )
    router.add_api_route(
        "/kael/topics/{topic_id}",
        read_topic,
        methods=["GET"],
        operation_id="kael_topic_read",
        summary="Read one topic branch",
    )
    router.add_api_route(
        "/kael/topics/{topic_id}/messages",
        send_to_topic,
        methods=["POST"],
        status_code=202,
        operation_id="kael_topic_send",
        summary="Send an instruction into a topic branch",
    )
    router.add_api_route(
        "/kael/topics/{topic_id}/archive",
        archive_topic,
        methods=["POST"],
        operation_id="kael_topic_archive",
        summary="Archive a topic branch (hide it; nothing is deleted or stopped)",
    )
    router.add_api_route(
        "/kael/topics/{topic_id}/rename",
        rename_topic,
        methods=["POST"],
        operation_id="kael_topic_rename",
        summary="Rename a topic branch",
    )
    router.add_api_route(
        "/kael/topics/messages/{message_id}/move",
        move_message,
        methods=["POST"],
        operation_id="kael_topic_move",
        summary="Move a routed message to another topic branch",
    )
    router.add_api_route(
        "/kael/topics/messages/{message_id}/reclassify",
        move_message,
        methods=["POST"],
        operation_id="kael_topic_reclassify",
        summary="Put a message under another topic without running it again",
        description=(
            "message_id: a routed message's id, or the first turn id of a message "
            "written straight into a chat (GET /kael/topics/exchanges lists them). "
            "Body: topic_id, or title for a new topic. An answered message is "
            "placed without running again; one still waiting or running in a "
            "branch runs again there (reran)."
        ),
    )
    router.add_api_route(
        "/kael/topics/questions/{question_id}/answer",
        answer_question,
        methods=["POST"],
        operation_id="kael_topic_answer",
        summary="Answer whether a held message continues a topic or starts a new one",
    )


def _routable(svc: Any, session_id: str, body: Any) -> bool:
    """A message of the main conversation that a branch could take."""
    from dodaios_kael.topics.service import is_main

    text = str(body.text or "").lstrip()
    if text.startswith("/") or not (text or body.attachments):
        return False  # a command is the conversation's own
    return is_main(svc, session_id)
