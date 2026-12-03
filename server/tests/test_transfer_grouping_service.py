from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import OperationalError

from server.src import database
from server.src.config import Settings
from server.src.models import Transfer, TransferGrouped
from server.src.repositories.transfer_grouped import TransferGroupedRepository
from server.src.repositories.transfers import TransferRepository
from server.src.services.transfer_grouping import TransferGroupingService


def transfer(timestamp: datetime, size: int, *, processed: bool = False) -> Transfer:
    return Transfer(
        source="node-a",
        satellite_id="sat-a",
        timestamp=timestamp,
        action="UL",
        is_success=True,
        is_repair=False,
        piece_id="piece",
        size=size,
        is_processed=processed,
    )


@pytest.mark.asyncio
async def test_batch_groups_complete_minutes_and_preserves_totals() -> None:
    settings = Settings(sources=[])
    await database.init_database(settings)
    base = (datetime.now(timezone.utc) - timedelta(minutes=80)).replace(second=0, microsecond=0)
    old_start = base - timedelta(minutes=1)
    recent = datetime.now(timezone.utc) - timedelta(seconds=30)
    async with database.SessionFactory() as session:
        session.add_all(
            [
                transfer(old_start + timedelta(seconds=5), 100, processed=True),
                transfer(base + timedelta(seconds=10), 200),
                transfer(base + timedelta(seconds=59), 300),
                transfer(base + timedelta(minutes=1), 2000),
                transfer(base + timedelta(minutes=60), 400),
                transfer(recent, 500),
                TransferGrouped(
                    source="node-a",
                    satellite_id="sat-a",
                    interval_start=old_start,
                    interval_end=base,
                    granularity=1,
                    size_class="1K",
                    size_ul_succ_nor=100,
                    count_ul_succ_nor=1,
                ),
            ]
        )
        await session.commit()
        grouped = TransferGroupedRepository(session)
        raw = TransferRepository(session)
        service = TransferGroupingService(settings)
        before = await grouped.collect_totals_by_source(
            None, old_start, recent + timedelta(seconds=1)
        )
        await service._process_batch(raw, grouped)
        rows = (
            (await session.execute(select(Transfer).order_by(Transfer.timestamp))).scalars().all()
        )
        assert [row.is_processed for row in rows] == [True, True, True, True, False, False]
        after = await grouped.collect_totals_by_source(
            None, old_start, recent + timedelta(seconds=1)
        )
        assert after == before
        assert after["node-a"]["size_ul_succ_nor"] == 3500
        assert after["node-a"]["count_ul_succ_nor"] == 6

        # The transfer at the previous window's exclusive end is grouped next.
        await service._process_batch(raw, grouped)
        await service._process_batch(raw, grouped)
        rows = (
            (await session.execute(select(Transfer).order_by(Transfer.timestamp))).scalars().all()
        )
        assert [row.is_processed for row in rows] == [True, True, True, True, True, False]
        assert (
            await grouped.collect_totals_by_source(None, old_start, recent + timedelta(seconds=1))
            == before
        )
        groups = (await session.execute(select(TransferGrouped))).scalars().all()
        assert sum(row.count_ul_succ_nor for row in groups) == 5
        assert sum(row.size_ul_succ_nor for row in groups) == 3000
        assert any(
            row.interval_start.replace(tzinfo=timezone.utc) == base + timedelta(minutes=1)
            and row.size_class == "4K"
            for row in groups
        )


