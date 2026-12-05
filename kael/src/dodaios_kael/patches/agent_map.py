"""Agent map: the route listing the work one chat delegated, for the frontend map.

Every hand-off of the assistant (a coding agent, a mission, a team agent, a
team thread...) already writes a row in the upstream jobs ledger
(``dodaios.orchestrator.jobs``) with the delegating chat as ``owner_session``.
``add_chat_route`` adds ``GET /api/missions/kael/agents/{session_id}``: those
rows, newest first, each with the tokens and models of the agent chat it
started when it has one (``meta.thread``, read from the trace store). Read by
``dodaios/ui/web/frontend/src/kael/agentmap/``.
"""

from __future__ import annotations

import asyncio
from types import ModuleType
from typing import Any

ROUTE = "/kael/agents/{session_id}"


def _thread_usage(thread: str) -> tuple[int | None, list[str]]:
    """Tokens and models the agent chat ``thread`` spent, from its turn spans."""
    from dodaios.orchestrator import traces

    spans = traces.get_store().roots_for_session(thread, limit=200)
    tokens = sum((span.get("tokens_in") or 0) + (span.get("tokens_out") or 0) for span in spans)
    models = []
    for span in spans:
        name = " ".join(
            part for part in (span.get("runner") or span.get("provider"), span.get("model")) if part
        )
        if name and name not in models:
            models.append(name)
    return (tokens or None), models


def chat_agents(session_id: str, limit: int) -> list[dict[str, Any]]:
    """The jobs ``session_id`` started, newest first, as the map's cards."""
    from dodaios.orchestrator import jobs

    agents = []
    for job in jobs.get_ledger().recent(owner_session=session_id, limit=limit):
        thread = str(job.meta.get("thread") or "")
        tokens, models = _thread_usage(thread) if thread else (None, [])
        agents.append(
            {
                "id": job.id,
                "kind": job.kind,
                "title": job.title,
                "state": job.state,
                "status": job.detail if job.detail != job.state else "",
                "progress": jobs.progress_of(job.id),
                "summary": job.summary,
                "error": job.error,
                "cost_usd": job.cost_usd,
                "created_ms": job.created_ms,
                "updated_ms": job.updated_ms,
                "thread": thread,
                "tokens": tokens,
                "models": models,
            }
        )
    agents.sort(key=lambda agent: agent["created_ms"], reverse=True)
    return agents


def add_chat_route(module: ModuleType) -> None:
    """Patch for ``dodaios.ui.web.missions_routes``: runs before the app includes its router."""

    async def list_chat_agents(session_id: str, limit: int = 50) -> dict:
        """The work one chat delegated, newest first."""
        agents = await asyncio.to_thread(chat_agents, session_id, max(1, min(int(limit), 200)))
        return {"agents": agents}

    module.router.add_api_route(ROUTE, list_chat_agents, methods=["GET"])
