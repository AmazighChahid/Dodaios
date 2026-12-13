"""Where topic branches are kept: ``<Dodaios data dir>/kael/topics.db``.

Three tables. ``topics``: one row per branch of a conversation, with the chat
session that carries it, and when the person archived it (``archived_ms``: its
chip is hidden and the router sends nothing new there; nothing is deleted).
``topic_messages``: every message the person sent to the main conversation that
was routed into a branch, so its label can say where it went and the person can
move it; a message reclassified without running again also records where its
exchange stays (``placed_*``: a session and a range of its events), so the
thread and the router read it under its new topic. ``topic_questions``: a
message the router was unsure about ("topic X or a new subject?"), kept whole
until the person answers or it takes its default, so it is never lost.
``topic_clears``: when the person last cleared a conversation (every message
out of view, every branch archived, the model started fresh); the thread and
the digest leave out what came before. Nothing is deleted.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

_SCHEMA = """
CREATE TABLE IF NOT EXISTS topics (
    topic_id       TEXT PRIMARY KEY,
    parent_session TEXT NOT NULL,
    session_id     TEXT NOT NULL UNIQUE,
    title          TEXT NOT NULL,
    brief          TEXT NOT NULL DEFAULT '',
    created_ms     INTEGER NOT NULL,
    updated_ms     INTEGER NOT NULL,
    archived_ms    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_topics_parent ON topics(parent_session, updated_ms);
CREATE TABLE IF NOT EXISTS topic_messages (
    message_id     TEXT PRIMARY KEY,
    parent_session TEXT NOT NULL,
    topic_id       TEXT NOT NULL,
    text           TEXT NOT NULL,
    queue_id       TEXT NOT NULL DEFAULT '',
    turn_id        TEXT NOT NULL DEFAULT '',
    moved_from     TEXT NOT NULL DEFAULT '',
    created_ms     INTEGER NOT NULL,
    placed_session TEXT NOT NULL DEFAULT '',
    placed_from    INTEGER NOT NULL DEFAULT 0,
    placed_to      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_topic_messages_parent ON topic_messages(parent_session, created_ms);
CREATE TABLE IF NOT EXISTS topic_questions (
    question_id    TEXT PRIMARY KEY,
    parent_session TEXT NOT NULL,
    text           TEXT NOT NULL,
    body           TEXT NOT NULL,
    attachments    TEXT NOT NULL DEFAULT '[]',
    tool_choices   TEXT NOT NULL DEFAULT 'null',
    topic_id       TEXT NOT NULL,
    new_title      TEXT NOT NULL,
    state          TEXT NOT NULL DEFAULT 'pending',
    created_ms     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_topic_questions_parent
    ON topic_questions(parent_session, state, created_ms);
CREATE TABLE IF NOT EXISTS topic_clears (
    parent_session TEXT PRIMARY KEY,
    cleared_ms     INTEGER NOT NULL
);
"""

_TOPICS_ALL = "SELECT * FROM topics WHERE parent_session = ? ORDER BY updated_ms DESC, rowid DESC"
_TOPICS_SHOWN = (
    "SELECT * FROM topics WHERE parent_session = ? AND archived_ms = 0 "
    "ORDER BY updated_ms DESC, rowid DESC"
)

#: Columns of ``topic_messages`` added after its first release (name, SQL type).
_PLACED_COLUMNS = (
    ("placed_session", "TEXT NOT NULL DEFAULT ''"),
    ("placed_from", "INTEGER NOT NULL DEFAULT 0"),
    ("placed_to", "INTEGER NOT NULL DEFAULT 0"),
)
_MESSAGE_COLUMNS = (
    "message_id, parent_session, topic_id, text, queue_id, turn_id, moved_from, created_ms, "
    "placed_session, placed_from, placed_to"
)

#: States of a question: waiting for the person, being routed, routed, and
#: dropped unsent when the person cleared the conversation.
PENDING, CLAIMED, ANSWERED, DROPPED = "pending", "claimed", "answered", "dropped"


def now_ms() -> int:
    return int(time.time() * 1000)


@dataclass(slots=True)
class Topic:
    topic_id: str
    parent_session: str
    session_id: str
    title: str
    brief: str
    created_ms: int
    updated_ms: int
    #: When the person archived the branch; 0 while it is shown.
    archived_ms: int = 0

    @property
    def archived(self) -> bool:
        return self.archived_ms > 0


@dataclass(slots=True)
class RoutedMessage:
    message_id: str
    parent_session: str
    topic_id: str
    text: str
    queue_id: str
    turn_id: str
    moved_from: str
    created_ms: int
    #: Reclassified without running again: the chat session that keeps the
    #: exchange (the message and the answer it got), "" while it lives in its
    #: topic's own session.
    placed_session: str = ""
    #: The event ``seq`` of the person's message in ``placed_session``.
    placed_from: int = 0
    #: The ``seq`` of the next message the person wrote there (the exchange ends
    #: before it); 0 while there is none yet.
    placed_to: int = 0

    @property
    def placed(self) -> bool:
        return bool(self.placed_session)


@dataclass(slots=True)
class TopicQuestion:
    """A message held back while the person says where it goes."""

    question_id: str
    parent_session: str
    #: What the person sees (the text, or the attachments' names).
    text: str
    #: The message as sent, for the branch it goes to.
    body: str
    attachments: list[dict[str, Any]]
    tool_choices: list[str] | None
    #: The topic it may continue, where it goes by default.
    topic_id: str
    #: The title of the new topic, if the person says it is one.
    new_title: str
    state: str
    created_ms: int


def _question(row: sqlite3.Row) -> TopicQuestion:
    data = dict(row)
    data["attachments"] = json.loads(data["attachments"] or "[]")
    data["tool_choices"] = json.loads(data["tool_choices"] or "null")
    return TopicQuestion(**data)


class TopicStore:
    """SQLite-backed topics of every main conversation. Thread-safe."""

    def __init__(self, path: Path | str) -> None:
        if str(path) != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(str(path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.executescript(_SCHEMA)
            columns = {row["name"] for row in self._conn.execute("PRAGMA table_info(topics)")}
            if "archived_ms" not in columns:  # a database from before archiving
                self._conn.execute(
                    "ALTER TABLE topics ADD COLUMN archived_ms INTEGER NOT NULL DEFAULT 0"
                )
            columns = {
                row["name"] for row in self._conn.execute("PRAGMA table_info(topic_messages)")
            }
            for name, kind in _PLACED_COLUMNS:  # a database from before reclassifying
                if name not in columns:
                    self._conn.execute(
                        f"ALTER TABLE topic_messages ADD COLUMN {name} {kind}"  # noqa: S608
                    )
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ------------------------------------------------------------- topics

    def add_topic(self, parent_session: str, session_id: str, title: str, brief: str = "") -> Topic:
        stamp = now_ms()
        topic = Topic(uuid.uuid4().hex[:12], parent_session, session_id, title, brief, stamp, stamp)
        with self._lock:
            self._conn.execute(
                "INSERT INTO topics (topic_id, parent_session, session_id, title, brief, "
                "created_ms, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (topic.topic_id, parent_session, session_id, title, brief, stamp, stamp),
            )
            self._conn.commit()
        return topic

    def topics(self, parent_session: str, *, archived: bool = True) -> list[Topic]:
        """The branches of one conversation, most recently active first.

        ``archived=False`` leaves out the ones the person archived.
        """
        query = _TOPICS_ALL if archived else _TOPICS_SHOWN
        with self._lock:
            rows = self._conn.execute(query, (parent_session,)).fetchall()
        return [Topic(**dict(row)) for row in rows]

    def topic(self, topic_id: str) -> Topic | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM topics WHERE topic_id = ?", (topic_id,)
            ).fetchone()
        return Topic(**dict(row)) if row else None

    def topic_of_session(self, session_id: str) -> Topic | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM topics WHERE session_id = ?", (session_id,)
            ).fetchone()
        return Topic(**dict(row)) if row else None

    def touch(self, topic_id: str) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE topics SET updated_ms = ? WHERE topic_id = ?", (now_ms(), topic_id)
            )
            self._conn.commit()

    def rename(self, topic_id: str, title: str) -> bool:
        """Give a branch a new title; ``False`` for an unknown one."""
        with self._lock:
            cur = self._conn.execute(
                "UPDATE topics SET title = ? WHERE topic_id = ?", (title, topic_id)
            )
            self._conn.commit()
        return cur.rowcount > 0

    def archive(self, topic_id: str) -> bool:
        """Hide a branch from the chips and from the router; ``False`` for an unknown one.

        Archiving twice keeps the first time.
        """
        with self._lock:
            cur = self._conn.execute(
                "UPDATE topics SET archived_ms = CASE WHEN archived_ms > 0 THEN archived_ms "
                "ELSE ? END WHERE topic_id = ?",
                (now_ms(), topic_id),
            )
            self._conn.commit()
        return cur.rowcount > 0

    def archive_all(self, parent_session: str) -> list[str]:
        """Archive every shown branch of one conversation; the ids archived now."""
        stamp = now_ms()
        with self._lock:
            rows = self._conn.execute(
                "SELECT topic_id FROM topics WHERE parent_session = ? AND archived_ms = 0",
                (parent_session,),
            ).fetchall()
            self._conn.execute(
                "UPDATE topics SET archived_ms = ? WHERE parent_session = ? AND archived_ms = 0",
                (stamp, parent_session),
            )
            self._conn.commit()
        return [row["topic_id"] for row in rows]

    def mark_cleared(self, parent_session: str) -> int:
        """The person cleared the conversation now; when, in ms."""
        stamp = now_ms()
        with self._lock:
            self._conn.execute(
                "INSERT INTO topic_clears (parent_session, cleared_ms) VALUES (?, ?) "
                "ON CONFLICT(parent_session) DO UPDATE SET cleared_ms = excluded.cleared_ms",
                (parent_session, stamp),
            )
            self._conn.commit()
        return stamp

    def cleared_ms(self, parent_session: str) -> int:
        """When the person last cleared the conversation; 0 when never."""
        with self._lock:
            row = self._conn.execute(
                "SELECT cleared_ms FROM topic_clears WHERE parent_session = ?",
                (parent_session,),
            ).fetchone()
        return int(row["cleared_ms"]) if row else 0

    def forget_brief(self, topic_id: str) -> None:
        """The branch's first turn has read its brief; later turns go without it."""
        with self._lock:
            self._conn.execute("UPDATE topics SET brief = '' WHERE topic_id = ?", (topic_id,))
            self._conn.commit()

    # ----------------------------------------------------------- messages

    def add_message(
        self,
        parent_session: str,
        topic_id: str,
        text: str,
        *,
        queue_id: str = "",
        turn_id: str = "",
        moved_from: str = "",
        message_id: str = "",
        created_ms: int = 0,
        placed_session: str = "",
        placed_from: int = 0,
        placed_to: int = 0,
    ) -> RoutedMessage:
        message = RoutedMessage(
            message_id or uuid.uuid4().hex[:16],
            parent_session,
            topic_id,
            text,
            queue_id,
            turn_id,
            moved_from,
            created_ms or now_ms(),
            placed_session,
            placed_from,
            placed_to,
        )
        with self._lock:
            self._conn.execute(
                f"INSERT INTO topic_messages ({_MESSAGE_COLUMNS}) "  # noqa: S608
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    message.message_id,
                    parent_session,
                    topic_id,
                    text,
                    queue_id,
                    turn_id,
                    moved_from,
                    message.created_ms,
                    placed_session,
                    placed_from,
                    placed_to,
                ),
            )
            self._conn.commit()
        return message

    def message(self, message_id: str) -> RoutedMessage | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM topic_messages WHERE message_id = ?", (message_id,)
            ).fetchone()
        return RoutedMessage(**dict(row)) if row else None

    def messages(self, parent_session: str, limit: int = 500) -> list[RoutedMessage]:
        """The routed messages of one conversation, newest last."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM (SELECT rowid AS seq, * FROM topic_messages "
                "WHERE parent_session = ? "
                "ORDER BY created_ms DESC, rowid DESC LIMIT ?) ORDER BY created_ms, seq",
                (parent_session, max(1, int(limit))),
            ).fetchall()
        return [RoutedMessage(**{k: row[k] for k in row.keys() if k != "seq"}) for row in rows]

    def openers(self, parent_session: str) -> dict[str, str]:
        """The first message of each branch of one conversation (what it is about)."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT topic_id, text, MIN(created_ms) FROM topic_messages "
                "WHERE parent_session = ? GROUP BY topic_id",
                (parent_session,),
            ).fetchall()
        return {row["topic_id"]: row["text"] for row in rows}

    def move_message(
        self, message_id: str, topic_id: str, *, queue_id: str = "", turn_id: str = ""
    ) -> None:
        with self._lock:
            self._conn.execute(
                # Sent again: it lives in its new topic's own session now.
                "UPDATE topic_messages SET moved_from = topic_id, topic_id = ?, queue_id = ?, "
                "turn_id = ?, placed_session = '', placed_from = 0, placed_to = 0 "
                "WHERE message_id = ?",
                (topic_id, queue_id, turn_id, message_id),
            )
            self._conn.commit()

    def place_message(
        self,
        message_id: str,
        topic_id: str,
        *,
        session_id: str,
        from_seq: int,
        to_seq: int,
        moved_from: str,
    ) -> None:
        """Put a message under ``topic_id`` without running it again.

        Its exchange stays where it is, events ``from_seq`` to ``to_seq``
        (excluded; 0: to the end) of ``session_id``; ``session_id == ""`` says
        it lives in its topic's own session again.
        """
        with self._lock:
            self._conn.execute(
                "UPDATE topic_messages SET moved_from = ?, topic_id = ?, placed_session = ?, "
                "placed_from = ?, placed_to = ? WHERE message_id = ?",
                (moved_from, topic_id, session_id, int(from_seq), int(to_seq), message_id),
            )
            self._conn.commit()

    def close_placement(self, message_id: str, to_seq: int) -> None:
        """The person wrote again where a placed exchange lives: it ends before ``to_seq``."""
        with self._lock:
            self._conn.execute(
                "UPDATE topic_messages SET placed_to = ? WHERE message_id = ? AND placed_to = 0",
                (int(to_seq), message_id),
            )
            self._conn.commit()

    def placements(self, parent_session: str) -> list[RoutedMessage]:
        """A conversation's messages placed under another topic than their session's."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM topic_messages WHERE parent_session = ? AND placed_session != '' "
                "ORDER BY created_ms, rowid",
                (parent_session,),
            ).fetchall()
        return [RoutedMessage(**dict(row)) for row in rows]

    # ---------------------------------------------------------- questions

    def add_question(
        self,
        parent_session: str,
        text: str,
        body: str,
        topic_id: str,
        new_title: str,
        *,
        attachments: list[dict[str, Any]] | None = None,
        tool_choices: list[str] | None = None,
    ) -> TopicQuestion:
        question = TopicQuestion(
            uuid.uuid4().hex[:16],
            parent_session,
            text,
            body,
            list(attachments or []),
            tool_choices,
            topic_id,
            new_title,
            PENDING,
            now_ms(),
        )
        with self._lock:
            self._conn.execute(
                "INSERT INTO topic_questions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    question.question_id,
                    parent_session,
                    text,
                    body,
                    json.dumps(question.attachments, ensure_ascii=False),
                    json.dumps(tool_choices),
                    topic_id,
                    new_title,
                    PENDING,
                    question.created_ms,
                ),
            )
            self._conn.commit()
        return question

    def question(self, question_id: str) -> TopicQuestion | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM topic_questions WHERE question_id = ?", (question_id,)
            ).fetchone()
        return _question(row) if row else None

    def pending_questions(self, parent_session: str) -> list[TopicQuestion]:
        """The questions of one conversation still waiting for the person, oldest first."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM topic_questions WHERE parent_session = ? AND state = ? "
                "ORDER BY created_ms, rowid",
                (parent_session, PENDING),
            ).fetchall()
        return [_question(row) for row in rows]

    def claim_question(self, question_id: str) -> bool:
        """Take a pending question to route it; ``False`` when it is not pending any more."""
        return self._set_state(question_id, PENDING, CLAIMED)

    def release_question(self, question_id: str) -> None:
        """Routing failed: the question waits again."""
        self._set_state(question_id, CLAIMED, PENDING)

    def finish_question(self, question_id: str) -> None:
        self._set_state(question_id, CLAIMED, ANSWERED)

    def drop_questions(self, parent_session: str) -> int:
        """The conversation was cleared: its pending questions are never sent. How many."""
        with self._lock:
            cur = self._conn.execute(
                "UPDATE topic_questions SET state = ? WHERE parent_session = ? AND state = ?",
                (DROPPED, parent_session, PENDING),
            )
            self._conn.commit()
        return cur.rowcount

    def _set_state(self, question_id: str, before: str, after: str) -> bool:
        with self._lock:
            cur = self._conn.execute(
                "UPDATE topic_questions SET state = ? WHERE question_id = ? AND state = ?",
                (after, question_id, before),
            )
            self._conn.commit()
        return cur.rowcount > 0

    def as_dict(self, item: Topic | RoutedMessage) -> dict[str, Any]:
        return {name: getattr(item, name) for name in item.__slots__}


_store: TopicStore | None = None
_store_lock = threading.Lock()


def get_store() -> TopicStore:
    """The one store of this process, opened on first use (never on the boot path)."""
    global _store
    with _store_lock:
        if _store is None:
            from dodaios_kael.paths import kael_file

            _store = TopicStore(kael_file("topics.db"))
        return _store


def set_store(store: TopicStore | None) -> None:
    """Tests: use ``store`` instead of the file in the data directory."""
    global _store
    with _store_lock:
        _store = store
