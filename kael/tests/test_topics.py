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


def test_word_match_opens_the_first_topic_and_asks_when_the_previous_one_is_cold() -> None:
    decision = routing.word_match("Réserve le train pour Lisbonne", [])
    assert decision == routing.Decision(routing.NEW, "Train Lisbonne")
    # The previous topic is long quiet and nothing ties the message to it: ask.
    decision = routing.word_match("Réserve le train pour Lisbonne", [_view("t1", "Devis cuisine")])
    assert decision == routing.Decision(routing.ASK, "Train Lisbonne", topic_id="t1")


def test_a_new_topic_is_named_by_its_content_words() -> None:
    assert (
        routing.title_from("Trouve-moi trois idées de cadeau pour l'anniversaire de ma sœur")
        == "Idées cadeau anniversaire sœur"
    )
    assert routing.title_from("Peux-tu préparer la déclaration d'impôts ?") == "Déclaration impôts"
    assert routing.title_from("ok") == "Ok"


def test_a_follow_up_continues_the_topic_active_last() -> None:
    now = 1_000_000_000_000
    views = [
        routing.TopicView("t1", "Devis cuisine", [], now - 60_000),
        routing.TopicView("t2", "Voyage Lisbonne", [], now - 3_600_000),
    ]
    assert routing.word_match("Et le budget ?", views, now_ms=now).target == "t1"
    # A message with a subject of its own is not a follow-up: the default never swallows it.
    longer = routing.word_match("Repeindre le salon en vert sauge", views, now_ms=now)
    assert longer == routing.Decision(routing.NEW, "Repeindre salon vert sauge")
    # Too long ago: the person is asked rather than a topic opened behind their back.
    later = routing.word_match("Et le budget ?", views, now_ms=now + 3_600_000)
    assert later.target == routing.ASK and later.topic_id == "t1"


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


# ------------------------------------------- following the previous topic

#: The real failures (topics.db, 2026-12-06). The topic of the React multiplication
#: game, opened at 10:23 by this message; "Oui" at 10:37 was the person's previous one.
_REACT_GOAL = (
    "Objectif : Créer un app react rapide permettant d'effectuer des calcul de "
    "multiplication pour un enfant. La logique des blocs d'opération par exemple 3x3, "
    "4x3 et des blocs de résultat. Tout est mélangé. L'enfant doit sélectionner un. Bloc "
    "et le drag n drop vers l'autre bloc correspondant. L'objectif étant d'associer "
    "opération et résultat. Il faut une dizaine de opération soit 20 bloc + 4/5 pièges à "
    "l'intérieur. Il faut asser d'exercice pour couvrir l'entièreté des opérations au "
    "moins 3 fois afin de garantir l'apprentissage par l'enfant."
)
#: 10:38, routed to a new topic; it continues the game.
_THREE_JS = "Ajoute une animation via three.js de destruction des bloc lorsqu'il s'agit des mêmes."
#: 10:40, the person's own words about the routing (they talk about topics).
_COMPLAINT = (
    "C'est un problème tu créer facilement de nouveau topic alors que dans le cas présent "
    "je te demande d'ajouter une destruction on est toujours sur le même topic."
)
_DEFAULT_RULE = (
    "Très souvent je te préciserai lorsqu'il s'agit d'un nouveau topic par défaut mon "
    "message aura une forte probabilité d'avoir un lien avec le message précédent"
)
#: 10:49, routed into the game's topic; a subject of its own (the link is generic).
_INSTALLABLE = (
    "Pour KAEL de dodaios au lieu d'ouvrir toujours le lien "
    "https://mac-mini.example.ts.net:9443/?view=chats dans safari ou autre, peux tu créer "
    "une app web à installer, encapsulé le site dans une app ? reactn électron ? ce qui te "
    "semble le plus pertinent mais ça m'évite de chercher le lien a chaque fois et d'avoir "
    "une app sur windows ou Mac à lancer facilement."
)
_AT_10_38 = 1_796_550_000_000


