"""Which branch a message the person sent to the main conversation belongs to.

Four answers: an existing topic, a new topic (with a short title), the main
conversation itself (a question about the state of the topics, a greeting, an
instruction about how to organise them), or a question back to the person
(:data:`ASK`): "is this topic X or a new subject?". The main conversation reads
every branch, so "where are we on X" is answered there, without a switch.

By default a message continues the topic of the person's previous message: they
nearly always go on with what they were doing, and say so when they start
something else. A new topic opens when the message says it is a new subject
(:func:`says_new_subject`, checked before anything else) or plainly is about
something else than what the previous topic is about. What a topic is about is
its title and the message that opened it, never its latest exchanges alone: a
side remark in a branch does not change its subject. When it is genuinely
unclear whether the message continues the previous topic or starts a new
subject, the person is asked instead of the router guessing.

The decision is asked of the fast model of the assistant's active brain, in one
short call with no tool. When that call is not possible (no brain, no answer
within :data:`MODEL_TIMEOUT_S`, an answer that is not the expected JSON), a word
match decides (:func:`word_match`). Either way the label on the message lets
the person correct it.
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
#: Ask the person whether the message continues :attr:`Decision.topic_id` or starts a new subject.
ASK: Final[str] = "ask"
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
    #: The branch of the person's previous message: where a message goes by default.
    previous: bool = False
    #: The message that opened the branch: with the title, what the branch is about.
    about: str = ""


@dataclass(slots=True)
class Decision:
    #: A topic id, :data:`NEW`, :data:`MAIN` or :data:`ASK`.
    target: str
    #: The new topic's title (for :data:`NEW`, and the new subject :data:`ASK` offers).
    title: str = ""
    #: ``model``, ``words`` or ``person`` (the message said it was a new subject).
    via: str = "words"
    #: For :data:`ASK`: the topic the message may continue.
    topic_id: str = ""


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


#: A message made only of these words is a greeting or thanks: the main conversation answers it.
_GREETINGS: Final[frozenset[str]] = frozenset(
    """
    bonjour bonsoir salut coucou hello hey hi hola merci thanks thank you beaucoup
    good morning evening afternoon bonne journee soiree nuit ca va how are
    """.split()
)


def is_greeting(text: str) -> bool:
    tokens = re.findall(r"[a-z]+", _plain(text))
    return bool(tokens) and len(tokens) <= 5 and all(token in _GREETINGS for token in tokens)


_NEW_WORD = r"(?:nouveau|nouvelle|autre|new|another|different|separate|other)"
_SUBJECT_WORD = r"(?:sujet|topic|subject|thread|discussion)"
#: The person opening a subject: at the head of the message ("Nouveau sujet : ...",
#: "Ok, autre sujet, ...", "C'est un nouveau topic") or as a heading anywhere
#: ("... new topic: ..."). Talk about topics in the middle of a sentence
#: ("you open new topics too easily") is not one.
_NEW_SUBJECT_HEAD: Final[re.Pattern[str]] = re.compile(
    r"^[\W_]*(?:(?:ok|okay|bon|alors|sinon|bref|donc|et|so|and|now|maintenant)\b[\W_]*)*"
    r"(?:(?:c'est|voici|j'ai|here's|here is|this is|it's)\s+)?(?:un|une|a|an)?\s*"
    + _NEW_WORD
    + r"\s+"
    + _SUBJECT_WORD
    + r"\b|^[\W_]*(?:changement de sujet|changeons de sujet|change of subject|"
    r"changing the subject)\b"
)
_NEW_SUBJECT_HEADING: Final[re.Pattern[str]] = re.compile(
    r"\b" + _NEW_WORD + r"\s+" + _SUBJECT_WORD + r"\s*[:\-\u2013\u2014]"
)
_NOT_NEW: Final[re.Pattern[str]] = re.compile(
    r"\b(?:pas|not|no)\s+(?:un\s+|une\s+|a\s+|an\s+)?" + _NEW_WORD + r"\s+" + _SUBJECT_WORD
)


def says_new_subject(text: str) -> str | None:
    """The rest of the message when it says it starts a new subject; ``None`` otherwise.

    "Nouveau sujet : réserver un resto" -> "réserver un resto" (the title source).
    """
    plain = " ".join(_plain(text).replace("\u2019", "'").split())
    if _NOT_NEW.search(plain):
        return None
    match = _NEW_SUBJECT_HEAD.search(plain) or _NEW_SUBJECT_HEADING.search(plain)
    if match is None:
        return None
    used = len(plain[: match.end()].split())
    rest = " ".join(text.split()[used:])
    return rest.lstrip(" :,.;!?-\u2013\u2014")


_SAME_SUBJECT: Final[re.Pattern[str]] = re.compile(
    r"\b(?:meme|same)\s+" + _SUBJECT_WORD + r"\b|\btoujours sur\b|\bstill on\b"
)


def says_same_subject(text: str) -> bool:
    """The person says the message continues the subject ("pas un nouveau sujet", "même sujet")."""
    plain = " ".join(_plain(text).replace("\u2019", "'").split())
    return bool(_NOT_NEW.search(plain) or _SAME_SUBJECT.search(plain))


def talks_about_topics(text: str) -> bool:
    """The message is about the topics themselves ("you open new topics too easily")."""
    return bool(re.search(r"\btopics?\b", _plain(text)))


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
    lieu toujours autre autres chaque fois tout afin plutot vraiment
    """.split()
)
#: Words too broad to tie a message to a subject ("create an app" fits every app).
_GENERIC: Final[frozenset[str]] = frozenset(
    words(
        " ".join(_NOT_TITLE)
        + """ creer cree crees app apps appli application applications projet projets chose
        choses truc trucs besoin moins plus fait sorte facon maniere genre petit petite grand
        grande nouveau nouvelle simple facile facilement rapide rapidement ensuite comme
        create build thing things stuff something new way kind small big easy quick"""
    )
)
#: Verbs that act on the work under way ("add an animation", "make it red").
_EDIT_VERBS: Final[frozenset[str]] = frozenset(
    words(
        """ajoute ajouter rajoute rajouter change changer modifie modifier mets mettre
        enleve enlever retire retirer supprime supprimer remplace remplacer corrige corriger
        rends rendre agrandis agrandir reduis reduire deplace deplacer ameliore ameliorer
        continue continuer garde garder add change remove replace fix make move improve
        tweak update rename keep"""
    )
)
#: Distinct telling words that make a message a subject of its own.
_OWN_SUBJECT_WORDS: Final[int] = 4
_TITLE_WORDS_KEPT: Final[int] = 4
#: Without a model, a message that names no other topic continues the previous
#: topic when that topic was active this recently (seconds); later, the person is asked.
FOLLOW_UP_S: Final[float] = 30 * 60.0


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


