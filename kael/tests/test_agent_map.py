"""Agent map patches: a chat's delegations are linked and listed by the Kael route."""

from __future__ import annotations

import asyncio
from pathlib import Path

import dodaios_kael.boot  # noqa: F401  (installs the patches before Dodaios loads)
import httpx
from dodaios_kael.patches import agent_map
from fastapi import FastAPI

from dodaios.core.protocols import ChatTurn, current_chat_turn
from dodaios.missions.manager import MissionManager
from dodaios.ui.web.missions_routes import router


def _turn(session_id: str) -> ChatTurn:
    return ChatTurn(
        session_id=session_id,
        turn_id=f"{session_id}-t1",
        user_text="go",
        direct_user=True,
        trace_id="tr",
    )


async def _dispatch(mgr: MissionManager, prompt: str, session_id: str | None) -> str:
    token = current_chat_turn.set(_turn(session_id) if session_id else None)
    try:
        return await mgr.dispatch(prompt=prompt, language="en")
    finally:
        current_chat_turn.reset(token)


def test_route_lists_only_that_chats_missions(tmp_path: Path) -> None:
    async def scenario() -> None:
        mgr = MissionManager(tmp_path / "missions.db")
        await mgr.start()
        try:
            first = await _dispatch(mgr, "Task: Audit the skills", "chat-1")
            await _dispatch(mgr, "Other chat", "chat-2")
            await _dispatch(mgr, "From the REST API", None)
            second = await _dispatch(mgr, "Budget the listing", "chat-1")

            app = FastAPI()
            app.include_router(router)
            app.state.mission_manager = mgr
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                listed = (await client.get("/api/missions/kael/chat/chat-1")).json()
                empty = (await client.get("/api/missions/kael/chat/nobody")).json()
                detail = await client.get(f"/api/missions/{first}")
        finally:
            await mgr.stop()

        assert [m["id"] for m in listed["missions"]] == [second, first]
        assert listed["total"] == 2
        assert listed["missions"][1]["prompt"] == "Task: Audit the skills"
        assert empty == {"missions": [], "total": 0}
        assert detail.status_code == 200  # the shipped routes still answer next to the Kael one

    asyncio.run(scenario())


def test_dispatch_without_a_chat_links_nothing(tmp_path: Path) -> None:
    async def scenario() -> int:
        mgr = MissionManager(tmp_path / "missions.db")
        await mgr.start()
        try:
            await _dispatch(mgr, "From the REST API", None)
            cur = await mgr.store.conn.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE name = 'kael_mission_chats'"
            )
            count = (await cur.fetchone())[0]
            await cur.close()
            return count
        finally:
            await mgr.stop()

    assert asyncio.run(scenario()) == 0


def test_spawn_worker_delegation_lands_on_the_chats_map(tmp_path: Path) -> None:
    """End to end: the assistant's spawn_worker dispatches in a background task;
    the copied context still carries the chat turn, so the mission is linked."""
    from uuid import uuid4

    from dodaios.core.bus import EventBus
    from dodaios.core.protocols import ExecutionContext
    from dodaios.plugins.tool.spawn_worker import SpawnWorkerTool

    async def scenario() -> list[tuple]:
        mgr = MissionManager(tmp_path / "missions.db")
        await mgr.start()
        try:
            tool = SpawnWorkerTool(bus=EventBus(), manager=mgr)
            ctx = ExecutionContext(trace_id=uuid4(), user_utterance="", config={}, memory_read=None)
            token = current_chat_turn.set(_turn("chat-9"))
            try:
                await tool.execute({"utterance": "audit it", "action": "audits the repo"}, ctx)
            finally:
                current_chat_turn.reset(token)
            for _ in range(50):  # the dispatch runs in a fire-and-forget task
                await asyncio.sleep(0.02)
                rows = await agent_map.chat_missions(mgr.store.conn, "chat-9", 10)
                if rows:
                    return rows
            return []
        finally:
            await mgr.stop()

    assert len(asyncio.run(scenario())) == 1
