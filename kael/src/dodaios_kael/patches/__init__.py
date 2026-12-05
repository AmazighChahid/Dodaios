"""Registry of Kael patches: upstream module name -> function called once it is loaded."""

from __future__ import annotations

from collections.abc import Callable
from types import ModuleType

from dodaios_kael.patches import agent_map, french_approval, subscription_voices

PATCHES: dict[str, Callable[[ModuleType], None]] = {
    "dodaios.plugins.realtime.openai_subscription_live": subscription_voices.apply,
    "dodaios.live.tools": french_approval.apply,
    "dodaios.missions.manager": agent_map.link_dispatch,
    "dodaios.ui.web.missions_routes": agent_map.add_chat_route,
}