def _previous(topics: list[TopicView]) -> TopicView | None:
    """The branch of the person's previous message (else the one active last)."""
    if not topics:
        return None
    flagged = next((topic for topic in topics if topic.previous), None)
    return flagged or max(topics, key=lambda topic: topic.updated_ms)


def _subject(topic: TopicView) -> set[str]:
    """What a branch is about: its title and the message that opened it."""
    opening = topic.about or (topic.recent[0] if topic.recent else "")
    return (words(topic.title) | words(opening)) - _GENERIC


def word_match(text: str, topics: list[TopicView], now_ms: int | None = None) -> Decision:
    """The decision without a model.

    In order: a message that says it is a new subject opens one; a status
    question, a greeting or talk about the topics goes to the main conversation;
    a message that says it is the same subject continues the previous topic.
    Then another topic that shares clearly more words with the message (its
    title counts double) than the previous topic does. Then the previous topic,
    when the message shares a telling word with what it is about, or is short,
    or edits the work under way without naming another topic's subject. A
    message with a subject of its own (several telling words, none in what the
    previous topic is about, or a word of another topic's title) opens a new
    topic. Past :data:`FOLLOW_UP_S` of quiet, what would continue the previous
    topic asks the person instead. With no topic yet, a new one.
    """
    rest = says_new_subject(text)
    if rest is not None:
        return Decision(NEW, title_from(rest or text), via="person")
    if topics and (asks_about_topics(text) or is_greeting(text) or talks_about_topics(text)):
        return Decision(MAIN)
    previous = _previous(topics)
    if previous is None:
        return Decision(NEW, title_from(text))
    if says_same_subject(text):
        return Decision(previous.topic_id)
    mine = words(text)
    telling = mine - _GENERIC
    scores: dict[str, float] = {}
    for topic in topics:
        title_words = words(topic.title)
        recent_words: set[str] = set()
        for line in topic.recent:
            recent_words |= words(line)
        scores[topic.topic_id] = 2.0 * len(telling & title_words) + len(
            telling & (recent_words - title_words)
        )
    clock = time.time() * 1000 if now_ms is None else now_ms
    recent = bool(previous.updated_ms) and clock - previous.updated_ms <= FOLLOW_UP_S * 1000
    best = max(topics, key=lambda topic: scores[topic.topic_id])
    best_score = scores[best.topic_id]
    # A warm previous topic keeps the message unless another one is named by more than one word.
    needed = 3.0 if recent else 2.0
    if best is not previous and best_score >= needed and best_score > scores[previous.topic_id]:
        return Decision(best.topic_id)
    if telling & _subject(previous):
        return Decision(previous.topic_id)
    names_other = any(telling & words(topic.title) for topic in topics if topic is not previous)
    edits = bool(mine & _EDIT_VERBS)
    own_subject = names_other or len(telling) >= _OWN_SUBJECT_WORDS
    if own_subject and not (edits and not names_other):
        return Decision(NEW, title_from(text))
    if recent:
        return Decision(previous.topic_id)
    return Decision(ASK, title_from(text), topic_id=previous.topic_id)


