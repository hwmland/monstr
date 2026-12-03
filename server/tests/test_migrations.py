from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from server.src import database, migrations
from server.src.config import Settings


@pytest.mark.asyncio
async def test_schema_version_initialized(tmp_path: Path) -> None:
    db_file = tmp_path / "schema_version.db"
    settings = Settings(database_url=f"sqlite+aiosqlite:///{db_file}")

    database.configure_database(settings)
    await database.init_database(settings)

    with sqlite3.connect(db_file) as connection:
        cursor = connection.execute("SELECT version FROM schema_version WHERE id = 1")
        version = cursor.fetchone()[0]
        indexes = {row[1] for row in connection.execute("PRAGMA index_list(transfer)")}

    assert version == migrations.LATEST_SCHEMA_VERSION
    assert "ix_transfer_pending_timestamp" in indexes

    # Reset the database configuration back to defaults to avoid side effects for other tests.
    database.configure_database(Settings())


@pytest.mark.asyncio
async def test_schema_11_upgrade_adds_pending_timestamp_index(tmp_path: Path) -> None:
    db_file = tmp_path / "schema_11.db"
    settings = Settings(database_url=f"sqlite+aiosqlite:///{db_file}")
    database.configure_database(settings)
    await database.init_database(settings)
    with sqlite3.connect(db_file) as connection:
        connection.execute("DROP INDEX ix_transfer_pending_timestamp")
        connection.execute("CREATE INDEX ix_transfer_is_processed ON transfer (is_processed)")
        connection.execute(
            "INSERT INTO transfer (source, timestamp, action, is_success, piece_id, satellite_id, "
            "is_repair, size, is_processed) VALUES "
            "('node', '2026-01-01 00:00:00.000000', 'UL', 1, 'piece', 'sat', 0, 123, 0)"
        )
        connection.execute("UPDATE schema_version SET version = 11 WHERE id = 1")

    await database.init_database(settings)
    with sqlite3.connect(db_file) as connection:
        version = connection.execute("SELECT version FROM schema_version WHERE id = 1").fetchone()[0]
        index_sql = connection.execute(
            "SELECT sql FROM sqlite_master WHERE name = 'ix_transfer_pending_timestamp'"
        ).fetchone()[0]
        plan = connection.execute(
            "EXPLAIN QUERY PLAN SELECT timestamp FROM transfer "
            "WHERE is_processed = 0 ORDER BY timestamp LIMIT 1"
        ).fetchall()
        pending = connection.execute(
            "SELECT size FROM transfer WHERE is_processed = 0"
        ).fetchall()
        indexes = {row[1] for row in connection.execute("PRAGMA index_list(transfer)")}
    assert version == migrations.LATEST_SCHEMA_VERSION
    assert "WHERE" in index_sql
    assert any("ix_transfer_pending_timestamp" in row[3] for row in plan)
    assert "ix_transfer_is_processed" not in indexes
    assert pending == [(123,)]


@pytest.mark.asyncio
async def test_migrates_source_and_satellite_columns(tmp_path: Path) -> None:
    db_file = tmp_path / "legacy.db"
    settings = Settings(database_url=f"sqlite+aiosqlite:///{db_file}")

    # Create a legacy schema without schema_version and with unconstrained source columns.
    db_file.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(db_file) as connection:
        connection.execute(
            """
            CREATE TABLE logentry (
                id INTEGER PRIMARY KEY,
                source TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                level TEXT,
                area TEXT,
                action TEXT,
                details TEXT
            )
            """
        )
        connection.execute("CREATE INDEX ix_logentry_source ON logentry (source)")
        connection.execute(
            "INSERT INTO logentry (id, source, timestamp, level, area, action, details) "
            "VALUES (1, ?, '2024-01-01T00:00:00Z', 'info', 'area', 'action', '{}')",
            ("l" * 50,),
        )
        connection.execute(
            """
            CREATE TABLE transfer (
                id INTEGER PRIMARY KEY,
                source TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                action TEXT,
                is_success INTEGER,
                piece_id TEXT,
                satellite_id TEXT,
                is_repair INTEGER,
                size INTEGER,
                offset INTEGER,
                remote_address TEXT
            )
            """
        )
        connection.execute("CREATE INDEX ix_transfer_source ON transfer (source)")
        connection.execute(
            "INSERT INTO transfer (id, source, timestamp, action, is_success, piece_id, "
            "satellite_id, is_repair, size) VALUES (1, ?, '2024-01-01T00:00:00Z', 'DL', 1, 'piece', ?, 0, 100)",
            ("x" * 50, "s" * 100),
        )

    database.configure_database(settings)
    await database.init_database(settings)

    with sqlite3.connect(db_file) as connection:
        cursor = connection.execute("SELECT version FROM schema_version WHERE id = 1")
        version = cursor.fetchone()[0]
        assert version == migrations.LATEST_SCHEMA_VERSION

    logentry_columns = connection.execute("PRAGMA table_info(logentry)").fetchall()
    logentry_source = next(col for col in logentry_columns if col[1] == "source")
    assert "32" in logentry_source[2]

    transfer_columns = connection.execute("PRAGMA table_info(transfer)").fetchall()
    source_column = next(col for col in transfer_columns if col[1] == "source")
    assert "32" in source_column[2]
    satellite_column = next(col for col in transfer_columns if col[1] == "satellite_id")
    assert "64" in satellite_column[2]

    log_row = connection.execute("SELECT source FROM logentry WHERE id = 1").fetchone()
    assert log_row[0] == "l" * 32

    row = connection.execute("SELECT source, satellite_id FROM transfer WHERE id = 1").fetchone()
    assert row[0] == "x" * 32
    assert row[1] == "s" * 64

    transfer_columns = connection.execute("PRAGMA table_info(transfergrouped)").fetchall()
    column_names = {column[1] for column in transfer_columns}
    assert "size_class" in column_names
    assert "interval_start" in column_names

    database.configure_database(Settings())
