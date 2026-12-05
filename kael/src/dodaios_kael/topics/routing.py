"""Which branch a message the person sent to the main conversation belongs to.

Three answers: an existing topic, a new topic (with a short title), or the main
conversation itself (a question about the state of the topics, a greeting, an
instruction about how to organise them). The main conversation reads every
branch, so "where are we on X" is answered there, without a switch.

The decision is asked of the fast model of the assistant's active brain, in one
short call with no tool. When that call is not possible (no brain, no answer
within :data:`MODEL_TIMEOUT_S`, an answer that is not the expected JSON), a word
match decides: shared words with a topic's title and messages, status phrases
for the main conversation, a new topic otherwise. Either way the label on the
message lets the person correct it.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import unicodedata
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Final

log = logging.getLogger("dodaios_kael")

MAIN: Final[str] = "main"
NEW: Final[str] = "new"
#: How long the model may take before the word match decides.
MODEL_TIMEOUT_S: Final[float] = 8.0
_TITLE_WORDS: Final[int] = 6
_TITLE_CHARS: Final[int] = 48


@dataclass(slots=True)
class TopicView:
    """What the router knows of one branch."""

    topic_id: str
    title: str
    #: Recent words of the branch: the person's messages and the last answer.
    recent: list[str] = field(default_factory=list)
    #: When the branch was last active (ms).
    updated_ms: int = 0


@dataclass(slots=True)
class Decision:
    #: A topic id, :data:`NEW` or :data:`MAIN`.
    target: str
    #: The new topic's title (only for :data:`NEW`).
    title: str = ""
    #: ``model`` or ``words``: what decided.
    via: str = "words"


Classifier = Callable[[str, list[TopicView]], Awaitable[Decision | None]]

# --------------------------------------------------------------- word match

_STOP: Final[frozenset[str]] = frozenset(
    """
    les des une est que qui pour pas sur dans avec mais par plus tout tous toute comme
    cette ces son ses leur leurs nous vous ils elles elle lui moi toi mon mes ton tes
    aux du au ce cet ca cela ceci quoi dont ou donc car alors aussi encore deja tres
    bien faire fais fait peux peut veux veut dois doit faut avoir etre suis sont ont
    aller vais va vas on en le la un et a de je tu il y ne se si
    est-ce quand comment pourquoi quel quelle quels quelles oui non merci stp svp
    the and for that this with from have has had are was were will would can could
    should what when where which who why how you your yours our ours their there
    then than them they but not all any some just about into also please thanks
    """.split()
)

_MAIN_PHRASES: Final[tuple[str, ...]] = (
    "ou en est",
    "ou on en est",
    "ou en sommes",
    "ou ca en est",
    "le point sur",
    "fais le point",
    "fait le point",
    "faire le point",
    "point d'etape",
    "recap",
    "resume des",
    "resume de",
    "ou en sont",
    "quels sujets",
    "tous les sujets",
    "chaque sujet",
    "where are we",
    "what's the status",
    "whats the status",
    "status of",
    "status on",
    "update on",
    "sum up",
    "summary of",
    "all topics",
    "every topic",
)


def _plain(text: str) -> str:
    folded = unicodedata.normalize("NFKD", text.casefold())
    return "".join(ch for ch in folded if not unicodedata.combining(ch))


def words(text: str) -> set[str]:
    """Content words of ``text``: folded, no accents, no stop words, crude plural cut."""
    out: set[str] = set()
    for token in re.findall(r"[a-z0-9]+", _plain(text)):
        if len(token) < 3 or token in _STOP or token.isdigit():
            continue
        if len(token) > 4 and token[-1] in "sx":
            token = token[:-1]
        out.add(token)
    return out


def asks_about_topics(text: str) -> bool:
    plain = " ".join(re.findall(r"[a-z0-9']+", _plain(text)))
    return any(phrase in plain for phrase in _MAIN_PHRASES)


#: Request verbs and fillers a title leaves out ("Trouve-moi trois idées..." -> "Idées...").
_NOT_TITLE: Final[frozenset[str]] = frozenset(
    """
    trouve trouver cherche chercher donne donner dis dire aide aider reserve reserver
    prepare preparer ecris ecrire redige rediger envoie envoyer regarde regarder verifie
    verifier organise organiser rappelle rappeler planifie planifier calcule calculer
    propose proposer fais faire peux pourrais voudrais veux voudrai pourrai lance lancer
    explique expliquer montre montrer liste lister ajoute ajouter mets mettre reponds
    repondre deux trois quatre cinq dix quelque quelques
    pose poser seul seule avant apres commencer jour journee detaille detaillee complet complete
    find get give tell help book write send check make need want please show list
    add explain look search answer two three four five few
    """.split()
)
_TITLE_WORDS_KEPT: Final[int] = 4
#: A short message with no topic of its own continues the latest topic when that
#: topic was active this recently (seconds).
FOLLOW_UP_S: Final[float] = 20 * 60.0
_FOLLOW_UP_WORDS: Final[int] = 2


def title_from(text: str) -> str:
    """A title out of the message's content words, when no model named one."""
    kept: list[str] = []
    for token in re.findall(r"[^\W_]+", text):
        plain = _plain(token)
        stem = plain[:-1] if len(plain) > 4 and plain[-1] in "sx" else plain
        if len(plain) < 3 or plain.isdigit() or {plain, stem} & (_STOP | _NOT_TITLE):
            continue
        if any(_plain(seen) == plain for seen in kept):
            continue
        kept.append(token)
        if len(kept) >= _TITLE_WORDS_KEPT:
            break
    title = " ".join(kept) or " ".join(text.split()[:_TITLE_WORDS]) or "Sujet"
    title = title[:_TITLE_CHARS].rstrip(" ,.;:!?")
    return title[:1].upper() + title[1:]


