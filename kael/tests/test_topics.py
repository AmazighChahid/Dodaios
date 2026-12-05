"""Topic branches: routing of the main conversation's messages, cards, moves, and the
main conversation reading every branch. The real chat service, a scripted model."""

from __future__ import annotations

import asyncio
from pathlib import Path

import dodaios_kael.boot  # noqa: F401  (installs the patches before Dodaios loads)
import pytest
from dodaios_kael.topics import routing
from dodaios_kael.topics import service as topics
from dodaios_kael.topics.store import TopicStore, set_store
from fastapi import FastAPI
from fastapi.testclient import TestClient

from dodaios.agent_chat import send_queue, side_threads
from dodaios.agent_chat import service as service_mod
from dodaios.agent_chat.events import make_event
from dodaios.agent_chat.service import AgentChatService
from dodaios.agent_chat.store import AgentChatStore
from dodaios.ui.web.agent_chat_routes import router

KITCHEN = "Get me a quote for the kitchen renovation"
TRIP = "Book the train for the Lisbon trip in March"
TAXES = "Prepare the tax return documents"


# ------------------------------------------------------------- word match


def _view(topic_id: str, title: str, *recent: str) -> routing.TopicView:
    return routing.TopicView(topic_id, title, list(recent))


def test_word_match_opens_a_new_topic_when_nothing_fits() -> None:
    decision = routing.word_match("Réserve le train pour Lisbonne", [_view("t1", "Devis cuisine")])
    assert decision == routing.Decision(routing.NEW, "Train Lisbonne")


def test_a_new_topic_is_named_by_its_content_words() -> None:
    assert (
        routing.title_from("Trouve-moi trois idées de cadeau pour l'anniversaire de ma sœur")
        == "Idées cadeau anniversaire sœur"
    )
    assert routing.title_from("Peux-tu préparer la déclaration d'impôts ?") == "Déclaration impôts"
    assert routing.title_from("ok") == "Ok"


def test_a_short_follow_up_continues_the_topic_active_last() -> None:
    now = 1_000_000_000_000
    views = [
        routing.TopicView("t1", "Devis cuisine", [], now - 60_000),
        routing.TopicView("t2", "Voyage Lisbonne", [], now - 3_600_000),
    ]
    assert routing.word_match("Et le budget ?", views, now_ms=now).target == "t1"
    # Too long ago: a subject of its own.
    assert routing.word_match("Et le budget ?", views, now_ms=now + 3_600_000).target == routing.NEW
    # A message with a subject of its own is not a follow-up.
    longer = routing.word_match("Repeindre le salon en vert sauge", views, now_ms=now)
    assert longer == routing.Decision(routing.NEW, "Repeindre salon vert sauge")


def test_word_match_finds_the_topic_by_its_words_accents_and_plurals_aside() -> None:
    views = [
        _view("t1", "Devis cuisine", "Il me faut un devis pour la cuisine"),
        _view("t2", "Voyage Lisbonne", "Réserve le train pour Lisbonne"),
    ]
    assert routing.word_match("Et les devis de la cuisine, c'est bon ?", views).target == "t1"
    assert routing.word_match("Quel hôtel à lisbonne ?", views).target == "t2"


def test_word_match_sends_a_status_question_to_the_main_conversation() -> None:
    views = [_view("t1", "Devis cuisine")]
    assert routing.word_match("Où en est le devis cuisine ?", views).target == routing.MAIN
    assert routing.word_match("Where are we on the kitchen?", views).target == routing.MAIN
    # With no topic yet, there is nothing to report on: it opens one.
    assert routing.word_match("Où en est le devis ?", []).target == routing.NEW


def test_model_answer_is_used_and_a_bad_one_falls_back_to_words(monkeypatch) -> None:
    views = [_view("t1", "Devis cuisine")]

    async def model(text, seen):
        return routing._parse('{"target": "t1"}', seen)  # noqa: SLF001

    async def broken(text, seen):
        raise RuntimeError("no brain")

    monkeypatch.setattr(routing, "classifier", model)
    assert asyncio.run(routing.decide("anything", views)) == routing.Decision("t1", via="model")
    monkeypatch.setattr(routing, "classifier", broken)
    assert asyncio.run(routing.decide("Le devis cuisine ?", views)).target == "t1"
    assert routing._parse('{"target": "t9"}', views) is None  # noqa: SLF001  (unknown id)
    new = routing._parse('sure: {"target": "new", "title": "Impôts"}', views)
    assert new is not None and new.title == "Impôts"  # noqa: SLF001


# ----------------------------------------------------------- the service


