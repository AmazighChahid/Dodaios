"""The names a dictation garbles, put back as they are written.

A recogniser writes a name it does not know as the nearest words ("j'ai pété
live" for GPT Live, "KL" for Kael), and the assistant then acts on the wrong
word. Only spellings that mean nothing else in a sentence are listed: the
person can still correct the transcript on the card before sending it.
"""

from __future__ import annotations

import re

#: The names said often: told to the listening model, and restored below.
NAMES = ("Kael", "Dodaios", "GPT Live", "Jaïa", "Krisspy")

_APOSTROPHE = "['\u2019]"
_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(
            rf"\b(?:j{_APOSTROPHE}ai\s+p[ée]t[ée]r?|g[ée]?\s?p[ée]?\s?t[ée]?|gpt|chat\s?gpt)"
            r"[\s-]*(?:live|laïve|laive|lives)\b",
            re.IGNORECASE,
        ),
        "GPT Live",
    ),
    (re.compile(r"\bK\.?\s?L\b\.?(?=\s|[,;:!?]|$)"), "Kael"),
    (re.compile(r"\b(?:ka[ëe]l+e?|cahel|kahel|ka-el|caël)\b", re.IGNORECASE), "Kael"),
    (re.compile(r"\bdod[ao]\s?[iïy]+\s?[oa]s+e?\b", re.IGNORECASE), "Dodaios"),
    (re.compile(r"\b(?:jaya|ja[iï]a|djaïa|djaya)\b", re.IGNORECASE), "Jaïa"),
    # "crispy" in small letters is a word of its own.
    (re.compile(r"\b(?:[Kk]risp[iy]|[Kk]rissp[iy]|[Kk]rissy|[Cc]hrispy|Crispy)\b"), "Krisspy"),
)


def with_names(text: str) -> str:
    """``text`` with the known names written the right way."""
    for pattern, name in _RULES:
        text = pattern.sub(name, text)
    return text