def _real_views(now: int = _AT_10_38) -> list[routing.TopicView]:
    return [
        routing.TopicView(
            "1010740772b9",
            "Objectif Créer app react",
            [
                _REACT_GOAL,
                "Oui",
                "C'est en ligne : ouvre http://192.168.1.20:5173 depuis la tablette.",
            ],
            now - 76_000,
            previous=True,
            about=_REACT_GOAL,
        ),
        routing.TopicView(
            "82cf91ea867d",
            "Sert bouton uncollapse KAEL",
            ["a quoi sert le bouton uncollapse pour KAEL ?"],
            now - 40_000_000,
        ),
        routing.TopicView(
            "bb4b48b4944b",
            "Avancement pilotage contrat",
            ["qu'elle est l'avancement de pilotage contrat ?"],
            now - 41_000_000,
        ),
        routing.TopicView("86b1f29dfa36", "Oui", ["oui"], now - 54_000_000),
    ]


def test_the_three_js_follow_up_stays_in_the_react_game_topic(monkeypatch) -> None:
    views = _real_views()
    # Without a model: the topic of the previous message, not a new "Animation" topic.
    assert routing.word_match(_THREE_JS, views, now_ms=_AT_10_38).target == "1010740772b9"
    monkeypatch.setattr(routing, "classifier", None)
    monkeypatch.setattr(routing.time, "time", lambda: _AT_10_38 / 1000)
    assert asyncio.run(routing.decide(_THREE_JS, views)).target == "1010740772b9"
    # The model is told which topic the previous message went to, and that it is the default.
    prompt = routing._prompt(_THREE_JS, views, now_ms=_AT_10_38)  # noqa: SLF001
    marked = [line for line in prompt.splitlines() if "PREVIOUS" in line]
    assert len(marked) == 1 and "id=1010740772b9" in marked[0] and "1 min ago" in marked[0]
    assert 'about: "Objectif : Créer un app react' in marked[0]
    assert "continues the topic of the person's previous message" in routing._SYSTEM  # noqa: SLF001
    assert routing._parse('{"target": "1010740772b9"}', views).target == "1010740772b9"  # noqa: SLF001


def test_the_react_game_conversation_keeps_its_branch_and_only_its_subject(chat: Chat) -> None:
    url = f"/api/agent-chat/sessions/{chat.lead}/messages"
    with _client(chat) as client:
        first = client.post(url, json={"text": _REACT_GOAL}).json()["topic"]
        assert first["title"] == "Objectif Créer app react"
        _wait(client, _until, lambda: len(chat.prompts) == 1)
        for text in ("Oui", _THREE_JS):
            routed = client.post(url, json={"text": text}).json()["topic"]
            assert routed["topic_id"] == first["topic_id"]
        # The installable-app request is not the maths game: a branch of its own.
        other = client.post(url, json={"text": _INSTALLABLE}).json()["topic"]
        assert other["topic_id"] != first["topic_id"]
        assert len(client.get("/api/agent-chat/kael/topics").json()["topics"]) == 2


def test_the_default_never_swallows_a_message_about_something_else(monkeypatch) -> None:
    """10:49: the installable-app request went into the maths game's topic, whose latest
    exchanges were about the assistant's topic routing. What the topic is about is
    its title and opening message: the request opens a topic of its own."""
    at_10_49 = _AT_10_38 + 11 * 60_000
    views = _real_views(at_10_49)
    views[0].recent = [
        _THREE_JS,
        _COMPLAINT,
        _DEFAULT_RULE,
        "Compris : dans KAEL de Dodaios, le routage des topics suivra le topic précédent "
        "par défaut, et je te demanderai en cas de doute.",
    ]
    views[0].updated_ms = at_10_49 - 490_000
    assert routing.word_match(_INSTALLABLE, views, now_ms=at_10_49).target == routing.NEW
    monkeypatch.setattr(routing, "classifier", None)
    monkeypatch.setattr(routing.time, "time", lambda: at_10_49 / 1000)
    assert asyncio.run(routing.decide(_INSTALLABLE, views)).target == routing.NEW
    # Naming another topic's subject beats an editing verb.
    named = routing.word_match("Pour KAEL, ajoute un mode app installable", views, now_ms=at_10_49)
    assert named.target == routing.NEW
    # The game's own follow-ups still stay, short or long.
    for text in (
        "Fais les blocs plus gros",
        "Le score ne s'affiche pas",
        "Ajoute un compteur de bonnes réponses en haut de l'écran pour motiver",
    ):
        assert routing.word_match(text, views, now_ms=at_10_49).target == "1010740772b9"
    # The model is told what the topic is about, and that drift does not change it.
    prompt = routing._prompt(_INSTALLABLE, views, now_ms=at_10_49)  # noqa: SLF001
    assert 'about: "Objectif : Créer un app react' in prompt
    system = routing._SYSTEM  # noqa: SLF001
    assert "never takes a message whose subject plainly differs" in system
    new = routing._parse('{"target": "new", "title": "App web KAEL"}', views)  # noqa: SLF001
    assert new == routing.Decision(routing.NEW, "App web KAEL", "model")


