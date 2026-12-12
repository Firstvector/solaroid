from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from solaroid.config import DtekConfig, NotificationsConfig, SolaroidConfig
from solaroid.grid import GridDay, GridHistorySync, grid_duration, midnight, phase_present, resolve_grid_sensors
from solaroid.ha import HistoryState


ONE_DAY = timedelta(days=1)
KYIV = ZoneInfo("Europe/Kyiv")


def phases(prefix: str) -> tuple[str, ...]:
    return tuple(f"sensor.{prefix}grid_l{phase}_voltage" for phase in (1, 2, 3))


PHASES = phases("solar_gateway_")


def config() -> SolaroidConfig:
    return SolaroidConfig(
        api="https://example.test",
        token="test",
        payload={},
        dtek=DtekConfig("dnem", 0, "", "", 60),
        notifications=NotificationsConfig(()),
    )


def recorder(timeline: dict[str, list[HistoryState]], reads: list[datetime]):
    def read(entity_ids: tuple[str, ...], start: datetime, end: datetime) -> dict[str, list[HistoryState]]:
        reads.append(start)
        assert entity_ids == PHASES
        result = {}
        for entity_id in entity_ids:
            events = timeline[entity_id]
            previous = [sample for sample in events if sample.at < start]
            samples = [sample for sample in events if start <= sample.at < end]
            if previous:
                samples.insert(0, HistoryState(start - timedelta(milliseconds=1), previous[-1].state))
            if samples:
                result[entity_id] = samples
        return result
    return read


def row(day: date, outage: int, observed: int) -> GridDay:
    return {"date": day.isoformat(), "outageSeconds": outage, "observedSeconds": observed}


@pytest.mark.parametrize("prefix", ["inverter_", "deye_sun_20k_lp_", ""])
def test_discovery_accepts_one_triplet_regardless_of_prefix(prefix: str) -> None:
    expected = phases(prefix)
    available = {*expected, "sensor.other_grid_l1_voltage", "sensor.grid_import", "sensor.other_load_l1_voltage"}

    assert resolve_grid_sensors(available, ()) == expected


def test_discovery_never_mixes_phases_from_different_groups() -> None:
    available = {PHASES[0], phases("other_")[1], phases("other_")[2]}

    assert resolve_grid_sensors(available, ()) is None


def test_discovery_does_not_guess_between_two_complete_groups() -> None:
    available = {*PHASES, *phases("inverter_")}

    assert resolve_grid_sensors(available, ()) is None


def test_explicit_selection_overrides_discovery_without_falling_back() -> None:
    custom = ("sensor.mains_a", "sensor.mains_b", "sensor.mains_c")

    assert resolve_grid_sensors({*PHASES, *custom}, custom) == custom
    assert resolve_grid_sensors({*PHASES, *custom[:2]}, custom) is None


@pytest.mark.parametrize(("state", "expected"), [
    ("0", False), ("0,00", False), ("7.5", True), ("236", True),
    ("unknown", None), ("unavailable", None), ("-1", None), ("nan", None), ("inf", None), (None, None),
])
def test_phase_present(state: str | None, expected: bool | None) -> None:
    assert phase_present(state) is expected


def test_overlapping_phase_losses_and_unknown_coverage() -> None:
    start = datetime(2026, 12, 10, 12, tzinfo=UTC)

    def sample(minute: int, value: str) -> HistoryState:
        return HistoryState(start + timedelta(minutes=minute), value)

    history = {
        PHASES[0]: [sample(-1, "230"), sample(1, "0"), sample(3, "230")],
        PHASES[1]: [sample(-1, "215"), sample(2, "0"), sample(4, "unavailable"), sample(5, "220")],
        PHASES[2]: [sample(-1, "228")],
    }

    totals = grid_duration(PHASES, history, start, start + timedelta(minutes=20))

    assert totals.row(start.date()) == row(start.date(), 180, 1140)


def test_one_confirmed_loss_counts_when_other_phases_are_unknown() -> None:
    start = datetime(2026, 12, 10, 12, tzinfo=UTC)
    history = {
        PHASES[1]: [
            HistoryState(start + timedelta(seconds=30), "0"),
            HistoryState(start + timedelta(seconds=90), "unknown"),
        ],
        PHASES[2]: [HistoryState(start, "230")],
    }

    assert grid_duration(PHASES, history, start, start + timedelta(hours=1)).row(start.date()) == row(start.date(), 60, 60)
    assert grid_duration(PHASES, {}, start, start + timedelta(hours=1)).row(start.date()) is None


