"""Agent map: which chat delegated which mission, and the route listing one chat's missions.

Upstream does not record the chat behind a mission. ``link_dispatch`` wraps
``MissionManager.dispatch``: when a chat turn is current (spawn_worker's
background task copies the delegating turn's context), it stores the mission
and that chat in the Kael table ``kael_mission_chats`` of the missions
database. ``add_chat_route`` adds ``GET /api/missions/kael/chat/{session_id}``,
read by the frontend in ``dodaios/ui/web/frontend/src/kael/agentmap/``.

No ``from __future__ import annotations`` here: FastAPI must see the real
``Request`` class, imported inside ``add_chat_route`` so that loading this
module at interpreter start stays free of FastAPI.
"""

import functools
import logging
import time
from types import ModuleType
from typing import Any

log = logging.getLogger("dodaios_kael")

ROUTE = "/kael/chat/{session_id}"
_SCHEMA = (
    "CREATE TABLE IF NOT EXISTS kael_mission_chats ("
    "mission_id TEXT PRIMARY KEY, chat_session_id TEXT NOT NULL,"
    " chat_turn_id TEXT, created_ms INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS kael_mission_chats_session ON kael_mission_chats (chat_session_id)",
)


async def _ensure_table(conn: Any) -> None:
    for statement in _SCHEMA:
        await conn.execute(statement)


async def record_link(conn: Any, mission_id: str, session_id: str, turn_id: str | None) -> None:
    """Remember that ``session_id`` delegated ``mission_id`` (the store runs in autocommit)."""
    await _ensure_table(conn)
    await conn.execute(
        "INSERT OR IGNORE INTO kael_mission_chats"
        " (mission_id, chat_session_id, chat_turn_id, created_ms) VALUES (?, ?, ?, ?)",
        (mission_id, session_id, turn_id, int(time.time() * 1000)),
    )


async def chat_missions(conn: Any, session_id: str, limit: int) -> list[tuple]:
    """The missions ``session_id`` delegated, newest first, as rows of the missions table."""
    await _ensure_table(conn)
    cur = await conn.execute(
        "SELECT m.id, m.prompt, m.state, m.language, m.created_ms, m.updated_ms,"
        " m.iteration, m.cost_usd "
        "FROM missions m JOIN kael_mission_chats k ON k.mission_id = m.id "
        "WHERE k.chat_session_id = ? ORDER BY m.created_ms DESC, m.id DESC LIMIT ?",
        (session_id, limit),
    )
    rows = list(await cur.fetchall())
    await cur.close()
    return rows


def link_dispatch(module: ModuleType) -> None:
    """Patch for ``dodaios.missions.manager``."""
    from dodaios.core.protocols import current_chat_turn

    owner = module.MissionManager
    shipped = owner.dispatch

    @functools.wraps(shipped)
    async def dispatch(self, *args: Any, **kwargs: Any) -> str:  # noqa: ANN001
        mission_id = await shipped(self, *args, **kwargs)
        turn = current_chat_turn.get()
        if turn is not None:
            try:
                await record_link(self.store.conn, mission_id, turn.session_id, turn.turn_id)
            except Exception:
                # The mission runs either way; only its place on the agent map is lost.
                log.exception(
                    "kael: agent map could not link mission %s to chat %s",
                    mission_id,
                    turn.session_id,
                )
        return mission_id

    owner.dispatch = dispatch


def add_chat_route(module: ModuleType) -> None:
    """Patch for ``dodaios.ui.web.missions_routes``: runs before the app includes its router."""
    from fastapi import Request

    async def list_chat_missions(
        request: Request, session_id: str, limit: int = 100
    ) -> dict[str, Any]:
        """One agent-chat session's missions, newest first, shaped like the list endpoint."""
        mgr = module._require_manager(request)
        rows = await chat_missions(mgr.store.conn, session_id, max(1, min(int(limit), 1000)))
        missions = [
            {
                "id": r[0],
                "prompt": module._prompt_preview(r[1]),
                "state": r[2],
                "language": r[3],
                "created_ms": int(r[4]),
                "updated_ms": int(r[5]),
                "iteration": int(r[6]),
                "cost_usd": float(r[7]),
            }
            for r in rows
        ]
        return {"missions": missions, "total": len(missions)}

    module.router.add_api_route(ROUTE, list_chat_missions, methods=["GET"])