def test_a_message_that_says_it_is_a_new_subject_opens_one(monkeypatch) -> None:
    views = _real_views()
    for text, title in (
        ("Nouveau sujet : réserver un restaurant samedi soir", "Restaurant samedi soir"),
        ("Ok, autre sujet, le contrôle technique de la voiture", "Contrôle technique voiture"),
        ("C'est un nouveau topic : la déclaration d'impôts", "Déclaration impôts"),
        ("New topic: dentist appointment", "Dentist appointment"),
    ):
        assert routing.word_match(text, views, now_ms=_AT_10_38) == routing.Decision(
            routing.NEW, title, via="person"
        )

    async def would_continue(text, seen):
        return routing.Decision("1010740772b9", via="model")

    # The person's word beats the model's.
    monkeypatch.setattr(routing, "classifier", would_continue)
    said = asyncio.run(routing.decide("Nouveau sujet : réserver un restaurant", views))
    assert said.target == routing.NEW and said.via == "person"
    # Talking about topics is not opening one (the person's own messages that day):
    # it is for the main conversation, which organises the topics.
    for text in (_COMPLAINT, _DEFAULT_RULE):
        assert routing.says_new_subject(text) is None
        assert routing.word_match(text, views, now_ms=_AT_10_38).target == routing.MAIN
    # Saying it is the same subject keeps it there.
    same = "Ce n'est pas un nouveau sujet, ajoute un bouton rejouer"
    assert routing.says_new_subject(same) is None
    assert routing.word_match(same, views, now_ms=_AT_10_38).target == "1010740772b9"


def test_another_topic_by_its_words_status_and_greetings_to_main() -> None:
    views = _real_views()
    # Plainly about another open topic: that topic, though it was not the previous one.
    other = routing.word_match("Et le pilotage du contrat, on avance ?", views, now_ms=_AT_10_38)
    assert other.target == "bb4b48b4944b"
    # A question about where things stand, or a greeting, is the main conversation's.
    for text in ("Où en est le pilotage contrat ?", "Fais le point sur tous les sujets"):
        assert routing.word_match(text, views, now_ms=_AT_10_38).target == routing.MAIN
    for text in ("Bonjour !", "Merci beaucoup", "Hello"):
        assert routing.word_match(text, views, now_ms=_AT_10_38).target == routing.MAIN
    assert routing._parse('{"target": "main"}', views).target == routing.MAIN  # noqa: SLF001


def test_a_genuine_doubt_asks_topic_x_or_a_new_subject(monkeypatch) -> None:
    hours_later = _AT_10_38 + 5 * 3_600_000
    views = _real_views()
    asked = routing.word_match("Un logo pour la tablette", views, now_ms=hours_later)
    assert asked == routing.Decision(routing.ASK, "Logo tablette", topic_id="1010740772b9")
    # The model may ask too; it names the topic, else the previous one is named.
    parsed = routing._parse(  # noqa: SLF001
        '{"target": "ask", "topic": "1010740772b9", "title": "Logo"}', views
    )
    assert parsed == routing.Decision(routing.ASK, "Logo", "model", "1010740772b9")
    unnamed = routing._parse('{"target": "ask", "title": "Logo"}', views)  # noqa: SLF001
    assert unnamed is not None and unnamed.topic_id == "1010740772b9"

    async def unsure(text, seen):
        return routing.Decision(routing.ASK, via="model", topic_id="1010740772b9")

    monkeypatch.setattr(routing, "classifier", unsure)
    decided = asyncio.run(routing.decide("Un logo pour la tablette", views))
    assert decided.target == routing.ASK and decided.title == "Logo tablette"
    # With no topic to name, there is nothing to ask: a new topic.
    assert asyncio.run(routing.decide("Un logo pour la tablette", [])).target == routing.NEW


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


