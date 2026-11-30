from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event, func, select
from sqlalchemy.exc import SQLAlchemyError

from server.src import database
from server.src.api.routes import transfer_grouped as transfer_grouped_route
from server.src.api.routes.transfer_grouped import parse_interval_length
from server.src.config import Settings
from server.src.core.app import create_app
from server.src.models import Transfer, TransferGrouped
from server.src.repositories.transfer_grouped import TransferGroupedRepository
from server.src.schemas import TransferGroupedCreate


@pytest.mark.asyncio
async def test_list_transfer_grouped_filters() -> None:
    app_settings = Settings(sources=[])
    app = create_app(app_settings)
    await database.init_database(app_settings)
    transport = ASGITransport(app=app)

    interval_start = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    interval_end = interval_start + timedelta(hours=1)

    entries = [
        TransferGroupedCreate(
            source="node-a",
            satellite_id="sat-1",
            interval_start=interval_start,
            interval_end=interval_end,
            size_class="1K",
            size_dl_succ_nor=1024,
            count_dl_succ_nor=1,
        ),
        TransferGroupedCreate(
            source="node-b",
            satellite_id="sat-2",
            interval_start=interval_start,
            interval_end=interval_end,
            size_class="4K",
            size_ul_succ_nor=2048,
            count_ul_succ_nor=2,
        ),
    ]

    async with database.SessionFactory() as session:
        repository = TransferGroupedRepository(session)
        await repository.create_many(entries)

    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        response = await client.get(
            "/api/transfer-grouped",
            params={"source": "node-a"},
        )

    assert response.status_code == 200
    body = response.json()
    assert len(body) == 1
    item = body[0]
    assert item["source"] == "node-a"
    assert item["satelliteId"] == "sat-1"
    assert item["sizeClass"] == "1K"
    assert item["sizeDlSuccNor"] == 1024
    assert item["countDlSuccNor"] == 1

    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        response_class = await client.get(
            "/api/transfer-grouped",
            params={"sizeClass": "4K"},
        )

    assert response_class.status_code == 200
    body_class = response_class.json()
    assert len(body_class) == 1
    assert body_class[0]["source"] == "node-b"
    assert body_class[0]["sizeClass"] == "4K"


@pytest.mark.asyncio
async def test_delete_many_by_ids_large_batch() -> None:
    """delete_many_by_ids must not raise 'too many SQL variables' for >999 IDs."""
    app_settings = Settings(sources=[])
    await database.init_database(app_settings)

    now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    interval_end = now + timedelta(minutes=1)

    batch_size = 1001  # deliberately over the SQLite 999-variable limit
    entries = [
        TransferGroupedCreate(
            source="node-x",
            satellite_id="sat-x",
            interval_start=now + timedelta(minutes=i),
            interval_end=interval_end + timedelta(minutes=i),
            size_class="1K",
        )
        for i in range(batch_size)
    ]

    async with database.SessionFactory() as session:
        repo = TransferGroupedRepository(session)
        created = await repo.create_many(entries)
        ids = [row.id for row in created]

    # Should not raise sqlite3.OperationalError: too many SQL variables
    async with database.SessionFactory() as session:
        repo = TransferGroupedRepository(session)
        await repo.delete_many_by_ids(ids)
        await session.commit()

    async with database.SessionFactory() as session:
        result = await session.execute(
            select(func.count())
            .select_from(TransferGrouped)
            .where(TransferGrouped.source == "node-x")
        )
        remaining_count = result.scalar_one()
    assert remaining_count == 0


def test_parse_interval_length_supports_days() -> None:
    one_day = parse_interval_length("1d")
    three_days = parse_interval_length("3d")

    assert one_day == timedelta(days=1)
    assert three_days == timedelta(days=3)