def word_match(text: str, topics: list[TopicView], now_ms: int | None = None) -> Decision:
    """The decision without a model.

    The topic sharing the most words (its title counts double) when it shares
    enough; else a short follow-up ("et le budget ?") continues the topic that
    was active last, if that was within :data:`FOLLOW_UP_S`; else a new topic.
    """
    if topics and asks_about_topics(text):
        return Decision(MAIN)
    mine = words(text)
    best, best_score = None, 0.0
    for topic in topics:
        title_words = words(topic.title)
        recent_words: set[str] = set()
        for line in topic.recent:
            recent_words |= words(line)
        score = 2.0 * len(mine & title_words) + len(mine & (recent_words - title_words))
        if score > best_score:
            best, best_score = topic, score
    if best is not None and best_score >= 2.0:
        return Decision(best.topic_id)
    if topics and len(mine) <= _FOLLOW_UP_WORDS:
        latest = max(topics, key=lambda topic: topic.updated_ms)
        clock = time.time() * 1000 if now_ms is None else now_ms
        if latest.updated_ms and clock - latest.updated_ms <= FOLLOW_UP_S * 1000:
            return Decision(latest.topic_id)
    return Decision(NEW, title_from(text))


# ---------------------------------------------------------------- the model

_SYSTEM = (
    "You sort the messages a person sends to their assistant into topics. The "
    "conversation has one branch per topic; you pick where the new message goes. "
    'Answer with JSON only: {"target": "<topic id>"} for an existing topic, '
    '{"target": "new", "title": "<2 to 5 words, in the language of the message>"} '
    'for a subject none of the topics covers, or {"target": "main"} when the '
    "message asks where one or several topics stand, asks for a summary of them, "
    "is a greeting or thanks with no subject, or is about organising the topics "
    'themselves. A follow-up ("and the price?", "ok go ahead") belongs to the '
    "topic it continues: the most recently active one that fits."
)


def _prompt(text: str, topics: list[TopicView]) -> str:
    lines = ["Topics (most recently active first):"]
    for topic in topics:
        recent = " | ".join(" ".join(line.split())[:160] for line in topic.recent[-4:])
        lines.append(f'- id={topic.topic_id} title="{topic.title}" recent: {recent}')
    if not topics:
        lines.append("(none yet)")
    lines.append("")
    lines.append(f"New message: {text.strip()[:1500]}")
    return "\n".join(lines)


def _parse(raw: str, topics: list[TopicView]) -> Decision | None:
    match = re.search(r"\{.*\}", raw or "", re.DOTALL)
    if not match:
        return None
    try:
        data = json.loads(match.group(0))
    except ValueError:
        return None
    target = str(data.get("target") or "").strip()
    if target == MAIN:
        return Decision(MAIN, via="model")
    if target == NEW:
        title = " ".join(str(data.get("title") or "").split())[:_TITLE_CHARS]
        return Decision(NEW, title, via="model") if title else None
    if any(topic.topic_id == target for topic in topics):
        return Decision(target, via="model")
    return None


async def brain_classify(text: str, topics: list[TopicView]) -> Decision | None:
    """Ask the fast model of the active brain; ``None`` when it cannot answer."""
    from dodaios.brain.streaming import aggregate
    from dodaios.core import runtime_refs
    from dodaios.core.protocols import BrainMessage, BrainRequest

    manager = runtime_refs.get_brain_manager()
    if manager is None:
        return None
    name = str(getattr(manager, "_active_name", "") or "")
    if not name:
        return None
    brain = manager._get_brain(name, manager._fast_model(name))
    request = BrainRequest(
        messages=(BrainMessage(role="user", content=_prompt(text, topics)),),
        system=_SYSTEM,
        temperature=0.0,
        max_tokens=80,
        stream=True,
        reasoning_effort="none",
    )
    answer = await aggregate(brain.complete(request))
    return _parse(getattr(answer, "text", "") or "", topics)


#: The model step; tests replace it, ``None`` keeps only the word match.
classifier: Classifier | None = brain_classify


async def decide(text: str, topics: list[TopicView]) -> Decision:
    """Where ``text`` goes: the model when it answers in time, else the word match."""
    model = classifier
    if model is not None:
        try:
            decision = await asyncio.wait_for(model(text, topics), MODEL_TIMEOUT_S)
        except Exception:  # noqa: BLE001 - the word match below still routes the message
            log.info("kael topics: model routing unavailable, matching words", exc_info=True)
            decision = None
        if decision is not None:
            return decision
    return word_match(text, topics)
