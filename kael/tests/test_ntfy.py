"""ntfy patch: a note when a turn the person started is over, and only then."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import dodaios_kael.boot  # noqa: F401  (installs the patches before Dodaios loads)
from dodaios_kael.patches import ntfy

from dodaios.agent_chat import attention


class FakeService:
    def __init__(self) -> None:
        self.listeners: list[Any] = []
        self.store = SimpleNamespace(get_session=lambda sid: SimpleNamespace(title="Budget  plan"))

    def add_event_listener(self, listener: Any) -> None:
        if listener not in self.listeners:
            self.listeners.append(listener)

    def emit(self, session_id: str, kind: str, **payload: Any) -> None:
        for listener in list(self.listeners):
            listener(session_id, {"kind": kind, "payload": payload})


def run_turns(settings: ntfy.Settings, script: Any) -> list[dict[str, Any]]:
    sent: list[dict[str, Any]] = []

    async def sender(note: dict[str, Any]) -> None:
        sent.append(note)

    async def scenario() -> None:
        service = FakeService()
        notifier = ntfy.NtfyNotifier(settings, service, sender)
        service.add_event_listener(notifier.listener)
        script(service)
        await asyncio.sleep(0.05)

    asyncio.run(scenario())
    return sent


def typed_turn(service: FakeService, session: str = "chat-1", *, status: str = "done", ms: int = 90_000) -> None:
    service.emit(session, "user_message", text="go")
    service.emit(session, "turn_started", turn_id="t1")
    service.emit(session, "turn_finished", turn_id="t1", status=status, duration_ms=ms)


def test_a_finished_typed_turn_sends_one_note_without_the_chat_title() -> None:
    sent = run_turns(ntfy.Settings(topic="t0p1c", click_url="https://dodaios.example"), typed_turn)
    assert len(sent) == 1
    note = sent[0]
    assert note["topic"] == "t0p1c"
    assert note["title"] == "Chat terminé"
    assert note["message"] == "Terminé en 1 min 30 s."
    assert note["click"] == "https://dodaios.example/?view=chats"
    assert "Budget" not in str(note)


def test_the_tap_opens_the_chat_that_finished() -> None:
    notifier = ntfy.NtfyNotifier(ntfy.Settings(topic="t", click_url="https://dodaios.example/"))
    assert notifier.chat_link("chat-1") == "https://dodaios.example/?view=chats"
    assert notifier.chat_link("society:researcher") == "https://dodaios.example/?view=chats&agent=researcher"
    assert notifier.chat_link("society:researcher:routine:t1:r1") == "https://dodaios.example/?view=chats&agent=researcher"
    assert ntfy.NtfyNotifier(ntfy.Settings(topic="t")).chat_link("chat-1") == ""


def test_the_chat_title_is_sent_only_when_asked() -> None:
    sent = run_turns(ntfy.Settings(topic="t", include_title=True, language="en"), typed_turn)
    assert sent[0]["title"] == "Budget plan"
    assert sent[0]["message"] == "Finished in 1 min 30 s."


def test_quiet_for_short_turns_background_turns_cancelled_turns_and_agent_messages() -> None:
    settings = ntfy.Settings(topic="t", min_seconds=15)

    def script(service: FakeService) -> None:
        typed_turn(service, "short", ms=3_000)
        service.emit("routine", "turn_started", turn_id="r1")  # nobody typed: a routine
        service.emit("routine", "turn_finished", turn_id="r1", status="done", duration_ms=60_000)
        typed_turn(service, "cancelled", status="cancelled")
        service.emit("agent", "user_message", text="from an agent", author="agent-7")
        service.emit("agent", "turn_started", turn_id="a1")
        service.emit("agent", "turn_finished", turn_id="a1", status="done", duration_ms=60_000)

    assert run_turns(settings, script) == []


def test_an_error_is_told_unless_switched_off() -> None:
    def script(service: FakeService) -> None:
        typed_turn(service, status="error")

    told = run_turns(ntfy.Settings(topic="t"), script)
    assert told[0]["priority"] == 4 and "erreur" in told[0]["message"]
    assert run_turns(ntfy.Settings(topic="t", notify_errors=False), script) == []


def test_settings_come_from_the_file_and_no_topic_means_off(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("KAEL_NTFY_TOPIC", raising=False)
    path = tmp_path / "ntfy.toml"
    assert ntfy.load_settings(path) is None
    path.write_text('topic = "abc"\nserver = "https://ntfy.example/"\nmin_seconds = 5\nlanguage = "en"\n', encoding="utf-8")
    loaded = ntfy.load_settings(path)
    assert loaded == ntfy.Settings(topic="abc", server="https://ntfy.example", min_seconds=5.0, language="en")
    monkeypatch.setenv("KAEL_NTFY_TOPIC", "from-env")
    assert ntfy.load_settings(path).topic == "from-env"


def test_installing_the_attention_list_also_attaches_the_notifier(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("JARVIS_DATA_DIR", str(tmp_path))
    (tmp_path / "kael").mkdir()
    (tmp_path / "kael" / "ntfy.toml").write_text('topic = "abc"\n', encoding="utf-8")
    service = FakeService()
    result = attention.install(service)
    assert isinstance(service.kael_ntfy, ntfy.NtfyNotifier)
    assert len(service.listeners) == 2
    assert attention.install(service) is result
    assert len(service.listeners) == 2


def test_durations_read_naturally() -> None:
    assert ntfy.format_duration(42) == "42 s"
    assert ntfy.format_duration(125) == "2 min 05 s"
    assert ntfy.format_duration(3_900) == "1 h 05 min"
