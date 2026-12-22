"""One GPT-Live call on the ChatGPT subscription, opened for a single job and hung up after it.

Used by the reading voice (``reader/voice.py``) and by the microphone of the
voice cards (``ear/listen.py``). The call goes through the shipped adapter, so
it has the account, the voice setting and the classified errors of a live call,
and never an API key. ``brief`` is what the model is told to be.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any


@asynccontextmanager
async def subscription_call(
    config: Any, brief: str, offer_sdp: str, answer: Callable[[str], Awaitable[None]]
) -> AsyncIterator[Any]:
    """The open connection; ``answer`` hands the browser the SDP answer. Leaving hangs up."""
    from dodaios.core.protocols import ContinuousVoiceStart
    from dodaios.live.recovery import connection_permit
    from dodaios.live.subscription_auth import SubscriptionAuth
    from dodaios.plugins.realtime import openai_subscription_live as live

    auth = SubscriptionAuth.from_runtime_config(config)
    try:
        provider = live.OpenAISubscriptionLiveProvider(
            credentials=auth.credentials, connection_permit=connection_permit
        )
        connection = await provider.open_session(
            ContinuousVoiceStart(
                session={
                    "model": live.SUBSCRIPTION_MODEL,
                    "instructions": brief,
                    "audio": {"output": {"voice": config.live.subscription_voice}},
                },
                offer_sdp=offer_sdp,
                on_transport_ready=answer,
            )
        )
        try:
            yield connection
        finally:
            await connection.close()
    finally:
        await auth.aclose()


def error_code(event: dict[str, Any]) -> str:
    """The classified code of an ``error`` or ``session.closed`` event."""
    error = event.get("error")
    return str(error.get("code") or "provider_error") if isinstance(error, dict) else "connection_lost"