@pytest.mark.parametrize(("day", "seconds"), [(date(2026, 3, 29), 82_800), (date(2026, 10, 25), 90_000)])
def test_dst_day_uses_real_elapsed_seconds(day: date, seconds: int) -> None:
    start, end = midnight(day, KYIV), midnight(day + ONE_DAY, KYIV)
    history = {entity: [HistoryState(start, "0")] for entity in PHASES}

    assert grid_duration(PHASES, history, start, end).row(day) == row(day, seconds, seconds)


def test_restart_resumes_and_splits_outage_at_ha_midnight(tmp_path: Path) -> None:
    day = date(2026, 12, 10)
    start, boundary = midnight(day, KYIV), midnight(day + ONE_DAY, KYIV)
    reads: list[datetime] = []
    posts: list[list[GridDay]] = []
    timeline = {entity: [HistoryState(start, "230")] for entity in PHASES}
    timeline[PHASES[0]].extend([
        HistoryState(boundary - timedelta(minutes=2), "0"),
        HistoryState(boundary + timedelta(minutes=3), "230"),
    ])
    path = tmp_path / "grid.json"
    first_cutoff = boundary - timedelta(minutes=1)
    next_cutoff = boundary + timedelta(minutes=4)

    def post(_url, _token, payload):
        posts.append(payload["gridDays"])
        return {"ok": True, "gridDaysStored": len(posts[-1])}

    def sync(until):
        return GridHistorySync(config(), KYIV, until, entities=PHASES, path=path,
                               read_history=recorder(timeline, reads), post=post)

    assert not sync(first_cutoff).sync_latest(first_cutoff)
    restarted = sync(next_cutoff)
    assert restarted.sync_latest(next_cutoff)
    assert not restarted.sync_latest(next_cutoff)

    assert reads == [start, first_cutoff, boundary]
    assert posts == [[row(day, 60, 86_340)], [row(day, 120, 86_400)], [row(day + ONE_DAY, 180, 240)]]


def test_backfill_reaches_oldest_retained_reading_and_resumes(tmp_path: Path) -> None:
    oldest = date(2026, 6, 1)
    today = oldest + timedelta(days=48)
    oldest_reading = midnight(oldest, KYIV) + timedelta(hours=12)
    unknown_day = oldest + timedelta(days=2)
    reads: list[datetime] = []
    posts: list[GridDay] = []
    timeline = {
        entity: [
            HistoryState(oldest_reading, "230"),
            HistoryState(midnight(unknown_day, KYIV), "unavailable"),
            HistoryState(midnight(unknown_day + ONE_DAY, KYIV), "230"),
        ] for entity in PHASES
    }

    def post(_url, _token, payload):
        posts.extend(payload["gridDays"])
        return {"ok": True, "gridDaysStored": len(payload["gridDays"])}

    def sync():
        return GridHistorySync(config(), KYIV, midnight(today, KYIV), entities=PHASES, path=tmp_path / "grid.json",
                               read_history=recorder(timeline, reads), post=post)

    assert sync().sync_backfill()
    restarted = sync()
    while restarted.sync_backfill():
        pass

    assert reads == [midnight(today - timedelta(days=offset), KYIV) for offset in range(1, 50)]
    assert len(posts) == 47
    assert posts[-1] == row(oldest, 0, 43_200)
    assert not any(item["date"] == unknown_day.isoformat() for item in posts)


@pytest.mark.parametrize("acknowledged", [False, True])
def test_upload_failure_does_not_advance_checkpoint(tmp_path: Path, acknowledged: bool) -> None:
    start = datetime(2026, 12, 10, tzinfo=UTC)
    end = start + timedelta(minutes=20)
    path = tmp_path / "grid.json"
    reads: list[datetime] = []
    posts: list[list[GridDay]] = []
    timeline = {entity: [HistoryState(start, "230")] for entity in PHASES}

    def post(_url, _token, payload):
        posts.append(payload["gridDays"])
        if len(posts) == 1:
            if not acknowledged:
                raise RuntimeError("server unavailable")
            return {"ok": True}
        return {"ok": True, "gridDaysStored": len(posts[-1])}

    sync = GridHistorySync(config(), ZoneInfo("UTC"), end, entities=PHASES, path=path,
                           read_history=recorder(timeline, reads), post=post)

    with pytest.raises(RuntimeError):
        sync.sync_latest(end)
    assert not path.exists()
    assert not sync.sync_latest(end)
    assert reads == [start, start]
    assert posts == [[row(start.date(), 0, 1200)], [row(start.date(), 0, 1200)]]
