"""Lets the person end a live call in French.

Upstream reads a request to hang up, and the yes to its question, in de/en/es/pt
only: "raccroche" was refused and the call went on. The French words are turned
into the ones the shipped check knows, for the live calls' tools alone; the
question "do you really want to hang up?" still stands between the two.
"""

from __future__ import annotations

import re
from types import ModuleType
from typing import Any

_POLITE = r"(?:[\s,]+(?:s'il te pla[iî]t|s'il vous pla[iî]t|stp|maintenant|merci|jarvis|kael))*"
_ASKS = re.compile(
    r"\A\s*(?:(?:ok|okay|bon|allez|alors|merci|c'est bon|tu peux|peux-tu|jarvis|kael)[\s,.!]+)*"
    r"(?:raccroche[rz]?(?: le t[ée]l[ée]phone| l'appel)?"
    r"|(?:termine[rz]?|arr[êe]te[rz]?|coupe[rz]?|fini[rs]?|quitte[rz]?) "
    r"(?:l'appel|la conversation|la communication)"
    r"|au revoir|[àa] plus tard|[àa] bient[ôo]t|bonne nuit|salut [àa] plus"
    r"|ce sera tout|c'est tout(?: pour (?:le moment|aujourd'hui))?)"
    + _POLITE + r"[\s.!?]*\Z",
    re.IGNORECASE,
)
_YES = re.compile(
    r"\A\s*(?:oui|ouais|d'accord|vas-y|confirme|je confirme)"
    r"(?:[\s,]+(?:oui|vas-y|raccroche|tu peux raccrocher|c'est bon))*" + _POLITE + r"[\s.!]*\Z",
    re.IGNORECASE,
)
_NO = re.compile(r"\A\s*(?:non|annule|reste|non merci)[\s.!]*\Z", re.IGNORECASE)


def _known(text: str | None) -> str:
    """French words about hanging up in the words upstream reads; other text as it is."""
    said = str(text or "").replace("\u2019", "'")
    if _ASKS.match(said):
        return "hang up"
    if _YES.match(said):
        return "yes"
    if _NO.match(said):
        return "no"
    return str(text or "")


def apply(module: ModuleType) -> None:
    """Patch for ``dodaios.live.tools``."""
    asked, confirms = module.user_asked_to_hang_up, module.confirms_hangup
    question, shipped = module.hangup_confirmation_question, module.HangupConfirmation

    #: The request just observed was French. The tool's own language names a
    #: locale of system phrases, which French does not have.
    french = [False]

    class HangupConfirmation(shipped):  # type: ignore[misc, valid-type]
        def observe(self, text: str, turn: object) -> str:
            known = _known(text)
            french[0] = known != str(text or "")
            return super().observe(known, turn)

    def hangup_confirmation_question(language: str | None) -> str:
        if french[0]:
            return "Tu veux vraiment raccrocher ?"
        return question(language)

    names: dict[str, Any] = {
        "HangupConfirmation": HangupConfirmation,
        "user_asked_to_hang_up": lambda text: asked(_known(text)),
        "confirms_hangup": lambda text: confirms(_known(text)),
        "hangup_confirmation_question": hangup_confirmation_question,
    }
    for name, value in names.items():
        setattr(module, name, value)
