"""Where topic branches are kept: ``<Dodaios data dir>/kael/topics.db``.

Two tables. ``topics``: one row per branch of a conversation, with the chat
session that carries it. ``topic_messages``: every message the person sent to
the main conversation that was routed into a branch, so its label can say
where it went and the person can move it.
"""

from __future__ import annotations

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
    updated_ms     INTEGER NOT NULL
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
    created_ms     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_topic_messages_parent ON topic_messages(parent_session, created_ms);
"""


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
                "INSERT INTO topics VALUES (?, ?, ?, ?, ?, ?, ?)",
                (topic.topic_id, parent_session, session_id, title, brief, stamp, stamp),
            )
            self._conn.commit()
        return topic

    def topics(self, parent_session: str) -> list[Topic]:
        """The branches of one conversation, most recently active first."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM topics WHERE parent_session = ? "
                "ORDER BY updated_ms DESC, rowid DESC",
                (parent_session,),
            ).fetchall()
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
        with self._lock:
            cur = self._conn.execute(
                "UPDATE topics SET title = ? WHERE topic_id = ?", (title, topic_id)
            )
            self._conn.commit()
        return cur.rowcount > 0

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
    ) -> RoutedMessage:
        message = RoutedMessage(
            uuid.uuid4().hex[:16],
            parent_session,
            topic_id,
            text,
            queue_id,
            turn_id,
            moved_from,
            now_ms(),
        )
        with self._lock:
            self._conn.execute(
                "INSERT INTO topic_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    message.message_id,
                    parent_session,
                    topic_id,
                    text,
                    queue_id,
                    turn_id,
                    moved_from,
                    message.created_ms,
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

    def move_message(
        self, message_id: str, topic_id: str, *, queue_id: str = "", turn_id: str = ""
    ) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE topic_messages SET moved_from = topic_id, topic_id = ?, queue_id = ?, "
                "turn_id = ? WHERE message_id = ?",
                (topic_id, queue_id, turn_id, message_id),
            )
            self._conn.commit()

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
