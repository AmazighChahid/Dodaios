"""Kill switch: one route that ends every LLM session Dodaios started.

``add_kill_route`` adds ``POST /api/missions/kael/kill-all``, called by the
button next to the agent map in the assistant chat. In order, each step best
effort and counted:

1. every running chat turn is cancelled the ordinary way (the chat closes it);
2. every running mission is set CANCELLED, then its run task is cancelled;
3. the Agentic IDE runtime is stopped (every coding pane of every workspace);
4. every CLI the turn host still holds is killed, idle warm ones included;
5. backstop: any coding agent CLI still below this process or the turn host
   is terminated, then killed after a grace period.

Nothing outside Dodaios's own process tree is touched.
"""

from __future__ import annotations

import asyncio
import logging
import os
from types import ModuleType
from typing import Any

from fastapi import Request

log = logging.getLogger("dodaios_kael")

ROUTE = "/kael/kill-all"
CANCEL_TIMEOUT_S = 20.0
GRACE_S = 3.0


async def _cancel_chat_turns(app_state: Any) -> int:
    svc = getattr(app_state, "agent_chat", None)
    if svc is None:
        return 0
    sessions = list(dict.fromkeys(svc.running_session_ids()))
    if not sessions:
        return 0
    results = await asyncio.wait_for(
        asyncio.gather(*(svc.cancel(sid) for sid in sessions), return_exceptions=True),
        timeout=CANCEL_TIMEOUT_S,
    )
    return sum(1 for result in results if result is True)


async def _cancel_missions(module: ModuleType, app_state: Any) -> int:
    controller = getattr(app_state, "kontrollierer", None)
    manager = getattr(app_state, "mission_manager", None)
    if controller is None or manager is None:
        return 0
    cancelled = 0
    for mission_id in list(controller.running_mission_ids()):
        try:
            await manager.transition_state(
                mission_id, module.MissionState.CANCELLED, reason="kael_kill_all", source_actor="ui"
            )
        except (module.IllegalStateTransition, KeyError):
            pass
        if controller.cancel_running_mission(mission_id):
            cancelled += 1
    return cancelled


async def _stop_ide_runtime() -> int:
    from dodaios.agentic_ide.session import get_registry

    return await get_registry().stop_runtime()


async def _kill_hosted_turns() -> int:
    from dodaios.agent_chat import turn_host_client

    client = await turn_host_client.get_client(start=False)
    if client is None or not client.connected:
        return 0
    reply = await client._request({"op": "list"})
    killed = 0
    for turn in reply.get("turns") or ():
        if isinstance(turn, dict) and turn.get("alive") and turn.get("id"):
            if client._send({"op": "kill", "id": str(turn["id"])}):
                killed += 1
    return killed


def _kill_leftover_clis() -> int:
    """Coding agent CLIs still running below this process or the turn host."""
    import psutil

    from dodaios.agent_chat import turn_host_client
    from dodaios.agent_chat.service import _is_agent_cli

    roots = [os.getpid()]
    host_pid, _ = turn_host_client.live_processes()
    if host_pid:
        roots.append(host_pid)
    found: dict[int, psutil.Process] = {}
    for pid in roots:
        try:
            descendants = psutil.Process(pid).children(recursive=True)
        except psutil.Error:
            continue
        for proc in descendants:
            try:
                if _is_agent_cli(proc.cmdline()):
                    found[proc.pid] = proc
            except psutil.Error:
                continue
    targets: dict[int, psutil.Process] = dict(found)
    for proc in found.values():
        try:
            for child in proc.children(recursive=True):
                targets.setdefault(child.pid, child)
        except psutil.Error:
            continue
    for proc in targets.values():
        try:
            proc.terminate()
        except psutil.Error:
            continue
    _, alive = psutil.wait_procs(list(targets.values()), timeout=GRACE_S)
    for proc in alive:
        try:
            proc.kill()
        except psutil.Error:
            continue
    return len(found)


async def kill_all(module: ModuleType, app_state: Any) -> dict[str, Any]:
    """Run every step; a failing step is logged and reported, the next ones still run."""
    steps = (
        ("chat_turns", lambda: _cancel_chat_turns(app_state)),
        ("missions", lambda: _cancel_missions(module, app_state)),
        ("ide_workspaces", _stop_ide_runtime),
        ("hosted_clis", _kill_hosted_turns),
        ("leftover_clis", lambda: asyncio.to_thread(_kill_leftover_clis)),
    )
    counts: dict[str, int] = {}
    errors: dict[str, str] = {}
    for name, step in steps:
        try:
            counts[name] = int(await step())
        except Exception as exc:  # noqa: BLE001 - one step must not stop the others
            log.exception("kael kill-all: step %s failed", name)
            errors[name] = f"{type(exc).__name__}: {exc}"
    log.warning("kael kill-all: %s, errors %s", counts, errors or "none")
    return {"ok": not errors, "counts": counts, "errors": errors}


def add_kill_route(module: ModuleType) -> None:
    """Patch for ``dodaios.ui.web.missions_routes``: runs before the app includes its router."""

    async def kill_all_sessions(request: Request) -> dict[str, Any]:
        """End every LLM session Dodaios started: chat turns, missions, IDE panes, hosted CLIs."""
        return await kill_all(module, request.app.state)

    module.router.add_api_route(
        ROUTE,
        kill_all_sessions,
        methods=["POST"],
        openapi_extra={"x-jarvis-dangerous": True},
    )
