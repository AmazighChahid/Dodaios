"""Registry of Kael patches: upstream module name -> function called once it is loaded."""

from __future__ import annotations

from collections.abc import Callable
from types import ModuleType

from dodaios_kael.patches import (
    agent_map,
    client_report,
    french_approval,
    kill_all,
    listen,
    ntfy,
    persistent_sessions,
    read_aloud,
    remote_files,
    subscription_voices,
    topics,
)


def _voice_routes(module: ModuleType) -> None:
    read_aloud.add_route(module)
    listen.add_route(module)


def _missions_routes(module: ModuleType) -> None:
    agent_map.add_chat_route(module)
    kill_all.add_kill_route(module)
    client_report.add_route(module)


PATCHES: dict[str, Callable[[ModuleType], None]] = {
    "dodaios.plugins.realtime.openai_subscription_live": subscription_voices.apply,
    "dodaios.browser_voice.route": _voice_routes,
    "dodaios.live.tools": french_approval.apply,
    "dodaios.agent_chat.attention": ntfy.apply,
    "dodaios.ui.web.surface_security": persistent_sessions.apply,
    "dodaios.ui.web.missions_routes": _missions_routes,
    "dodaios.ui.web.agentic_ide_routes": remote_files.apply,
    "dodaios.agent_chat.side_threads": topics.apply_notes,
    "dodaios.agent_chat.service_parts.send": topics.apply_model_selection,
    "dodaios.ui.web.agent_chat_routes.threads": topics.apply_routes,
}
