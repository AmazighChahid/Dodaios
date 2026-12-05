"""Kill switch patch: the Kael route runs every stop step and reports each count."""

from __future__ import annotations

import asyncio

import dodaios_kael.boot  # noqa: F401  (installs the patches before Dodaios loads)
import httpx
import pytest
from fastapi import FastAPI

from dodaios.ui.web.missions_routes import router
from dodaios_kael.patches import kill_all


class _Chat:
    def __init__(self) -> None:
        self.cancelled: list[str] = []

    def running_session_ids(self) -> list[str]:
        return ["chat-1", "chat-2", "chat-1"]

    async def cancel(self, session_id: str) -> bool:
        self.cancelled.append(session_id)
        return True


class _Controller:
    def __init__(self) -> None:
        self.cancelled: list[str] = []

    def running_mission_ids(self) -> list[str]:
        return ["m1"]

    def cancel_running_mission(self, mission_id: str) -> bool:
        self.cancelled.append(mission_id)
        return True


class _Manager:
    def __init__(self) -> None:
        self.states: list[tuple[str, str]] = []

    async def transition_state(self, mission_id: str, state, **_: object) -> None:
        self.states.append((mission_id, state.value))


def test_route_runs_every_step(monkeypatch: pytest.MonkeyPatch) -> None:
    async def two() -> int:
        return 2

    def boom() -> int:
        raise RuntimeError("no psutil")

    monkeypatch.setattr(kill_all, "_stop_ide_runtime", two)
    monkeypatch.setattr(kill_all, "_kill_hosted_turns", two)
    monkeypatch.setattr(kill_all, "_kill_leftover_clis", boom)
    chat, controller, manager = _Chat(), _Controller(), _Manager()

    async def scenario() -> dict:
        app = FastAPI()
        app.state.agent_chat = chat
        app.state.kontrollierer = controller
        app.state.mission_manager = manager
        app.include_router(router)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return (await client.post("/api/missions/kael/kill-all")).json()

    reply = asyncio.run(scenario())

    assert chat.cancelled == ["chat-1", "chat-2"]
    assert controller.cancelled == ["m1"]
    assert manager.states == [("m1", "CANCELLED")]
    assert reply["counts"] == {"chat_turns": 2, "missions": 1, "ide_workspaces": 2, "hosted_clis": 2}
    assert reply["errors"] == {"leftover_clis": "RuntimeError: no psutil"}
    assert reply["ok"] is False

