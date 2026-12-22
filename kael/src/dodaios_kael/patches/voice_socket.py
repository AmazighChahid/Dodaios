"""What the two voice sockets of the Kael layer share (``read_aloud``, ``listen``).

Both are added to the router of the browser's voice call, with the same check
of the caller. The browser opens the socket, sends one order with its WebRTC
offer, gets the SDP answer, says when its peer is up, and closes the socket to
stop: closing is what hangs the call up.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from types import ModuleType
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect

log = logging.getLogger("dodaios_kael")

SEND_TIMEOUT_S = 10.0

#: Classified failure of the subscription adapter -> what the page says about it.
REASONS = {
    "authentication_required": "sign_in",
    "access_denied": "not_offered",
    "voice_not_offered": "not_offered",
    "quota_exhausted": "limit",
    "rate_limited": "limit",
    "network_unreachable": "network",
    "connection_lost": "network",
    "control_unavailable": "network",
}


def reason_of(error: BaseException) -> str:
    from dodaios.live.subscription_auth import SubscriptionAuthError
    from dodaios.plugins.realtime.openai_subscription_live import SubscriptionLiveError

    if isinstance(error, SubscriptionLiveError):
        return REASONS.get(error.code, "unavailable")
    if isinstance(error, SubscriptionAuthError):
        return "sign_in"
    return "network" if isinstance(error, TimeoutError) else "unavailable"


class VoiceSocket:
    """The browser's end of one call."""

    def __init__(self, ws: WebSocket) -> None:
        self._ws = ws
        self.connected = asyncio.Event()

    async def send_json(self, message: dict[str, Any]) -> None:
        await asyncio.wait_for(self._ws.send_json(message), timeout=SEND_TIMEOUT_S)

    async def send_audio(self, pcm: bytes) -> None:
        await asyncio.wait_for(self._ws.send_bytes(pcm), timeout=SEND_TIMEOUT_S)

    async def answer(self, sdp: str) -> None:
        await self.send_json({"type": "answer", "sdp": sdp})

    async def until_closed(self) -> None:
        """Until the browser closes the socket: that is how a call is stopped."""
        while True:
            message = await self._ws.receive()
            if message.get("type") == "websocket.disconnect":
                return
            if '"connected"' in (message.get("text") or ""):
                self.connected.set()


#: The job of a socket: its order, the app's config, the browser's end.
Job = Callable[[dict[str, Any], Any, VoiceSocket], Awaitable[None]]


async def serve(
    module: ModuleType,
    ws: WebSocket,
    name: str,
    valid: Callable[[dict[str, Any]], bool],
    job: Job,
) -> None:
    """Check the caller, read the order, run ``job`` until it ends or the page leaves."""
    await ws.accept()
    if not module._browser_voice_authorized(ws):
        await ws.close(code=4401, reason="unauthorized")
        return
    try:
        async with asyncio.timeout(20):
            order = json.loads(await ws.receive_text())
    except (WebSocketDisconnect, RuntimeError, TimeoutError):
        # The page left before asking for anything: nothing to answer.
        return
    except ValueError:
        order = None
    if not isinstance(order, dict) or not isinstance(order.get("offer_sdp"), str) or not valid(order):
        await ws.close(code=1008, reason="invalid request")
        return

    state = ws.app.state
    config: Any = getattr(state, "config", None) or getattr(state, "cfg", None)
    if config is None:
        config = await asyncio.to_thread(module.cfg_mod.load_config)

    socket = VoiceSocket(ws)

    async def run() -> None:
        await job(order, config, socket)

    work = asyncio.create_task(run(), name=f"kael-{name}")
    listener = asyncio.create_task(socket.until_closed(), name=f"kael-{name}-socket")
    try:
        await asyncio.wait({work, listener}, return_when=asyncio.FIRST_COMPLETED)
        if not work.done():
            return
        error = work.exception()
        if error is not None:
            reason = reason_of(error)
            # The class only: these errors are classified, their text stays out of the log.
            log.warning("kael %s: failed: %s (%s)", name, reason, type(error).__name__)
        if not listener.done():
            await socket.send_json(
                {"type": "done"} if error is None else {"type": "error", "reason": reason}
            )
            await ws.close()
    except (WebSocketDisconnect, RuntimeError, TimeoutError):
        log.debug("kael %s: the page left before the end", name, exc_info=True)
    finally:
        for task in (work, listener):
            task.cancel()
        await asyncio.gather(work, listener, return_exceptions=True)
