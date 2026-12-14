from datetime import datetime, timedelta

import pytest

from solaroid.grid import discover_grid_sensor, grid_days, GridHistory, HISTORY_START


def dt(value: str) -> datetime:
    return datetime.fromisoformat(value)


@pytest.mark.parametrize("entities, expected", [
    (["sensor.inverter_grid_availability", "binary_sensor.other"], None),
    (["binary_sensor.deye_grid_availability"], "binary_sensor.deye_grid_availability"),
    (["binary_sensor.deye_grid_availability", "binary_sensor.solis_grid_availability"], None),
])
def test_discovers_only_one_binary_sensor(monkeypatch, caplog, entities, expected):
    monkeypatch.setattr("solaroid.grid.get_entity_ids", lambda: entities)
    assert discover_grid_sensor() == expected
    assert ("multiple binary_sensor" in caplog.text) == (len(entities) == 2 and entities[0].startswith("binary_sensor."))


def test_grid_snapshot_keeps_midnight_continuation_and_uncertain_start_distinct():
    days = grid_days([
        {"last_updated": "2026-12-12T21:15:00Z", "last_changed": "2026-12-12T19:00:00Z", "state": "on"},
        {"last_changed": "2026-12-12T21:59:58Z", "state": "off"},
        {"last_changed": "2026-12-12T22:02:00Z", "state": "unavailable"},
        {"last_changed": "2026-12-12T22:04:00Z", "state": "unknown"},
        {"last_changed": "2026-12-12T22:07:00Z", "state": "off"},
    ], dt("2026-12-12T00:00:00Z"), dt("2026-12-12T23:00:00Z"))

    assert [(day["date"], day["from"], day["until"]) for day in days] == [
        ("2026-12-12", "2026-12-12T21:15:00.000000Z", "2026-12-12T22:00:00.000000Z"),
        ("2026-12-13", "2026-12-12T22:00:00.000000Z", "2026-12-12T23:00:00.000000Z"),
    ]
    assert days[0]["spans"][-1]["confirmedStart"] is True
    assert [span["state"] for span in days[1]["spans"]] == ["off", "unavailable", "off"]
    assert all("confirmedStart" not in span for span in days[1]["spans"])


@pytest.mark.parametrize("start, end, day, hours", [
    ("2026-03-28T22:00:00Z", "2026-03-29T21:00:00Z", "2026-03-29", 23),
    ("2026-10-24T21:00:00Z", "2026-10-25T22:00:00Z", "2026-10-25", 25),
])
def test_splits_on_kyiv_dsts_midnight(start, end, day, hours):
    days = grid_days([{"state": "on", "last_changed": start}], dt(start), dt(end) + timedelta(seconds=1))
    assert len(days) == 2
    assert days[0]["date"] == day
    assert dt(days[0]["until"]) - dt(days[0]["from"]) == timedelta(hours=hours)


def test_catchup_uses_first_real_sample_then_warm_reads_yesterday_and_today(monkeypatch):
    calls = []

    def history(entity, start, end, *, include_initial):
        calls.append((entity, start, end, include_initial))
        return [{"last_changed": "2026-12-10T19:00:00Z", "state": "off"}]

    monkeypatch.setattr("solaroid.grid.get_state_history", history)
    entity = "binary_sensor.fixture_grid_availability"
    now = dt("2026-12-13T15:10:00Z")
    grid = GridHistory(entity)
    initial = grid.snapshot(now)
    assert initial["days"][0]["from"] == "2026-12-10T19:00:00.000000Z"
    assert "confirmedStart" not in initial["days"][0]["spans"][0]
    assert initial["days"][0]["missingPredecessor"] is True
    grid.last_stored_at = now
    warm = grid.snapshot(now + timedelta(minutes=20))
    assert warm["days"][0]["from"] == "2026-12-11T22:00:00.000000Z"
    assert "missingPredecessor" not in warm["days"][0]
    grid.snapshot(now + timedelta(hours=2))
    assert calls == [
        (entity, HISTORY_START, dt("2026-12-13T15:09:00Z"), False),
        (entity, dt("2026-12-11T21:59:59.999999Z"), dt("2026-12-13T15:29:00Z"), True),
        (entity, HISTORY_START, dt("2026-12-13T17:09:00Z"), False),
    ]


def test_unavailable_predecessor_outside_window_is_not_missing():
    days = grid_days([
        {"last_changed": "2026-12-12T21:59:59.999999Z", "state": "unavailable"},
        {"last_changed": "2026-12-12T22:00:00Z", "state": "off"},
    ], dt("2026-12-12T22:00:00Z"), dt("2026-12-12T22:20:00Z"))

    assert len(days) == 1 and len(days[0]["spans"]) == 1
    assert "missingPredecessor" not in days[0]
    assert "confirmedStart" not in days[0]["spans"][0]
