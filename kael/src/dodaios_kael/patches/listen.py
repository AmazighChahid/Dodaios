"""``/ws/kael/listen``: what the person says into the voice cards, as text.

The microphone's sound goes from the browser to GPT-Live over WebRTC; only the
transcript comes back here. Nothing is written into a chat. The listening
itself: ``dodaios_kael/ear``; the socket: ``voice_socket``.

Browser -> server: ``{"type": "listen", "offer_sdp"}``, then ``{"type": "connected"}``.
Server -> browser: ``{"type": "answer", "sdp"}``, ``{"type": "ready"}``, then
``{"type": "heard", "turn", "text", "final"}`` as often as a stretch of speech grows,
or ``{"type": "error", "reason"}`` (a key of ``kael.cards.mic_error`` in the locales).
"""

from __future__ import annotations

from types import ModuleType
from typing import Any

from fastapi import WebSocket

from dodaios_kael.patches.voice_socket import VoiceSocket, serve

ROUTE = "/ws/kael/listen"


async def _listen(order: dict[str, Any], config: Any, socket: VoiceSocket) -> None:
    from dodaios_kael.ear.listen import listen

    async def ready() -> None:
        await socket.send_json({"type": "ready"})

    async def heard(turn: str, text: str, final: bool) -> None:
        await socket.send_json({"type": "heard", "turn": turn, "text": text, "final": final})

    await listen(
        config,
        order["offer_sdp"],
        answer=socket.answer,
        connected=socket.connected,
        ready=ready,
        heard=heard,
    )


def add_route(module: ModuleType) -> None:
    async def listen_route(ws: WebSocket) -> None:
        await serve(module, ws, "ear", lambda _order: True, _listen)

    module.router.add_api_websocket_route(ROUTE, listen_route)