@pytest.mark.asyncio
async def test_failed_flush_rolls_back_minute_and_retry_is_exact(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = Settings(sources=[])
    await database.init_database(settings)
    timestamp = datetime.now(timezone.utc) - timedelta(minutes=10)
    async with database.SessionFactory() as session:
        session.add(transfer(timestamp, 512))
        await session.commit()
        service = TransferGroupingService(settings)
        raw = TransferRepository(session)
        grouped = TransferGroupedRepository(session)
        original_flush = session.flush

        async def fail_flush(*args, **kwargs):
            raise OperationalError("injected", {}, Exception("locked"))

        monkeypatch.setattr(session, "flush", fail_flush)
        await service._process_batch(raw, grouped)
        monkeypatch.setattr(session, "flush", original_flush)
        assert await session.scalar(select(func.count()).select_from(TransferGrouped)) == 0
        assert await raw.oldest_pending_timestamp() is not None
        await service._process_batch(raw, grouped)
        await service._process_batch(raw, grouped)
        assert await raw.oldest_pending_timestamp() is None
        groups = (await session.execute(select(TransferGrouped))).scalars().all()
        assert len(groups) == 1
        assert groups[0].count_ul_succ_nor == 1
        assert groups[0].size_ul_succ_nor == 512


@pytest.mark.asyncio
async def test_batch_does_not_regroup_processed_rows_in_same_minute() -> None:
    settings = Settings(sources=[])
    await database.init_database(settings)
    timestamp = (datetime.now(timezone.utc) - timedelta(minutes=10)).replace(
        second=0, microsecond=0
    )
    async with database.SessionFactory() as session:
        session.add_all(
            [
                transfer(timestamp, 200, processed=True),
                transfer(timestamp + timedelta(seconds=1), 300),
            ]
        )
        await session.commit()
        await TransferGroupingService(settings)._process_batch(
            TransferRepository(session), TransferGroupedRepository(session)
        )
        grouped = (await session.execute(select(TransferGrouped))).scalars().all()
        assert len(grouped) == 1
        assert grouped[0].size_ul_succ_nor == 300
        assert grouped[0].count_ul_succ_nor == 1


@pytest.mark.asyncio
async def test_batch_preserves_sources_satellites_and_transfer_categories() -> None:
    settings = Settings(sources=[])
    await database.init_database(settings)
    timestamp = datetime.now(timezone.utc) - timedelta(minutes=10)
    items = [
        transfer(timestamp, 1023),
        transfer(timestamp, 1024),
        transfer(timestamp, 1048576),
        transfer(timestamp, 4096),
    ]
    items[1].source = "node-b"
    items[1].satellite_id = "sat-b"
    items[1].action = "DL"
    items[1].is_repair = True
    items[2].is_success = False
    items[3].source = "node-b"
    items[3].satellite_id = "sat-c"
    items[3].is_success = False
    async with database.SessionFactory() as session:
        session.add_all(items)
        await session.commit()
        grouped = TransferGroupedRepository(session)
        start = timestamp - timedelta(minutes=1)
        end = timestamp + timedelta(minutes=2)
        before = await grouped.collect_totals_by_source(None, start, end)
        await TransferGroupingService(settings)._process_batch(TransferRepository(session), grouped)
        assert await grouped.collect_totals_by_source(None, start, end) == before
        rows = (await session.execute(select(TransferGrouped))).scalars().all()
        by_key = {(row.source, row.satellite_id, row.size_class): row for row in rows}
        assert by_key["node-a", "sat-a", "1K"].size_ul_succ_nor == 1023
        assert by_key["node-b", "sat-b", "4K"].size_dl_succ_rep == 1024
        assert by_key["node-a", "sat-a", "big"].size_ul_fail_nor == 1048576
        assert by_key["node-b", "sat-c", "16K"].size_ul_fail_nor == 4096


@pytest.mark.asyncio
async def test_promotions_sum_size_classes_without_doubling_all_rows() -> None:
    settings = Settings(sources=[])
    await database.init_database(settings)
    now = datetime.now(timezone.utc)
    old_one = (now - timedelta(minutes=130)).replace(second=0, microsecond=0)
    recent_one = (now - timedelta(minutes=40)).replace(second=0, microsecond=0)
    old_five = (now - timedelta(hours=40)).replace(minute=0, second=0, microsecond=0)
    recent_five = (now - timedelta(hours=1)).replace(second=0, microsecond=0)

    def group(start: datetime, granularity: int, size_class: str, amount: int) -> TransferGrouped:
        return TransferGrouped(
            source="node-a",
            satellite_id="sat-a",
            interval_start=start,
            interval_end=start + timedelta(minutes=granularity),
            granularity=granularity,
            size_class=size_class,
            size_ul_succ_nor=amount,
            count_ul_succ_nor=1,
        )

    async with database.SessionFactory() as session:
        session.add_all(
            [
                group(old_one, 1, "1K", 100),
                group(old_one, 1, "4K", 200),
                group(recent_one, 1, "1K", 10),
                group(old_five, 5, "1K", 300),
                group(old_five, 5, "all", 300),
                group(recent_five, 5, "1K", 10),
            ]
        )
        await session.commit()
        service = TransferGroupingService(settings)
        repo = TransferGroupedRepository(session)
        await service._promote_groups(repo, 1, 5, 120, 90)
        promoted_one = (
            (
                await session.execute(
                    select(TransferGrouped).where(
                        TransferGrouped.granularity == 5,
                        TransferGrouped.interval_start
                        == service._round_down_to_granularity(old_one, 5),
                    )
                )
            )
            .scalars()
            .all()
        )
        assert {row.size_class: row.size_ul_succ_nor for row in promoted_one} == {
            "1K": 100,
            "4K": 200,
            "all": 300,
        }
        await service._promote_groups(repo, 5, 60, 36 * 60, 31 * 60)
        promoted_five = (
            (
                await session.execute(
                    select(TransferGrouped).where(
                        TransferGrouped.granularity == 60,
                        TransferGrouped.interval_start == old_five,
                    )
                )
            )
            .scalars()
            .all()
        )
        assert {row.size_class: row.size_ul_succ_nor for row in promoted_five} == {
            "1K": 300,
            "all": 300,
        }