async def _unsure(text: str, views: list[routing.TopicView]) -> routing.Decision | None:
    """The model in genuine doubt about any message starting with "Maybe"."""
    if text.startswith("Maybe"):
        previous = next(view for view in views if view.previous)
        return routing.Decision(routing.ASK, "Destruction animation", "model", previous.topic_id)
    return await _keywords(text, views)


async def _stop_timers() -> None:
    for timer in list(topics._timers):  # noqa: SLF001
        timer.cancel()


def test_in_doubt_the_person_answers_in_one_tap_and_the_message_goes_there(
    chat: Chat, monkeypatch
) -> None:
    monkeypatch.setattr(routing, "classifier", _unsure)
    url = f"/api/agent-chat/sessions/{chat.lead}/messages"
    with _client(chat) as client:
        kitchen = client.post(url, json={"text": KITCHEN}).json()["topic"]
        _wait(client, _until, lambda: len(chat.prompts) == 1)
        sent = client.post(url, json={"text": "Maybe a destruction animation"}).json()
        assert sent["turn_id"] == "" and sent["aside"] == sent["topic"]["question_id"]
        assert sent["topic"]["asked"] is True and sent["topic"]["title"] == "Kitchen quote"
        question = chat.notices(chat.lead, topics.QUESTION_NOTICE)[0]
        assert (question["topic_id"], question["title"], question["new_title"]) == (
            kitchen["topic_id"],
            "Kitchen quote",
            "Destruction animation",
        )
        # Held until the person answers: no branch runs it.
        assert len(chat.prompts) == 1
        answer = f"/api/agent-chat/kael/topics/questions/{question['question_id']}/answer"
        new = client.post(answer, json={"choice": "new"}).json()
        assert new["title"] == "Destruction animation" and new["topic_id"] != kitchen["topic_id"]
        _wait(client, _until, lambda: len(chat.prompts) == 2)
        assert chat.prompts[1] == (new["branch_session"], "Maybe a destruction animation")
        assert client.post(answer, json={"choice": "topic"}).status_code == 409
        overview = client.get("/api/agent-chat/kael/topics").json()
        assert overview["messages"][question["question_id"]]["topic_id"] == new["topic_id"]
        # Answered "topic X": it goes on in that topic.
        again = client.post(url, json={"text": "Maybe with sound"}).json()["topic"]
        assert again["topic_id"] == new["topic_id"]
        client.post(
            f"/api/agent-chat/kael/topics/questions/{again['question_id']}/answer",
            json={"choice": "topic"},
        )
        _wait(client, _until, lambda: len(chat.prompts) == 3)
        assert chat.prompts[2] == (new["branch_session"], "Maybe with sound")
        assert len(client.get("/api/agent-chat/kael/topics").json()["topics"]) == 2
        assert (
            client.post(
                "/api/agent-chat/kael/topics/questions/nope/answer", json={"choice": "new"}
            ).status_code
            == 404
        )
        _wait(client, _stop_timers)


