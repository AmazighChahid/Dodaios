"""One dictation: a GPT-Live call that only listens, and hands back what it hears as text.

GPT-Live transcribes the person's side of every call; here that transcript is
the whole point and the model's own side is dropped: its voice is not sent on,
a delegation it asks for is not answered, and its brief tells it to stay
silent. Nothing is written into a chat: the text goes to the card, and the
person's button sends it. A pause ends nothing, only the browser does.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Any

from dodaios_kael.ear.names import NAMES, with_names
from dodaios_kael.reader.call import error_code, subscription_call

log = logging.getLogger("dodaios_kael")

BRIEF = (
    "You are the microphone of a chat application, not a participant in a conversation. The person "
    "is dictating a written message meant for somebody else, in their own language. You only "
    "listen: never speak, never answer, never greet, never acknowledge, never ask a question, not "
    "even when the person asks something, pauses for a long time or seems to talk to you. Never "
    "use a tool and never delegate. Stay silent until the call ends. Names the person often says: "
    + ", ".join(NAMES)
    + "."
)

#: ``heard(turn, text, final)``: the whole text of one stretch of speech so far.
Heard = Callable[[str, str, bool], Awaitable[None]]


async def listen(
    config: Any,
    offer_sdp: str,
    *,
    answer: Callable[[str], Awaitable[None]],
    connected: asyncio.Event,
    ready: Callable[[], Awaitable[None]],
    heard: Heard,
) -> None:
    """Listen until cancelled; ``ready`` is called once what is said is being heard."""
    from dodaios.plugins.realtime.openai_subscription_live import SubscriptionLiveError

    async with subscription_call(config, BRIEF, offer_sdp, answer) as connection:
        async with asyncio.timeout(30):
            await connected.wait()
        await ready()
        while True:
            event = await connection.receive()
            kind = event.get("type")
            if kind in {"session.input_transcript.delta", "session.input_transcript.done"}:
                text = with_names(str(event.get("transcript") or "").strip())
                await heard(str(event["turn_id"]), text, kind.endswith("done"))
            elif kind == "session.delegation.created":
                log.info("kael ear: the voice asked for a delegation; ignored")
            elif kind in {"error", "session.closed"}:
                raise SubscriptionLiveError(error_code(event))