@pytest.mark.asyncio
async def test_transfer_totals_endpoint() -> None:
    app_settings = Settings(sources=[])
    app = create_app(app_settings)
    await database.init_database(app_settings)
    transport = ASGITransport(app=app)

    now = datetime.now(timezone.utc)
    older_start = (now - timedelta(minutes=90)).replace(second=0, microsecond=0)
    older_end = older_start + timedelta(minutes=5)
    recent_start = (now - timedelta(minutes=10)).replace(second=0, microsecond=0)
    recent_end = recent_start + timedelta(minutes=1)

    entries = [
        TransferGroupedCreate(
            source="node-a",
            satellite_id="sat-1",
            interval_start=older_start,
            interval_end=older_end,
            size_class="1K",
            granularity=5,
            size_ul_succ_rep=2048,
            count_ul_succ_rep=2,
        ),
        # size_class='all' counterpart for the granularity=5 row above
        TransferGroupedCreate(
            source="node-a",
            satellite_id="sat-1",
            interval_start=older_start,
            interval_end=older_end,
            size_class="all",
            granularity=5,
            size_ul_succ_rep=2048,
            count_ul_succ_rep=2,
        ),
        TransferGroupedCreate(
            source="node-a",
            satellite_id="sat-1",
            interval_start=recent_start,
            interval_end=recent_end,
            size_class="1K",
            granularity=1,
            size_dl_succ_nor=1024,
            count_dl_succ_nor=1,
        ),
        TransferGroupedCreate(
            source="node-b",
            satellite_id="sat-2",
            interval_start=older_start,
            interval_end=older_end,
            size_class="4K",
            granularity=5,
            size_dl_fail_nor=4096,
            count_dl_fail_nor=4,
        ),
        # size_class='all' counterpart for the granularity=5 row above
        TransferGroupedCreate(
            source="node-b",
            satellite_id="sat-2",
            interval_start=older_start,
            interval_end=older_end,
            size_class="all",
            granularity=5,
            size_dl_fail_nor=4096,
            count_dl_fail_nor=4,
        ),
    ]

    async with database.SessionFactory() as session:
        repository = TransferGroupedRepository(session)
        await repository.create_many(entries)

    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        response = await client.post(
            "/api/transfer-grouped/totals",
            json={"nodes": ["node-a"], "interval": "2h"},
        )

    assert response.status_code == 200
    body = response.json()
    assert body["intervalSeconds"] == 2 * 60 * 60
    totals = body["totals"]
    assert "node-a" in totals
    assert "node-b" not in totals
    node_a = totals["node-a"]
    assert node_a["sizeDlSuccNor"] == 1024
    assert node_a["sizeUlSuccRep"] == 2048
    assert node_a["countDlSuccNor"] == 1
    assert node_a["countUlSuccRep"] == 2


