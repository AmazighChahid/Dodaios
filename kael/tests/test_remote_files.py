"""Remote files patch: a chat's file opens from another device, secrets stay closed."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import dodaios_kael.boot  # noqa: F401  (installs the patches before Dodaios loads)
import httpx
import pytest
from dodaios_kael.patches import remote_files
from fastapi import FastAPI

from dodaios.ui.web import agentic_ide_routes


def post(base_url: str, body: dict[str, Any]) -> httpx.Response:
    async def scenario() -> httpx.Response:
        app = FastAPI()
        app.include_router(agentic_ide_routes.router)
        transport = httpx.ASGITransport(app=app, client=("100.64.0.9", 5000))
        async with httpx.AsyncClient(transport=transport, base_url=base_url) as client:
            return await client.post("/api/agentic-ide/workspaces/w1/outside-files", json=body)

    return asyncio.run(scenario())


@pytest.fixture()
def workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    folder = tmp_path / "Dev_Work"
    folder.mkdir()
    (folder / "PROJET.md").write_text("# Projets\n", encoding="utf-8")
    (folder / ".env").write_text("SECRET=1\n", encoding="utf-8")
    (tmp_path / "outside.md").write_text("outside\n", encoding="utf-8")

    async def fake_folder(workspace_id: str) -> str:
        return str(folder)

    monkeypatch.setattr(agentic_ide_routes, "_workspace_folder", fake_folder)
    monkeypatch.setattr(agentic_ide_routes.outside_files, "grant", lambda folder, target: target.as_posix())
    return folder


def test_a_remote_request_opens_a_workspace_file(workspace: Path) -> None:
    reply = post("https://dodaios.example", {"path": str(workspace / "PROJET.md")})
    assert reply.status_code == 200
    assert reply.json()["path"] == "PROJET.md"


def test_a_remote_request_opens_a_file_outside_the_workspace(workspace: Path) -> None:
    reply = post("https://dodaios.example", {"path": str(workspace.parent / "outside.md")})
    assert reply.status_code == 200
    assert reply.json()["path"].endswith("outside.md")


def test_a_remote_request_never_opens_a_secret(workspace: Path) -> None:
    reply = post("https://dodaios.example", {"path": str(workspace / ".env")})
    assert reply.status_code == 403


def test_a_missing_file_is_still_not_found(workspace: Path) -> None:
    assert post("https://dodaios.example", {"path": str(workspace / "nope.md")}).status_code == 404


def test_secret_detection() -> None:
    secret = remote_files.is_secret_path
    assert secret(Path("/Users/me/.ssh/id_ed25519.pub"))
    assert secret(Path("/Users/me/project/.env.local"))
    assert secret(Path("/Users/me/certs/site.pem"))
    assert secret(Path("/Users/me/.config/gcloud/credentials.db"))
    assert not secret(Path("/Users/me/project/README.md"))
    assert not secret(Path("/Users/me/project/environment.md"))
