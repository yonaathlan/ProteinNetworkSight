import os
import sys
import threading
from pathlib import Path

import psycopg2
import pytest
from psycopg2.pool import SimpleConnectionPool, ThreadedConnectionPool

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from src.common import configuration  # noqa: E402
from src.common.configuration import PostgresDB  # noqa: E402


class _FakeConnection:
    """Minimal psycopg2 connection stub for offline pool tests."""

    closed = 0

    def cursor(self):
        return self

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        self.closed = 1


def _setup_env_and_config(monkeypatch, minconn="1", maxconn="4"):
    monkeypatch.setenv("DB_CONFIG", "database.test.ini")
    monkeypatch.setenv("DB_minconn", minconn)
    monkeypatch.setenv("DB_maxconn", maxconn)
    monkeypatch.setattr(
        configuration,
        "configDb",
        lambda filename="database.prod.ini", section="postgresql": {
            "host": "localhost",
            "database": "test_db",
            "user": "test_user",
            "password": "test_password",
        },
    )


def test_postgresdb_initializes_threaded_connection_pool(monkeypatch):
    """PostgresDB.connect() must use ThreadedConnectionPool, not SimpleConnectionPool."""
    _setup_env_and_config(monkeypatch, minconn="1", maxconn="4")
    monkeypatch.setattr(psycopg2, "connect", lambda *args, **kwargs: _FakeConnection())

    db = PostgresDB()
    pool = db.connect()

    assert isinstance(pool, ThreadedConnectionPool), (
        f"Expected thread-safe ThreadedConnectionPool, got {type(pool).__name__} "
        f"(SimpleConnectionPool is not thread-safe across WSGI/Flask worker threads)."
    )
    assert hasattr(pool, "_lock"), "Connection pool must synchronize access with an internal lock."


def test_postgresdb_pool_serializes_concurrent_getconn(monkeypatch):
    """Concurrent getconn() calls across threads must be serialized by the pool lock."""
    _setup_env_and_config(monkeypatch, minconn="0", maxconn="4")

    active_lock = threading.Lock()
    active_in_connect = 0
    max_concurrent_in_connect = 0
    both_entered = threading.Barrier(2)

    def _connect_probe(*args, **kwargs):
        nonlocal active_in_connect, max_concurrent_in_connect
        with active_lock:
            active_in_connect += 1
            if active_in_connect > max_concurrent_in_connect:
                max_concurrent_in_connect = active_in_connect
        try:
            # Under SimpleConnectionPool (no lock), both threads reach this barrier
            # simultaneously and release immediately (max_concurrent_in_connect == 2).
            # Under ThreadedConnectionPool, thread 2 blocks on pool._lock until
            # thread 1 exits _connect_probe (max_concurrent_in_connect == 1).
            both_entered.wait(timeout=0.3)
        except threading.BrokenBarrierError:
            pass
        finally:
            with active_lock:
                active_in_connect -= 1
        return _FakeConnection()

    monkeypatch.setattr(psycopg2, "connect", _connect_probe)

    db = PostgresDB()
    pool = db.connect()

    # Confirm we are exercising the real pool implementation
    assert isinstance(pool, (SimpleConnectionPool, ThreadedConnectionPool))

    errors = []
    acquired = []

    def _worker():
        try:
            conn = pool.getconn()
            acquired.append(conn)
        except Exception as exc:  # pragma: no cover
            errors.append(exc)

    t1 = threading.Thread(target=_worker)
    t2 = threading.Thread(target=_worker)
    t1.start()
    t2.start()
    t1.join(timeout=5)
    t2.join(timeout=5)

    assert not errors, f"Unexpected errors during concurrent getconn: {errors}"
    assert len(acquired) == 2
    assert max_concurrent_in_connect == 1, (
        f"Expected serialized pool acquisition (max_concurrent_in_connect == 1), "
        f"but {max_concurrent_in_connect} threads entered _connect() concurrently on {type(pool).__name__}."
    )
