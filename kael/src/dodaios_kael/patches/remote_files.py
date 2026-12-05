"""Open files from a chat on a remote device (Tailscale, the phone), not only on the Mac itself.

Upstream's ``POST /workspaces/{id}/outside-files`` answers 403 to any request
that is not loopback-to-loopback, and the chat's side panel calls it for every
file the answer names, so from another device each click ends in "<file> is not
in <folder> ... or in your home folder" although the file is there. The route
stays authenticated (the app's own gate sits in front of it): only the loopback
test is dropped, and a remote request is refused for paths that hold secrets
(keys, ``.env`` files, credential folders). The handler is swapped in the
registered route, so no upstream file changes. ``KAEL_REMOTE_FILES=0`` keeps the
shipped behaviour.
"""

from __future__ import annotations

import asyncio
import logging
import os
from pathlib import Path
from types import ModuleType

from fastapi import HTTPException, Request

log = logging.getLogger("dodaios_kael")

ROUTE_SUFFIX = "/outside-files"

#: A path with one of these folders in it is never opened from a remote device.
SECRET_FOLDERS = frozenset({".ssh", ".gnupg", ".aws", ".kube", ".docker", ".azure", ".config/gcloud"})
SECRET_NAMES = frozenset({".netrc", ".npmrc", ".pypirc", ".control_api_key", "credentials", "credentials.json"})
SECRET_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".kdbx", ".keychain", ".keychain-db")
SECRET_PREFIXES = (".env", "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa")


def is_secret_path(path: Path) -> bool:
    """Whether the path looks like a key, a credential file or a secrets folder."""
    posix = path.as_posix().lower()
    name = path.name.lower()
    if any(f"/{folder}/" in f"{posix}/" or posix.endswith(f"/{folder}") for folder in SECRET_FOLDERS):
        return True
    return name in SECRET_NAMES or name.endswith(SECRET_SUFFIXES) or name.startswith(SECRET_PREFIXES)


def _candidates(folder: str, printed: Path) -> list[Path]:
    """Every file a printed path may end up naming (workspace-relative or home-relative)."""
    printed = Path(os.path.expanduser(str(printed)))
    roots = [Path(folder).expanduser(), Path.home()] if not printed.is_absolute() else [Path("/")]
    found = []
    for root in roots:
        try:
            found.append((root / printed).resolve())
        except OSError:
            continue
    return found


def apply(module: ModuleType) -> None:
    if os.environ.get("KAEL_REMOTE_FILES") == "0":
        return

    async def grant_outside_file(request, workspace_id, req):  # type: ignore[no-untyped-def]
        local = module.is_loopback_request(request.scope)
        folder = await module._workspace_folder(workspace_id)
        printed = module._printed_path(req.path)
        if not local and any(is_secret_path(path) for path in _candidates(folder, printed)):
            raise HTTPException(status_code=403, detail="That file is not opened from a remote device.")
        try:
            opened = await asyncio.to_thread(
                module.outside_files.open_clicked_path,
                folder,
                printed,
                browse_directory=req.browse_directory,
            )
        except (OSError, RuntimeError, ValueError) as exc:
            raise HTTPException(status_code=404, detail="That file is unavailable.") from exc
        log.info("kael remote files: opened path workspace=%s local=%s path=%s", workspace_id, local, opened["path"])
        return {"workspace_id": workspace_id, **opened}

    # Real objects, not the strings of ``from __future__ import annotations``: when the app
    # includes the router, FastAPI reads this signature again to tell the body from the query.
    grant_outside_file.__annotations__ = {
        "request": Request,
        "workspace_id": str,
        "req": module.GrantOutsideFileRequest,
        "return": dict,
    }

    for route in module.router.routes:
        if getattr(route, "path", "").endswith(ROUTE_SUFFIX) and "POST" in getattr(route, "methods", ()):
            route.endpoint = grant_outside_file
            route.dependant.call = grant_outside_file
            return
    raise RuntimeError("outside-files route not found: upstream moved it")
