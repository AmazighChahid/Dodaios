"""``POST /api/missions/kael/client-report``: what a device's page actually measured.

The page sends one small JSON note per load (screen and window sizes, the build it runs,
the size of a navigation button) and the route appends it to
``<data dir>/kael/client-reports.jsonl``, so a layout that looks different on a phone than
in a desktop browser can be read from the file instead of asked from the person. Local
file only; behind the app's own authentication like every route of the router.
"""

from __future__ import annotations

import json
import time
from types import ModuleType
from typing import Any

from fastapi import Request

from dodaios_kael.paths import kael_file

ROUTE = "/kael/client-report"
MAX_BODY_BYTES = 4096
#: The file is cut back to its newest half when it grows past this.
MAX_FILE_BYTES = 256 * 1024


def append_report(note: dict[str, Any]) -> None:
    path = kael_file("client-reports.jsonl")
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as out:
        out.write(json.dumps({"at": time.strftime("%Y-%m-%d %H:%M:%S"), **note}, ensure_ascii=False) + "\n")
    if path.stat().st_size > MAX_FILE_BYTES:
        lines = path.read_text(encoding="utf-8").splitlines()
        path.write_text("\n".join(lines[len(lines) // 2 :]) + "\n", encoding="utf-8")


def add_route(module: ModuleType) -> None:
    async def client_report(request: Request) -> dict[str, bool]:
        body = await request.body()
        if len(body) > MAX_BODY_BYTES:
            return {"ok": False}
        try:
            note = json.loads(body)
        except ValueError:
            return {"ok": False}
        if not isinstance(note, dict):
            return {"ok": False}
        append_report(note)
        return {"ok": True}

    module.router.add_api_route(ROUTE, client_report, methods=["POST"])
