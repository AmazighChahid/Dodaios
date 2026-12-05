"""Agent map patch: the Kael route lists the work a chat delegated, from the jobs ledger."""

from __future__ import annotations

import asyncio
from pathlib import Path

import dodaios_kael.boot  # noqa: F401  (installs the patches before Dodaios loads)
import httpx
from fastapi import FastAPI

from dodaios.orchestrator import jobs, traces
from dodaios.ui.web.missions_routes import router


def test_route_lists_that_chats_delegations_with_their_usage(tmp_path: Path) -> None:
    ledger = jobs.JobLedger(tmp_path / "jobs.db")
    store = traces.TraceStore(tmp_path / "traces.db")
    jobs.set_ledger(ledger)
    traces.set_store(store)
    try:
        ledger.create(
            "ide_submission",
            job_id="job_code",
            owner_session="chat-1",
            title="Claude Code: Audit the skills",
            meta={"thread": "thread-1"},
        )
        ledger.create("mission", job_id="job_other", owner_session="chat-2", title="Other chat")
        ledger.create("mission", job_id="job_mission", owner_session="chat-1", title="Budget it")
        ledger.update("job_mission", state="done", summary="Budget ready")
        store.open_span("s1", session_id="thread-1", runner="claude-cli", model="opus")
        store.close_span("s1", status="done", tokens_in=1_000, tokens_out=500)

        async def scenario() -> tuple[dict, dict]:
            app = FastAPI()
            app.include_router(router)
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                listed = (await client.get("/api/missions/kael/agents/chat-1")).json()
                empty = (await client.get("/api/missions/kael/agents/nobody")).json()
            return listed, empty

        listed, empty = asyncio.run(scenario())
    finally:
        jobs.set_ledger(None)
        traces.set_store(None)
        ledger.close()
        store.close()

    by_id = {agent["id"]: agent for agent in listed["agents"]}
    assert set(by_id) == {"job_code", "job_mission"}
    assert by_id["job_code"]["thread"] == "thread-1"
    assert by_id["job_code"]["tokens"] == 1_500
    assert by_id["job_code"]["models"] == ["claude-cli opus"]
    assert by_id["job_mission"]["state"] == "done"
    assert by_id["job_mission"]["summary"] == "Budget ready"
    assert by_id["job_mission"]["tokens"] is None
    assert empty == {"agents": []}
