"""``/ws/kael/read-aloud``: GPT-Live reads one reply aloud on the device that asks.

The browser sends the text and gets the voice as binary frames (24 kHz mono
PCM16). Nothing is written into a chat and no microphone is involved. The
reading itself: ``dodaios_kael/reader``; the socket: ``voice_socket``.

Browser -> server: ``{"type": "read", "text", "offer_sdp"}``, then ``{"type": "connected"}``.
Server -> browser: ``{"type": "answer", "sdp"}``, PCM frames, then ``{"type": "done"}``
or ``{"type": "error", "reason"}`` (a key of ``kael.reader.error`` in the locales).
"""

from __future__ import annotations

from types import ModuleType
from typing import Any

from fastapi import WebSocket

from dodaios_kael.patches.voice_socket import VoiceSocket, serve

ROUTE = "/ws/kael/read-aloud"
MAX_TEXT = 200_000


def _valid(order: dict[str, Any]) -> bool:
    text = order.get("text")
    return isinstance(text, str) and 0 < len(text.strip()) <= MAX_TEXT


async def _read(order: dict[str, Any], config: Any, socket: VoiceSocket) -> None:
    from dodaios_kael.reader.voice import read

    await read(
        config,
        order["text"].strip(),
        order["offer_sdp"],
        answer=socket.answer,
        connected=socket.connected,
        send=socket.send_audio,
    )


def add_route(module: ModuleType) -> None:
    async def read_aloud(ws: WebSocket) -> None:
        await serve(module, ws, "reader", _valid, _read)

    module.router.add_api_websocket_route(ROUTE, read_aloud)
