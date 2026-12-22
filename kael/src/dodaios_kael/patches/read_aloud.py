"""``/ws/kael/read-aloud``: GPT-Live reads one reply aloud on the device that asks.

Added to the router of the browser's voice call, with the same check of the
caller. The browser opens the socket, sends the text and its WebRTC offer, and
gets the voice as binary frames (24 kHz mono PCM16); closing the socket stops
the reading and hangs up. Nothing is written into a chat and no microphone is
involved. The reading itself: ``dodaios_kael/reader``.

Browser -> server: ``{"type": "read", "text", "offer_sdp"}``, then ``{"type": "connected"}``.
Server -> browser: ``{"type": "answer", "sdp"}``, PCM frames, then ``{"type": "done"}``
or ``{"type": "error", "reason"}`` (a key of ``kael.reader.error`` in the locales).
"""

from __future__ import annotations

import asyncio
import json
import logging
from types import ModuleType
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect

log = logging.getLogger("dodaios_kael")

ROUTE = "/ws/kael/read-aloud"
MAX_TEXT = 200_000
SEND_TIMEOUT_S = 10.0

#: Classified failure of the subscription adapter -> what the button says.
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


def add_route(module: ModuleType) -> None:
    async def read_aloud(ws: WebSocket) -> None:
        await ws.accept()
        if not module._browser_voice_authorized(ws):
            await ws.close(code=4401, reason="unauthorized")
            return
        try:
            async with asyncio.timeout(20):
                order = json.loads(await ws.receive_text())
            text, offer = str(order["text"]).strip(), str(order["offer_sdp"])
        except (WebSocketDisconnect, RuntimeError, TimeoutError):
            # The page left before asking for anything: nothing to answer.
            return
        except (KeyError, TypeError, ValueError):
            await ws.close(code=1008, reason="invalid request")
            return
        if not text or len(text) > MAX_TEXT:
            await ws.close(code=1008, reason="invalid text")
            return

        state = ws.app.state
        config: Any = getattr(state, "config", None) or getattr(state, "cfg", None)
        if config is None:
            config = await asyncio.to_thread(module.cfg_mod.load_config)

        async def send_json(message: dict[str, str]) -> None:
            await asyncio.wait_for(ws.send_json(message), timeout=SEND_TIMEOUT_S)

        async def send_audio(pcm: bytes) -> None:
            await asyncio.wait_for(ws.send_bytes(pcm), timeout=SEND_TIMEOUT_S)

        async def answer(sdp: str) -> None:
            await send_json({"type": "answer", "sdp": sdp})

        connected = asyncio.Event()

        async def listen() -> None:
            """Until the browser closes the socket: that is how a reading is stopped."""
            while True:
                message = await ws.receive()
                if message.get("type") == "websocket.disconnect":
                    return
                if '"connected"' in (message.get("text") or ""):
                    connected.set()

        from dodaios_kael.reader.voice import read

        reading = asyncio.create_task(
            read(config, text, offer, answer=answer, connected=connected, send=send_audio),
            name="kael-reading",
        )
        listener = asyncio.create_task(listen(), name="kael-reading-socket")
        try:
            await asyncio.wait({reading, listener}, return_when=asyncio.FIRST_COMPLETED)
            if not reading.done():
                return
            error = reading.exception()
            if error is not None:
                reason = reason_of(error)
                # The class only: these errors are classified, their text stays out of the log.
                log.warning("kael reader: reading failed: %s (%s)", reason, type(error).__name__)
            if not listener.done():
                await send_json({"type": "done"} if error is None else {"type": "error", "reason": reason})
                await ws.close()
        except (WebSocketDisconnect, RuntimeError, TimeoutError):
            log.debug("kael reader: the page left before the end", exc_info=True)
        finally:
            for task in (reading, listener):
                task.cancel()
            await asyncio.gather(reading, listener, return_exceptions=True)

    module.router.add_api_websocket_route(ROUTE, read_aloud)
