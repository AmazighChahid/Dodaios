"""What the voice model is told about the chat, and how its delegations are read."""

from __future__ import annotations

import re
import unicodedata
from typing import Final

#: Appended to the voice model's instructions (their end survives the size limit).
RELAY_RULE: Final[str] = (
    "\n\nTHE BACKEND IS THE USER'S CHAT. This overrides every rule above about the backend, its "
    "tools and confirmations. A delegation is posted as the user's own message in their Dodaios "
    "chat and runs there with the chat's model, tools, files, memory and permissions. "
    "Delegate at once whatever needs work or facts you do not have: files, apps, web, memory, "
    "agents, settings, the state of work nobody told you about. Never ask for permission or "
    "confirmation first, and never say you lack access: the chat decides. "
    "Write the prompt as the message itself: the user's own words, in their language, complete, "
    "with every name and detail. No summary, translation or 'the user wants'. Only when the "
    "words cannot be understood without something said earlier in this call, add that in "
    "brackets after them. One delegation per request; never delegate the same request again. "
    "A follow-up or correction is delegated the same way, also while work is running. "
    "Then say in a few words that it is under way and stay available: results take seconds or "
    "many minutes and reach you as updates. Never announce a result before its update. "
    "When an update says the chat asked something, put the question to the user and delegate "
    "'Answer: ' followed by their words. Permission cards are answered on the card in the chat, "
    "not by voice. Small talk and anything about this call itself you answer yourself. "
    "Your conversation with this user goes on from one call to the next: do not start over, "
    "introduce yourself or ask what it was about. The earlier conversation closes with a record "
    "of the work in the chat. Asked where things stand ('so?', 'alors ?', 'et du coup ?'), "
    "answer from it and from the updates since, at once and without delegating: first what "
    "finished, in a sentence each, then what is still under way. Do not recite it unasked. "
    "A request to hang up is delegated in the user's words, and so is the yes that confirms it."
)

_ANSWER: Final[re.Pattern[str]] = re.compile(
    r"\A\s*(?:answer|r[ée]ponse|antwort|respuesta|resposta)\s*:\s*", re.IGNORECASE
)

_YES_NO: Final[frozenset[str]] = frozenset(
    "oui ouais ok okay accord d vas y confirme autorise accepte non refuse yes yeah no allow deny "
    "ja nein si sim nao je bien sur absolument alors merci stp please go ahead".split()
)
_DECIDES: Final[frozenset[str]] = frozenset(
    "oui ouais ok okay accord vas confirme autorise accepte non refuse yes yeah no allow deny "
    "ja nein si sim nao go".split()
)

#: Words that change nothing about what is asked ("analyse ce / le document").
_FILLERS: Final[frozenset[str]] = frozenset(
    "le la les l un une des du de ce cet cette ces mon ma mes moi me m te t tu toi peux pourrais "
    "s il plait stp merci alors donc bon ok the an this that these my me you can could please "
    "der die das den dem ein eine bitte mir el los las una por favor o os um uma".split()
)

_NEW: Final[frozenset[str]] = frozenset("new nouveau nouvelle neu neues nuevo nueva novo".split())
_SAME: Final[frozenset[str]] = frozenset(
    "same meme continue continues continuer suite existing existant oui yes ja si sim "
    "gleiche mismo mesmo".split()
)


def answer_of(prompt: str) -> tuple[bool, str]:
    """``(is an answer, the words)`` of a delegation: "Answer: the first one" -> its words."""
    match = _ANSWER.match(prompt)
    return (True, prompt[match.end() :].strip()) if match else (False, prompt.strip())


def plain(text: str) -> str:
    """``text`` without case, accents and punctuation, to compare two wordings."""
    flat = unicodedata.normalize("NFKD", str(text or "").casefold())
    kept = "".join(c for c in flat if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^\w]+", " ", kept).split())


def alike(first: str, second: str) -> bool:
    """Two wordings of one request: the same words that carry meaning, or nearly all of them.

    One word that only each of them has ("May" and "June") makes two requests.
    """
    one, two = (set(plain(text).split()) - _FILLERS for text in (first, second))
    small, large = sorted((one, two), key=len)
    return bool(small) and small <= large and len(small) >= 0.75 * len(large)


def bare_decision(text: str) -> bool:
    """Only a yes or a no ("oui, vas-y"): what a permission card asks for."""
    said = plain(text).split()
    return bool(said) and set(said) <= _YES_NO and bool(_DECIDES.intersection(said))


def topic_choice(text: str, title: str, new_title: str) -> str:
    """The answer to "topic X or a new subject?": ``same``, ``new`` or ``""`` when unclear."""
    said = plain(text)
    tokens = set(said.split())
    new, same = bool(tokens & _NEW), bool(tokens & _SAME)
    if new != same:
        return "new" if new else "same"
    in_new = bool(plain(new_title)) and plain(new_title) in said
    in_same = bool(plain(title)) and plain(title) in said
    if in_new != in_same:
        return "new" if in_new else "same"
    return ""


def picked_option(text: str, options: list[str]) -> str:
    """The one option whose label the words name; ``""`` when none or several do."""
    said = f" {plain(text)} "
    named = [label for label in options if plain(label) and f" {plain(label)} " in said]
    return named[0] if len(named) == 1 else ""