@pytest.mark.asyncio
async def test_relative_upload_totals_share_cutoff_and_match_existing_totals(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app_settings = Settings(sources=[])
    app = create_app(app_settings)
    await database.init_database(app_settings)
    transport = ASGITransport(app=app)
    end = datetime(2026, 1, 30, 12, 0, tzinfo=timezone.utc)

    class FrozenDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return end

    monkeypatch.setattr(transfer_grouped_route, "datetime", FrozenDateTime)

    def grouped(
        interval_start: datetime,
        interval_end: datetime,
        granularity: int,
        size_class: str,
        normal: int,
        repair: int = 0,
    ) -> TransferGroupedCreate:
        return TransferGroupedCreate(
            source="node-a",
            satellite_id="sat-a",
            interval_start=interval_start,
            interval_end=interval_end,
            size_class=size_class,
            granularity=granularity,
            size_ul_succ_nor=normal,
            size_ul_succ_rep=repair,
        )

    grouped_entries = [
        grouped(end - timedelta(hours=23), end - timedelta(hours=22), 60, "all", 100, 10),
        grouped(end - timedelta(hours=23), end - timedelta(hours=22), 60, "1K", 100, 10),
        grouped(end - timedelta(hours=3), end - timedelta(hours=2, minutes=55), 5, "all", 200, 20),
        grouped(end - timedelta(hours=3), end - timedelta(hours=2, minutes=55), 5, "1K", 200, 20),
        grouped(end - timedelta(hours=1, minutes=2), end - timedelta(hours=57), 5, "all", 300, 30),
        grouped(end - timedelta(hours=1, minutes=2), end - timedelta(hours=57), 5, "1K", 300, 30),
        grouped(end - timedelta(minutes=30), end - timedelta(minutes=29), 1, "1K", 400, 40),
        grouped(end - timedelta(minutes=30), end - timedelta(minutes=29), 1, "all", 9_000, 900),
        grouped(
            end - timedelta(hours=1, seconds=30),
            end - timedelta(minutes=59, seconds=30),
            1,
            "1K",
            8_000,
            800,
        ),
    ]
    raw_entries = [
        Transfer(
            source="node-a",
            timestamp=end - timedelta(minutes=2),
            action="UL",
            is_success=True,
            piece_id="piece-normal",
            satellite_id="sat-a",
            is_repair=False,
            size=500,
        ),
        Transfer(
            source="node-a",
            timestamp=end - timedelta(minutes=1),
            action="UL",
            is_success=True,
            piece_id="piece-repair",
            satellite_id="sat-a",
            is_repair=True,
            size=50,
        ),
        Transfer(
            source="node-a",
            timestamp=end,
            action="UL",
            is_success=False,
            piece_id="piece-failed",
            satellite_id="sat-a",
            is_repair=False,
            size=7_000,
        ),
    ]

    async with database.SessionFactory() as session:
        repository = TransferGroupedRepository(session)
        await repository.create_many(grouped_entries)
        session.add_all(raw_entries)
        await session.commit()

    async with database.SessionFactory() as session:
        repository = TransferGroupedRepository(session)
        expected = {
            "1h": await repository.collect_totals_by_source(
                ["node-a"], end - timedelta(hours=1), end
            ),
            "4h": await repository.collect_totals_by_source(
                ["node-a"], end - timedelta(hours=4), end
            ),
            "24h": await repository.collect_totals_by_source(
                ["node-a"], end - timedelta(hours=24), end
            ),
        }

    statement_count = 0

    def count_statement(*_args, **_kwargs):
        nonlocal statement_count
        statement_count += 1

    event.listen(database.engine.sync_engine, "before_cursor_execute", count_statement)
    try:
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            response = await client.post(
                "/api/transfer-grouped/upload-totals",
                json={"nodes": ["node-a", "node-a"]},
            )
    finally:
        event.remove(database.engine.sync_engine, "before_cursor_execute", count_statement)

    assert response.status_code == 200
    assert statement_count == 4
    body = response.json()
    assert body["endTime"] == end.isoformat().replace("+00:00", "Z")
    assert set(body["windows"]) == {"1h", "4h", "24h"}
    for interval, interval_seconds in (("1h", 3600), ("4h", 14_400), ("24h", 86_400)):
        window = body["windows"][interval]
        assert window["intervalSeconds"] == interval_seconds
        assert window["error"] is None
        assert set(window["totals"]) == {"node-a"}
        assert window["totals"]["node-a"] == {
            "sizeUlSuccNor": expected[interval]["node-a"]["size_ul_succ_nor"],
            "sizeUlSuccRep": expected[interval]["node-a"]["size_ul_succ_rep"],
        }


@pytest.mark.asyncio
async def test_relative_upload_totals_preserve_per_window_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app_settings = Settings(sources=[])
    app = create_app(app_settings)
    await database.init_database(app_settings)
    transport = ASGITransport(app=app)
    called_windows: list[int] = []

    async def collect_totals(self, sources, start, end):
        interval_seconds = int((end - start).total_seconds())
        called_windows.append(interval_seconds)
        if interval_seconds == 14_400:
            raise SQLAlchemyError("temporary database failure")
        return {
            "node-a": {
                "size_ul_succ_nor": 100,
                "size_ul_succ_rep": 10,
            }
        }

    async def fail_batched_totals(self, sources, starts, end):
        raise SQLAlchemyError("temporary database failure")

    monkeypatch.setattr(
        TransferGroupedRepository,
        "collect_upload_totals_by_source_for_windows",
        fail_batched_totals,
    )
    monkeypatch.setattr(TransferGroupedRepository, "collect_totals_by_source", collect_totals)

    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        response = await client.post(
            "/api/transfer-grouped/upload-totals",
            json={"nodes": ["node-a"]},
        )

    assert response.status_code == 200
    body = response.json()
    assert called_windows == [3600, 14_400, 86_400]
    assert body["windows"]["1h"]["error"] is None
    assert body["windows"]["1h"]["totals"]["node-a"] == {
        "sizeUlSuccNor": 100,
        "sizeUlSuccRep": 10,
    }
    assert body["windows"]["4h"]["error"] == "Unable to load upload totals"
    assert body["windows"]["4h"]["totals"] == {}
    assert body["windows"]["24h"]["error"] is None
