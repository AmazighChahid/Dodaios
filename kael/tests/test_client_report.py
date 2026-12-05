"""Client report patch: a device's measurements land in a file under the data dir."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import dodaios_kael.boot  # noqa: F401  (installs the patches before Dodaios loads)
import httpx
import pytest
from fastapi import FastAPI

from dodaios.ui.web.missions_routes import router


def post(body: bytes) -> dict:
    async def scenario() -> dict:
        app = FastAPI()
        app.include_router(router)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            return (await client.post("/api/missions/kael/client-report", content=body)).json()

    return asyncio.run(scenario())


def test_a_report_is_appended_and_junk_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("JARVIS_DATA_DIR", str(tmp_path))
    assert post(json.dumps({"innerWidth": 390, "railButton": "48x48"}).encode()) == {"ok": True}
    assert post(b"not json") == {"ok": False}
    assert post(b"[1, 2]") == {"ok": False}
    assert post(b"x" * 5000) == {"ok": False}
    lines = (tmp_path / "kael" / "client-reports.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(lines) == 1
    assert json.loads(lines[0])["innerWidth"] == 390
