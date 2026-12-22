"""The text side of a reading: what is handed to the voice, piece by piece, and what is still unsaid."""

from __future__ import annotations

import re
from difflib import SequenceMatcher

#: One piece is one frame on the wire (``_text_chunks`` cuts at 500 bytes), so the
#: service never gets half a sentence.
PIECE_BYTES = 480

_SENTENCE = re.compile(r"(?<=[.!?…:;])\s+|(?<=[。！？；])|\n+")
_WORD = re.compile(r"\w+")


def _size(text: str) -> int:
    return len(text.encode("utf-8"))


def _cut(sentence: str) -> list[str]:
    """A sentence longer than one piece, cut at spaces (or anywhere, when it has none)."""
    out: list[str] = []
    current = ""
    for word in re.findall(r"\S+\s*", sentence):
        if current and _size(current + word) > PIECE_BYTES:
            out.append(current.strip())
            current = ""
        while _size(word) > PIECE_BYTES:
            # At most four bytes a character: this many always fit.
            out.append(word[: PIECE_BYTES // 4])
            word = word[PIECE_BYTES // 4 :]
        current += word
    if current.strip():
        out.append(current.strip())
    return out


def pieces(text: str) -> list[str]:
    """The whole text, in order, cut at sentence ends into pieces of one frame."""
    out: list[str] = []
    current = ""
    for sentence in _SENTENCE.split(text):
        sentence = sentence.strip()
        if not _WORD.search(sentence):
            # An emoji or a lone sign: nothing to say, and nothing would ever come back.
            continue
        for part in _cut(sentence) if _size(sentence) > PIECE_BYTES else [sentence]:
            joined = f"{current} {part}" if current else part
            if current and _size(joined) > PIECE_BYTES:
                out.append(current)
                current = part
            else:
                current = joined
    if current:
        out.append(current)
    return out


def unsaid(piece: str, said: str) -> str:
    """The end of ``piece`` the voice left out, "" when it said it all.

    ``said`` is the service's own transcript of its speech. It writes numbers
    and names its own way, so a small difference is not a missing end; only a
    clearly shorter transcript is.
    """
    if len(said) >= 0.8 * len(piece):
        return ""
    words = list(_WORD.finditer(piece.casefold()))
    heard = _WORD.findall(said.casefold())
    if heard and len(words) <= 3:
        return ""
    blocks = SequenceMatcher(None, [w.group() for w in words], heard, autojunk=False).get_matching_blocks()
    reached = max((block.a + block.size for block in blocks if block.size), default=0)
    if len(words) - reached <= max(2, len(words) // 8):
        return "" if heard else piece
    # casefold can change a string's length (German sharp s): then the whole piece is said again.
    if len(piece.casefold()) != len(piece):
        return piece
    return piece[words[reached].start() :]