# ---------------------------------------------------------------- the model

_SYSTEM = (
    "You sort the messages a person sends to their assistant into topics. The "
    "conversation has one branch per topic; you pick where the new message goes.\n"
    "By default a message continues the topic of the person's previous message (marked "
    "PREVIOUS below): the person nearly always goes on with what they were doing, and "
    "usually says so when they start something else. A request that adds to, changes or "
    'extends the work under way ("add an animation when...", "make it bigger", "also '
    'send it to...", "ok go ahead", "yes") belongs to that topic, even when it uses '
    "words the topic never used.\n"
    "What a topic is about is its title and the message that opened it (about: below); "
    "its latest exchanges may have drifted to side remarks and do not change its "
    "subject. The default never takes a message whose subject plainly differs from what "
    "the previous topic is about: while that topic builds a maths game for a child, a "
    "request to turn the assistant's own interface into an installable app is a new "
    "subject, even if the last exchanges there talked about the assistant.\n"
    "Pick another existing topic only when the message is plainly about it. Open a new "
    "topic when the message plainly starts a subject that none of the topics is about, "
    "or the person says it is a new subject.\n"
    "When you genuinely cannot tell whether the message continues the previous topic or "
    "starts a new subject, do not guess: answer ask, and the person will be asked.\n"
    'Answer with JSON only: {"target": "<topic id>"} for an existing topic; '
    '{"target": "new", "title": "<2 to 5 words, in the language of the message>"} for a '
    'new subject; {"target": "ask", "topic": "<id of the topic it may continue>", '
    '"title": "<2 to 5 words for the new subject it may be>"} when in genuine doubt; '
    '{"target": "main"} when the message asks where one or several topics stand, asks '
    "for a summary of them, is a greeting or thanks with no subject, or is about "
    "organising the topics themselves."
)


def _age(updated_ms: int, now_ms: float) -> str:
    if not updated_ms:
        return ""
    minutes = max(0, int((now_ms - updated_ms) / 60_000))
    if minutes < 60:
        return f" last active {minutes} min ago"
    hours = minutes // 60
    return f" last active {hours} h ago" if hours < 48 else f" last active {hours // 24} days ago"


def _prompt(text: str, topics: list[TopicView], now_ms: int | None = None) -> str:
    clock = time.time() * 1000 if now_ms is None else now_ms
    previous = _previous(topics)
    lines = ["Topics (most recently active first):"]
    for topic in topics:
        recent = " | ".join(" ".join(line.split())[:160] for line in topic.recent[-4:])
        mark = " PREVIOUS (topic of the person's previous message)" if topic is previous else ""
        about = " ".join(topic.about.split())[:300]
        lines.append(
            f'- id={topic.topic_id} title="{topic.title}"{mark}'
            f"{_age(topic.updated_ms, clock)}"
            + (f' about: "{about}"' if about else "")
            + f" recent: {recent}"
        )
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
    if not isinstance(data, dict):
        return None
    target = str(data.get("target") or "").strip()
    title = " ".join(str(data.get("title") or "").split())[:_TITLE_CHARS]
    if target == MAIN:
        return Decision(MAIN, via="model")
    if target == NEW:
        return Decision(NEW, title, via="model") if title else None
    if target == ASK:
        named = str(data.get("topic") or "").strip()
        candidate = next((topic for topic in topics if topic.topic_id == named), None)
        candidate = candidate or _previous(topics)
        if candidate is None:
            return Decision(NEW, title, via="model") if title else None
        return Decision(ASK, title, via="model", topic_id=candidate.topic_id)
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
    """Where ``text`` goes: the person's own word, the model when it answers in time,
    else the word match. An :data:`ASK` always names its topic and a new title."""
    rest = says_new_subject(text)
    if rest is not None:
        return Decision(NEW, title_from(rest or text), via="person")
    decision: Decision | None = None
    model = classifier
    if model is not None:
        try:
            decision = await asyncio.wait_for(model(text, topics), MODEL_TIMEOUT_S)
        except Exception:  # noqa: BLE001 - the word match below still routes the message
            log.info("kael topics: model routing unavailable, matching words", exc_info=True)
            decision = None
    if decision is None:
        decision = word_match(text, topics)
    if decision.target == ASK:
        known = any(topic.topic_id == decision.topic_id for topic in topics)
        if not known:
            return Decision(NEW, decision.title or title_from(text), decision.via)
        if not decision.title:
            decision.title = title_from(text)
    return decision