async def _until(predicate, limit_s: float = 5.0) -> None:
    deadline = asyncio.get_running_loop().time() + limit_s
    while not predicate():
        if asyncio.get_running_loop().time() > deadline:
            raise AssertionError("condition not reached")
        await asyncio.sleep(0.005)


async def _keywords(text: str, views: list[routing.TopicView]) -> routing.Decision | None:
    """A deterministic stand-in for the model: one keyword per subject."""
    lowered = text.lower()
    if "where are we" in lowered:
        return routing.Decision(routing.MAIN, via="model")
    for word, title in (("kitchen", "Kitchen quote"), ("lisbon", "Lisbon trip"), ("tax", "Taxes")):
        if word in lowered:
            match = next((v for v in views if v.title == title), None)
            return routing.Decision(match.topic_id if match else routing.NEW, title, "model")
    return None


class Chat:
    """The real chat service on the lead's conversation, with a scripted model."""

    def __init__(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(send_queue, "_POLL_S", 0.005)
        monkeypatch.setattr(routing, "classifier", _keywords)
        self.topics = TopicStore(tmp_path / "topics.db")
        set_store(self.topics)
        self.store = AgentChatStore(tmp_path / "chat.db")
        self.svc = AgentChatService(self.store)
        self.lead = self.store.create_session(
            provider="openai", model="", effort="", surface="jarvis", cwd=str(tmp_path)
        ).session_id
        self.store.set_lead_session_id(self.lead)
        self.prompts: list[tuple[str, str]] = []
        self.holds: dict[str, asyncio.Event] = {}
        #: What a lead turn read about the branches (``running_note``, as the runners do).
        self.lead_notes: list[str] = []
        monkeypatch.setattr(service_mod, "run_brain_turn", self._model)
        monkeypatch.setattr(service_mod, "resolve_runner", lambda *a, **kw: "brain")

    async def _model(self, handle, prompt, *args, **kwargs) -> None:
        sid = handle.session.session_id
        self.prompts.append((sid, prompt))
        hold = self.holds.get(prompt)
        if hold is not None:
            waits = {asyncio.create_task(hold.wait()), asyncio.create_task(handle.cancel.wait())}
            await asyncio.wait(waits, return_when=asyncio.FIRST_COMPLETED)
            for task in waits:
                task.cancel()
        status = "cancelled" if handle.cancel.is_set() else "done"
        if status == "done":
            if sid == self.lead:
                note = side_threads.running_note(self.svc, sid)
                self.lead_notes.append(note)
                answer = _answer_from(note, prompt)
            elif "tax" in prompt.lower():
                answer = "Which year do you need, 2025 or 2026?"
            else:
                answer = f"Answer to: {prompt}"
            await handle.emit(
                make_event("assistant_text", {"turn_id": handle.turn_id, "text": answer})
            )
        await handle.emit(
            make_event(
                "turn_finished",
                {"turn_id": handle.turn_id, "status": status, "usage": {}},
            )
        )

    def hold(self, prompt: str) -> asyncio.Event:
        self.holds[prompt] = asyncio.Event()
        return self.holds[prompt]

    def notices(self, session_id: str, kind: str) -> list[dict]:
        return [
            e["payload"]
            for e in self.store.list_events(session_id)
            if e["kind"] == "notice" and e["payload"].get("kind") == kind
        ]

    def close(self) -> None:
        set_store(None)
        self.topics.close()


def _answer_from(note: str, question: str) -> str:
    """The lead answering "where are we on X" from the branch digest it was given."""
    for block in note.split("### ")[1:]:
        title = block.split('"')[1]
        if title.split()[0].lower() in question.lower():
            last = [line for line in block.splitlines() if line.startswith("You: ")][-1]
            return f"On {title}: {last.removeprefix('You: ')}"
    return "No branch about that."


@pytest.fixture
def chat(tmp_path, monkeypatch):
    made = Chat(tmp_path, monkeypatch)
    yield made
    made.close()


def _wait(client: TestClient, fn, *args):
    """Run ``fn`` on the client's event loop (where the chat service lives)."""
    assert client.portal is not None
    return client.portal.call(fn, *args)


def _client(chat: Chat) -> TestClient:
    app = FastAPI()
    app.include_router(router)
    app.state.agent_chat = chat.svc
    return TestClient(app)


def test_three_subjects_open_three_branches_with_their_states(chat: Chat) -> None:
    url = f"/api/agent-chat/sessions/{chat.lead}/messages"
    chat.hold(TRIP)
    with _client(chat) as client:
        sent = [client.post(url, json={"text": text}).json() for text in (KITCHEN, TRIP, TAXES)]
        assert all(answer["turn_id"] == "" and answer["aside"] for answer in sent)
        assert [answer["topic"]["title"] for answer in sent] == [
            "Kitchen quote",
            "Lisbon trip",
            "Taxes",
        ]

        async def settled() -> None:
            await _until(lambda: len(chat.prompts) == 3)
            await _until(lambda: not chat.svc.is_running(sent[0]["topic"]["branch_session"]))
            await _until(lambda: not chat.svc.is_running(sent[2]["topic"]["branch_session"]))

        _wait(client, settled)
        overview = client.get("/api/agent-chat/kael/topics").json()
        states = {card["title"]: card["state"] for card in overview["topics"]}
        assert states == {"Kitchen quote": "done", "Lisbon trip": "running", "Taxes": "waiting"}
        lines = {card["title"]: card["last_line"] for card in overview["topics"]}
        assert lines["Taxes"] == "Which year do you need, 2025 or 2026?"
        assert lines["Kitchen quote"] == f"Answer to: {KITCHEN}"
        # Each message ran in its own branch; the main conversation ran no turn.
        branches = {answer["topic"]["branch_session"] for answer in sent}
        assert {sid for sid, _ in chat.prompts} == branches and chat.lead not in branches
        assert not [e for e in chat.store.list_events(chat.lead) if e["kind"] == "turn_started"]
        # The main conversation shows each message with the label of its branch.
        labels = chat.notices(chat.lead, topics.MESSAGE_NOTICE)
        assert [(n["text"], n["title"]) for n in labels] == [
            (KITCHEN, "Kitchen quote"),
            (TRIP, "Lisbon trip"),
            (TAXES, "Taxes"),
        ]
        assert set(overview["messages"]) == {n["message_id"] for n in labels}
        # Branches stay out of the chat lists.
        listed = {
            row["session_id"] for row in client.get("/api/agent-chat/sessions").json()["sessions"]
        }
        assert not branches & listed
        chat.holds[TRIP].set()


def test_a_follow_up_lands_in_its_branch_while_another_branch_works(chat: Chat) -> None:
    url = f"/api/agent-chat/sessions/{chat.lead}/messages"
    release = chat.hold(KITCHEN)
    with _client(chat) as client:
        kitchen = client.post(url, json={"text": KITCHEN}).json()["topic"]
        _wait(client, _until, lambda: len(chat.prompts) == 1)
        trip = client.post(url, json={"text": TRIP}).json()["topic"]
        # The Lisbon branch answers while the kitchen branch is still at work.
        _wait(client, _until, lambda: len(chat.prompts) == 2)
        assert chat.prompts[1] == (trip["branch_session"], TRIP)
        assert chat.svc.is_running(kitchen["branch_session"])
        # A follow-up about the kitchen waits in the kitchen branch, nowhere else.
        follow = client.post(url, json={"text": "And the kitchen tiles too"}).json()
        assert follow["topic"]["topic_id"] == kitchen["topic_id"]
        assert follow["topic"]["queued"] is True
        release.set()
        _wait(client, _until, lambda: len(chat.prompts) == 3)
        assert chat.prompts[2] == (kitchen["branch_session"], "And the kitchen tiles too")


def test_a_message_can_be_moved_to_another_branch_or_a_new_one(chat: Chat) -> None:
    url = f"/api/agent-chat/sessions/{chat.lead}/messages"
    with _client(chat) as client:
        kitchen = client.post(url, json={"text": KITCHEN}).json()["topic"]
        trip = client.post(url, json={"text": TRIP}).json()["topic"]
        _wait(client, _until, lambda: len(chat.prompts) == 2)
        # Routed to the kitchen by its words, but it is about the trip.
        wrong = client.post(url, json={"text": "Kitchen-sink packing list"}).json()["topic"]
        assert wrong["topic_id"] == kitchen["topic_id"]
        _wait(client, _until, lambda: len(chat.prompts) == 3)
        moved = client.post(
            f"/api/agent-chat/kael/topics/messages/{wrong['message_id']}/move",
            json={"topic_id": trip["topic_id"]},
        ).json()
        assert moved["moved"] is True and moved["title"] == "Lisbon trip"
        _wait(client, _until, lambda: len(chat.prompts) == 4)
        assert chat.prompts[3] == (trip["branch_session"], "Kitchen-sink packing list")
        assert (
            chat.notices(kitchen["branch_session"], topics.MOVED_OUT_NOTICE)[0]["title"]
            == "Lisbon trip"
        )
        overview = client.get("/api/agent-chat/kael/topics").json()
        assert overview["messages"][wrong["message_id"]] == {
            "topic_id": trip["topic_id"],
            "title": "Lisbon trip",
            "moved": True,
        }
        # Or into a branch of its own.
        fresh = client.post(
            f"/api/agent-chat/kael/topics/messages/{wrong['message_id']}/move",
            json={"title": "Packing"},
        ).json()
        assert fresh["title"] == "Packing" and fresh["topic_id"] not in (
            kitchen["topic_id"],
            trip["topic_id"],
        )
        assert len(client.get("/api/agent-chat/kael/topics").json()["topics"]) == 3
        assert (
            client.post(
                "/api/agent-chat/kael/topics/messages/nope/move",
                json={"topic_id": trip["topic_id"]},
            ).status_code
            == 404
        )


def test_the_main_conversation_answers_about_a_branch_from_its_content(chat: Chat) -> None:
    url = f"/api/agent-chat/sessions/{chat.lead}/messages"
    with _client(chat) as client:
        for text in (KITCHEN, TAXES):
            client.post(url, json={"text": text})
        _wait(client, _until, lambda: len(chat.prompts) == 2)
        _wait(client, _until, lambda: not any(chat.svc.is_running(s) for s, _ in chat.prompts))
        # A question about the topics is the main conversation's own turn.
        answer = client.post(url, json={"text": "Where are we on taxes?"}).json()
        assert answer["turn_id"] and "topic" not in answer
        _wait(client, _until, lambda: not chat.svc.is_running(chat.lead))
    note = chat.lead_notes[-1]
    assert '"Taxes"' in note and "state: waiting" in note and '"Kitchen quote"' in note
    assert "Which year do you need, 2025 or 2026?" in note
    said = [
        e["payload"]["text"]
        for e in chat.store.list_events(chat.lead)
        if e["kind"] == "assistant_text"
    ]
    assert said == ["On Taxes: Which year do you need, 2025 or 2026?"]


def test_the_main_conversation_reads_and_acts_in_a_branch_through_the_routes(chat: Chat) -> None:
    url = f"/api/agent-chat/sessions/{chat.lead}/messages"
    with _client(chat) as client:
        topic = client.post(url, json={"text": KITCHEN}).json()["topic"]
        _wait(client, _until, lambda: len(chat.prompts) == 1)
        _wait(client, _until, lambda: not chat.svc.is_running(topic["branch_session"]))
        read = client.get(f"/api/agent-chat/kael/topics/{topic['topic_id']}").json()
        assert read["title"] == "Kitchen quote"
        assert read["transcript"] == f"Person: {KITCHEN}\n\nYou: Answer to: {KITCHEN}"
        sent = client.post(
            f"/api/agent-chat/kael/topics/{topic['topic_id']}/messages",
            json={"text": "Ask for a second quote"},
        )
        assert sent.status_code == 202
        _wait(client, _until, lambda: len(chat.prompts) == 2)
        assert chat.prompts[1] == (
            topic["branch_session"],
            "[Instruction from the main conversation] Ask for a second quote",
        )
        assert client.get("/api/agent-chat/kael/topics/nope").status_code == 404


def test_a_branch_turn_is_told_its_subject_and_gets_the_brief_once(chat: Chat) -> None:
    async def scenario() -> str:
        topic = await topics.open_topic(chat.svc, chat.lead, "Kitchen quote")
        chat.topics._conn.execute(  # noqa: SLF001
            "UPDATE topics SET brief = 'Earlier: the person moved house.' WHERE topic_id = ?",
            (topic.topic_id,),
        )
        return topic.session_id

    branch = asyncio.run(scenario())
    first = side_threads.context_note(chat.svc, branch)
    assert 'Topic branch "Kitchen quote"' in first and "moved house" in first
    again = side_threads.context_note(chat.svc, branch)
    assert 'Topic branch "Kitchen quote"' in again and "moved house" not in again
    assert side_threads.speaks_as_lead(chat.svc, branch)
    assert side_threads.running_note(chat.svc, branch) == ""
    assert side_threads.context_note(chat.svc, chat.lead) == ""


def test_other_chats_commands_and_existing_chats_are_left_as_shipped(chat: Chat, tmp_path) -> None:
    other = chat.store.create_session(
        provider="openai", model="", effort="", surface="jarvis", cwd=str(tmp_path)
    ).session_id
    with _client(chat) as client:
        # Another chat: answered there, no branch.
        plain = client.post(f"/api/agent-chat/sessions/{other}/messages", json={"text": KITCHEN})
        assert plain.json()["turn_id"]
        _wait(client, _until, lambda: len(chat.prompts) == 1)
        assert chat.prompts[0][0] == other
        assert client.get("/api/agent-chat/kael/topics").json()["topics"] == []
        assert topics.MESSAGE_NOTICE not in str(chat.store.list_events(chat.lead))
    assert side_threads.running_note(chat.svc, chat.lead) == ""