def test_an_unanswered_question_never_loses_the_message(chat: Chat, monkeypatch) -> None:
    monkeypatch.setattr(routing, "classifier", _unsure)
    monkeypatch.setattr(topics, "ASK_WAIT_S", 0.05)
    url = f"/api/agent-chat/sessions/{chat.lead}/messages"
    with _client(chat) as client:
        kitchen = client.post(url, json={"text": KITCHEN}).json()["topic"]
        _wait(client, _until, lambda: len(chat.prompts) == 1)
        asked = client.post(url, json={"text": "Maybe a destruction animation"}).json()["topic"]
        # Nobody answers: it goes to topic X, where it would have gone by default.
        _wait(client, _until, lambda: len(chat.prompts) == 2)
        assert chat.prompts[1] == (kitchen["branch_session"], "Maybe a destruction animation")
        overview = client.get("/api/agent-chat/kael/topics").json()
        assert overview["messages"][asked["question_id"]]["topic_id"] == kitchen["topic_id"]
        # The person sends their next message without answering: the held one goes
        # first, to its default, then the new one.
        monkeypatch.setattr(topics, "ASK_WAIT_S", 3_600.0)
        client.post(url, json={"text": "Maybe a progress bar"})
        _wait(client, _until, lambda: not chat.svc.is_running(kitchen["branch_session"]))
        client.post(url, json={"text": "And the kitchen tiles too"})
        _wait(client, _until, lambda: len(chat.prompts) == 4)
        assert chat.prompts[2:] == [
            (kitchen["branch_session"], "Maybe a progress bar"),
            (kitchen["branch_session"], "And the kitchen tiles too"),
        ]
        assert not get_store_pending(chat)
        _wait(client, _stop_timers)


def get_store_pending(chat: Chat) -> list:
    return chat.topics.pending_questions(chat.lead)


def test_an_archived_topic_is_hidden_from_the_router_but_keeps_its_work(chat: Chat) -> None:
    url = f"/api/agent-chat/sessions/{chat.lead}/messages"
    release = chat.hold(KITCHEN)
    with _client(chat) as client:
        kitchen = client.post(url, json={"text": KITCHEN}).json()["topic"]
        _wait(client, _until, lambda: len(chat.prompts) == 1)
        archived = client.post(f"/api/agent-chat/kael/topics/{kitchen['topic_id']}/archive")
        assert archived.status_code == 200
        assert archived.json()["archived"] is True
        # Archiving stops nothing: the kitchen turn is still at work, and finishes.
        assert chat.svc.is_running(kitchen["branch_session"])
        overview = client.get("/api/agent-chat/kael/topics").json()
        card = next(c for c in overview["topics"] if c["topic_id"] == kitchen["topic_id"])
        assert card["archived"] is True and card["state"] == "running"
        # Its routed message still says where it went (the thread keeps it).
        assert overview["messages"][kitchen["message_id"]]["topic_id"] == kitchen["topic_id"]
        # A new message on that subject opens a new branch instead.
        again = client.post(url, json={"text": "And the kitchen tiles too"}).json()["topic"]
        assert again["topic_id"] != kitchen["topic_id"]
        # Nothing can be moved into it either.
        moved = client.post(
            f"/api/agent-chat/kael/topics/messages/{again['message_id']}/move",
            json={"topic_id": kitchen["topic_id"]},
        )
        assert moved.status_code == 404
        release.set()
        _wait(client, _until, lambda: not chat.svc.is_running(kitchen["branch_session"]))
        assert client.post("/api/agent-chat/kael/topics/nope/archive").status_code == 404


def test_archiving_keeps_its_first_time_and_old_databases_gain_the_column(tmp_path) -> None:
    import sqlite3

    path = tmp_path / "old.db"
    conn = sqlite3.connect(path)
    conn.executescript(
        "CREATE TABLE topics (topic_id TEXT PRIMARY KEY, parent_session TEXT NOT NULL, "
        "session_id TEXT NOT NULL UNIQUE, title TEXT NOT NULL, brief TEXT NOT NULL DEFAULT '', "
        "created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL);"
        "INSERT INTO topics VALUES ('t1', 'main', 's1', 'Kitchen', '', 1, 1);"
    )
    conn.commit()
    conn.close()
    store = TopicStore(path)
    try:
        assert store.topic("t1") is not None and not store.topic("t1").archived
        assert store.archive("t1") and not store.archive("nope")
        first = store.topic("t1").archived_ms
        assert first > 0
        store.archive("t1")
        assert store.topic("t1").archived_ms == first
        assert [t.topic_id for t in store.topics("main")] == ["t1"]
        assert store.topics("main", archived=False) == []
    finally:
        store.close()
