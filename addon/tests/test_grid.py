import sqlite3
from contextlib import closing
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from solaroid.config import DtekConfig, NotificationsConfig, SolaroidConfig
from solaroid.grid import GridHistorySync, connect_grid_journal, get_grid_plant, grid_intervals, grid_scope, midnight, phase_present, resolve_grid_sensors, upload_grid_history
from solaroid.grid_store import GridBindingChanged, GridInterval, GridSnapshot, GridStore, grid_timestamp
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


def test_overlapping_losses_count_once_and_unknown_does_not_restore() -> None:
    start = datetime(2026, 12, 10, 12, tzinfo=UTC)

    def sample(minute: int, value: str) -> HistoryState:
        return HistoryState(start + timedelta(minutes=minute), value)

    history = {
        PHASES[0]: [sample(-1, "230"), sample(1, "0"), sample(3, "230")],
        PHASES[1]: [sample(-1, "215"), sample(2, "0"), sample(4, "unavailable"), sample(5, "0"), sample(7, "220")],
        PHASES[2]: [sample(-1, "228")],
    }

    intervals = grid_intervals(PHASES, history, start, start + timedelta(minutes=20), KYIV)
    assert [
        (row.state, int((row.observed_until - row.started_at).total_seconds()), row.starts_at_transition, row.end_kind)
        for row in intervals
    ] == [
        ("up", 60, False, "transition"),
        ("down", 180, True, "gap"),
        ("down", 120, False, "transition"),
        ("up", 780, True, "open"),
    ]


def test_simultaneous_phase_swaps_keep_one_interval() -> None:
    start = datetime(2026, 12, 10, 12, tzinfo=UTC)
    midpoint = start + timedelta(minutes=10)
    end = start + timedelta(minutes=20)
    history = {
        PHASES[0]: [HistoryState(start, "0"), HistoryState(midpoint, "230")],
        PHASES[1]: [HistoryState(start, "230"), HistoryState(midpoint, "0")],
    }
    result = grid_intervals(PHASES, history, start, end, KYIV)
    assert [(row.state, row.started_at, row.observed_until) for row in result] == [("down", start, end)]
    assert not result[0].starts_at_transition


def collector(path: Path, timeline: dict[str, list[HistoryState]], until: datetime, reads=None, *, cfg=None) -> GridHistorySync:
    cfg = cfg or config()
    store = GridStore(path, grid_scope(cfg)).current_journal()
    sync = GridHistorySync(store, KYIV, until, entities=PHASES,
                           read_history=recorder(timeline, reads if reads is not None else []))
    while sync.sync_latest(until):
        pass
    return sync


def restore_at(store: GridStore, start: datetime, stop: datetime, end_kind="transition") -> None:
    batch = store.pending()
    assert batch is not None
    outages = [item for item in batch["intervals"] if item["state"] == "down"]
    assert outages == [{
        "startedAt": grid_timestamp(start), "observedUntil": grid_timestamp(stop),
        "state": "down", "startsAtTransition": True, "endKind": end_kind, "timeZone": KYIV.key,
    }]


def test_offline_collection_survives_restart_and_spans_midnight(tmp_path: Path) -> None:
    path = tmp_path / "grid.sqlite3"
    day = date(2026, 12, 10)
    boundary = midnight(day + ONE_DAY, KYIV)
    start, stop = boundary - timedelta(minutes=2), boundary + timedelta(minutes=3)
    timeline = {entity: [HistoryState(midnight(day, KYIV), "230")] for entity in PHASES}
    timeline[PHASES[0]].extend([HistoryState(start, "0"), HistoryState(stop, "230")])

    collector(path, timeline, boundary - timedelta(minutes=1))
    store = GridStore(path, grid_scope(config()))
    restore_at(store, start, boundary - timedelta(minutes=1), "open")

    def offline(_url, _token, _payload):
        raise RuntimeError("offline")

    with pytest.raises(RuntimeError, match="offline"):
        upload_grid_history(config(), store, "plant", offline)

    cutoff = boundary + timedelta(minutes=4)
    collector(path, timeline, cutoff)
    restored_store = GridStore(path, grid_scope(config()))
    restore_at(restored_store, start, stop)
    assert restored_store.load_checkpoint()["through"] == cutoff.isoformat()

    uploads = []

    def online(_url, _token, payload):
        uploads.append(payload)
        return {"ok": True, "gridRevision": payload["gridHistory"]["revision"]}

    assert upload_grid_history(config(), restored_store, "plant", online)
    assert not upload_grid_history(config(), restored_store, "plant", online)
    assert len(uploads) == 1
    assert uploads[0]["gridHistory"]["plantId"] == "plant"
    # Sync acknowledgement never deletes the local journal.
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("select count(*) from grid_intervals where state = 'down'").fetchone() == (1,)


def test_replay_fills_initially_empty_history_after_restart(tmp_path: Path) -> None:
    path = tmp_path / "grid.sqlite3"
    beginning = datetime(2026, 12, 10, 12, tzinfo=UTC)
    timeline = {entity: [] for entity in PHASES}
    store = GridStore(path, grid_scope(config()))

    collector(path, timeline, beginning + timedelta(minutes=20))
    assert store.pending() is None

    for events in timeline.values():
        events.append(HistoryState(beginning, "230"))
    start, stop = beginning + timedelta(minutes=5), beginning + timedelta(minutes=10)
    timeline[PHASES[0]].extend([HistoryState(start, "0"), HistoryState(stop, "230")])

    collector(path, timeline, beginning + timedelta(minutes=40))
    restore_at(store, start, stop)


def test_late_recorder_change_removes_old_start_instead_of_duplicating_outage(tmp_path: Path) -> None:
    path = tmp_path / "grid.sqlite3"
    beginning = datetime(2026, 12, 10, 12, tzinfo=UTC)
    timeline = {entity: [HistoryState(beginning, "230")] for entity in PHASES}
    previous_start, stop = beginning + timedelta(minutes=15), beginning + timedelta(minutes=20)
    timeline[PHASES[0]].extend([HistoryState(previous_start, "0"), HistoryState(stop, "230")])

    collector(path, timeline, beginning + timedelta(minutes=30))
    store = GridStore(path, grid_scope(config()))
    restore_at(store, previous_start, stop)
    store.acknowledge(store.pending()["revision"])

    start = beginning + timedelta(minutes=5)
    timeline[PHASES[0]].insert(1, HistoryState(start, "0"))
    collector(path, timeline, beginning + timedelta(minutes=40))

    restore_at(store, start, stop)
    assert store.pending()["removedStarts"] == [grid_timestamp(previous_start)]


def test_recent_purge_keeps_saved_coverage_without_extrapolation(tmp_path: Path) -> None:
    path = tmp_path / "grid.sqlite3"
    start = datetime(2026, 12, 10, 12, tzinfo=UTC)
    at = lambda minutes: start + timedelta(minutes=minutes)
    timeline = {entity: [HistoryState(start, "230")] for entity in PHASES}
    timeline[PHASES[0]].extend([HistoryState(at(30), "0"), HistoryState(at(40), "230")])

    collector(path, timeline, at(70))
    for events in timeline.values():
        events.clear()
    collector(path, timeline, at(90))

    store = GridStore(path, grid_scope(config()))
    restore_at(store, at(30), at(40))
    batch = store.pending()
    assert max(row["observedUntil"] for row in batch["intervals"]) == grid_timestamp(at(70))
    assert batch["intervals"][-1]["endKind"] == "gap"


def test_upload_ack_only_clears_snapshot_while_collector_keeps_working(tmp_path: Path) -> None:
    path = tmp_path / "grid.sqlite3"
    start = datetime(2026, 12, 10, 12, tzinfo=UTC)
    timeline = {entity: [HistoryState(start, "230")] for entity in PHASES}
    collector(path, timeline, start + timedelta(minutes=20))
    store = GridStore(path, grid_scope(config()))

    def post(_url, _token, payload):
        collector(path, timeline, start + timedelta(minutes=40))
        return {"ok": True, "gridRevision": payload["gridHistory"]["revision"]}

    assert upload_grid_history(config(), store, "plant", post)
    pending = store.pending()
    assert pending is not None
    assert pending["intervals"][0]["observedUntil"] == grid_timestamp(start + timedelta(minutes=40))

    with pytest.raises(RuntimeError, match="not acknowledged"):
        upload_grid_history(config(), store, "plant", lambda *_: {"ok": True})
    assert store.pending() == pending


def test_backfill_reaches_older_retained_history_and_joins_day_windows(tmp_path: Path) -> None:
    path = tmp_path / "grid.sqlite3"
    oldest = date(2026, 6, 1)
    today = oldest + timedelta(days=48)
    oldest_reading = midnight(oldest, KYIV) + timedelta(hours=12)
    boundary = midnight(oldest + ONE_DAY, KYIV)
    start, stop = boundary - timedelta(minutes=2), boundary + timedelta(minutes=3)
    reads: list[datetime] = []
    timeline = {entity: [HistoryState(oldest_reading, "230")] for entity in PHASES}
    timeline[PHASES[0]].extend([HistoryState(start, "0"), HistoryState(stop, "230")])

    until = midnight(today, KYIV) + timedelta(hours=2)
    sync = collector(path, timeline, until)
    assert sync.sync_backfill()
    restarted = collector(path, timeline, until, reads)
    while restarted.sync_backfill():
        pass

    assert reads[-2:] == [midnight(oldest, KYIV), midnight(oldest - ONE_DAY, KYIV)]
    store = GridStore(path, grid_scope(config()))
    remote = {}

    def upload(_url, _token, payload):
        patch = payload["gridHistory"]
        for key in patch["removedStarts"]:
            remote.pop(key, None)
        remote.update((row["startedAt"], row) for row in patch["intervals"])
        return {"ok": True, "gridRevision": patch["revision"]}

    while upload_grid_history(config(), store, "plant", upload):
        pass
    outages = [row for row in remote.values() if row["state"] == "down"]
    assert [(row["startedAt"], row["observedUntil"], row["startsAtTransition"], row["endKind"]) for row in outages] == [
        (grid_timestamp(start), grid_timestamp(stop), True, "transition"),
    ]
    assert store.load_checkpoint()["backfill_before"] is None


def test_token_rotation_keeps_old_outage_start_and_pending_patches_after_purge(tmp_path: Path) -> None:
    path = tmp_path / "grid.sqlite3"
    original = config()
    rotated = replace(original, token="rotated")
    start = datetime(2026, 12, 10, 12, tzinfo=UTC)
    outage_start = start + timedelta(minutes=5)
    stop = start + timedelta(hours=2, minutes=30)
    timeline = {entity: [HistoryState(start, "230")] for entity in PHASES}
    timeline[PHASES[0]].append(HistoryState(outage_start, "0"))

    legacy = collector(path, timeline, start + timedelta(hours=2), cfg=original).store
    first_batch = legacy.pending()
    bound = legacy.bind_plant(grid_scope(original, "plant"), GridSnapshot(0, ()))
    assert bound.pending() == first_batch
    remote = {}
    posted_tokens = []

    def post(_url, token, body):
        patch = body["gridHistory"]
        assert patch["plantId"] == "plant"
        posted_tokens.append(token)
        for key in patch["removedStarts"]:
            remote.pop(key, None)
        remote.update((row["startedAt"], row) for row in patch["intervals"])
        rows = [remote[key] for key in sorted(remote)]
        assert all(left["observedUntil"] <= right["startedAt"] for left, right in zip(rows, rows[1:]))
        return {"ok": True, "gridRevision": patch["revision"]}

    assert upload_grid_history(original, bound, "plant", post)
    collector(path, timeline, start + timedelta(hours=2, minutes=15), cfg=original)
    before_rotation = bound.pending()
    assert before_rotation is not None and before_rotation["revision"] > first_batch["revision"]

    # Recorder retains the current down reading but has purged the original transition.
    oldest = start + timedelta(hours=1, minutes=30)
    timeline = {entity: [HistoryState(oldest, "230")] for entity in PHASES}
    timeline[PHASES[0]] = [HistoryState(oldest, "0"), HistoryState(stop, "230")]
    # HA keeps collecting even before the new credential can be verified online.
    offline = collector(path, timeline, stop + timedelta(minutes=5), cfg=rotated)
    assert offline.store.scope == grid_scope(rotated)
    assert offline.store.scope != bound.scope
    assert bound.pending() == before_rotation

    resolved = offline.store.bind_plant(grid_scope(rotated, "plant"))
    assert resolved.scope == bound.scope == offline.store.current_scope()
    assert resolved.pending()["revision"] > before_rotation["revision"]
    restore_at(resolved, outage_start, stop)
    assert upload_grid_history(rotated, resolved, "plant", post)
    assert posted_tokens == [original.token, rotated.token]
    assert [row["startedAt"] for row in remote.values() if row["state"] == "down"] == [grid_timestamp(outage_start)]
    assert resolved.pending() is None
    assert offline.store.pending() is None
    assert resolved.load_checkpoint()["through"] == (stop + timedelta(minutes=5)).isoformat()


def test_new_credential_stages_history_without_changing_previous_plant(tmp_path: Path) -> None:
    path = tmp_path / "grid.sqlite3"
    cfg = config()
    start = datetime(2026, 12, 10, 12, tzinfo=UTC)
    timeline = {entity: [HistoryState(start, "230")] for entity in PHASES}
    legacy = collector(path, timeline, start + timedelta(minutes=20), cfg=cfg).store
    first = legacy.bind_plant(grid_scope(cfg, "plant"), GridSnapshot(0, ()))
    pending = first.pending()
    checkpoint = first.load_checkpoint()
    other = replace(cfg, token="other")
    next_day = start + ONE_DAY
    timeline = {entity: [HistoryState(next_day, "230")] for entity in PHASES}
    staged = collector(path, timeline, next_day + timedelta(minutes=20), cfg=other).store

    assert staged.scope != first.scope
    assert first.pending() == pending
    assert first.load_checkpoint() == checkpoint
    other_pending = staged.pending()
    second = staged.bind_plant(grid_scope(other, "other"), GridSnapshot(0, ()))

    assert second.scope != first.scope
    assert second.scope == staged.current_scope()
    assert second.pending() == other_pending
    assert first.pending() == pending
    assert first.load_checkpoint() == checkpoint
    assert legacy.current_scope() == first.scope


def test_collector_cannot_write_to_staging_after_binding(tmp_path: Path) -> None:
    cfg = config()
    path = tmp_path / "grid.sqlite3"
    start = datetime(2026, 12, 10, 12, tzinfo=UTC)
    timeline = {entity: [HistoryState(start, "230")] for entity in PHASES}
    staged = collector(path, timeline, start + timedelta(minutes=20), cfg=cfg)
    bound = staged.store.bind_plant(grid_scope(cfg, "plant"), GridSnapshot(0, ()))
    before = bound.pending()

    with pytest.raises(GridBindingChanged):
        staged.sync_latest(start + timedelta(minutes=40))

    assert staged.store.pending() is None
    assert bound.pending() == before
    resumed = collector(path, timeline, start + timedelta(minutes=40), cfg=cfg)
    assert resumed.store.scope == bound.scope
    assert resumed.store.pending()["revision"] > before["revision"]


def test_grid_target_uses_ingest_auth_without_downloading_dashboard(monkeypatch) -> None:
    cfg = config()

    class Response:
        status_code = 200

        def raise_for_status(self):
            pass

        def json(self):
            return {"ok": True, "plantId": "plant"}

    def get(url, **kwargs):
        assert url == cfg.url
        assert kwargs == {
            "params": {"gridTarget": "1"}, "headers": {"Authorization": f"Bearer {cfg.token}"},
            "timeout": 15, "allow_redirects": False,
        }
        return Response()

    monkeypatch.setattr("solaroid.grid.requests.get", get)
    assert get_grid_plant(cfg) == "plant"


def test_reinstall_recovers_old_remote_start_and_revisions_before_upload(tmp_path: Path, monkeypatch) -> None:
    cfg = config()
    path = tmp_path / "fresh-grid.sqlite3"
    retained = datetime(2026, 12, 10, 22, 5, tzinfo=UTC)
    old_start = retained - timedelta(minutes=55) + timedelta(microseconds=123456)
    old_end = retained + timedelta(minutes=10)
    restored_at = retained + timedelta(hours=1)
    revision = 2_000_000_000_000_000
    old_outage = GridInterval(old_start, old_end, "down", True, "open", KYIV.key)
    earlier = GridInterval(old_start - timedelta(hours=2), old_start - timedelta(hours=1), "up", False, "gap", KYIV.key)
    timeline = {phase: [HistoryState(retained, "230")] for phase in PHASES}
    timeline[PHASES[0]] = [HistoryState(retained, "0"), HistoryState(restored_at, "230")]
    staged = collector(path, timeline, restored_at + timedelta(minutes=5)).store
    assert staged.pending()["intervals"][0]["startedAt"] == grid_timestamp(retained)
    requests = []

    class Response:
        status_code = 200

        def __init__(self, data):
            self.data = data

        def raise_for_status(self):
            pass

        def json(self):
            return self.data

    def get(url, *, params, headers, **_kwargs):
        assert url == cfg.url
        assert headers["Authorization"] == f"Bearer {cfg.token}"
        requests.append(params)
        data = {"ok": True, "plantId": "plant"}
        if "gridJournal" in params:
            data["gridJournal"] = {
                "revision": revision,
                "intervals": [earlier.payload(), {
                    **old_outage.payload(), "startedAt": old_start.astimezone(KYIV).isoformat(),
                }],
            }
        return Response(data)

    monkeypatch.setattr("solaroid.grid.requests.get", get)
    assert not staged.has_plant_journal(grid_scope(cfg, "plant"))
    plant_id, bound = connect_grid_journal(cfg, staged)
    assert requests == [{"gridTarget": "1"}, {"gridJournal": "1"}]
    assert bound.pending()["revision"] > revision
    restore_at(bound, old_start, restored_at)
    assert all(row["startedAt"] != grid_timestamp(earlier.started_at) for row in bound.pending()["intervals"])
    with closing(sqlite3.connect(path)) as db:
        count = db.execute(
            "select count(*) from grid_intervals where scope = ? and started_at = ?",
            (bound.scope, grid_timestamp(earlier.started_at)),
        ).fetchone()
        assert count == (1,)

    remote = {row["startedAt"]: row for row in (earlier.payload(), old_outage.payload())}

    def post(_url, _token, body):
        patch = body["gridHistory"]
        for key in patch["removedStarts"]:
            remote.pop(key, None)
        remote.update((row["startedAt"], row) for row in patch["intervals"])
        rows = [remote[key] for key in sorted(remote)]
        assert all(left["observedUntil"] <= right["startedAt"] for left, right in zip(rows, rows[1:]))
        return {"ok": True, "gridRevision": patch["revision"]}

    assert upload_grid_history(cfg, bound, plant_id, post)
    assert [key for key, row in remote.items() if row["state"] == "down"] == [grid_timestamp(old_start)]
    connect_grid_journal(cfg, staged)
    assert requests == [{"gridTarget": "1"}, {"gridJournal": "1"}, {"gridTarget": "1"}]


def test_snapshot_unavailable_leaves_staged_data_unbound(tmp_path: Path, monkeypatch) -> None:
    cfg = config()
    cut = datetime(2026, 12, 10, 12, tzinfo=UTC)
    timeline = {phase: [HistoryState(cut, "230")] for phase in PHASES}
    staged = collector(tmp_path / "grid.sqlite3", timeline, cut + timedelta(minutes=10)).store
    pending = staged.pending()
    scope = grid_scope(cfg, "plant")

    def fail(_config, _plant):
        raise RuntimeError("offline")

    monkeypatch.setattr("solaroid.grid.get_grid_plant", lambda _: "plant")
    monkeypatch.setattr("solaroid.grid.get_grid_snapshot", fail)
    with pytest.raises(RuntimeError, match="offline"):
        connect_grid_journal(cfg, staged)
    assert staged.current_scope() == staged.scope
    assert staged.pending() == pending
    assert not staged.has_plant_journal(scope)


def test_restores_before_collection_without_resending_or_backfilling_future_time(tmp_path: Path) -> None:
    cfg = config()
    cut = datetime(2026, 12, 10, 8, tzinfo=UTC)
    started = cut - timedelta(hours=1)
    remote = GridInterval(started, cut, "up", False, "open", KYIV.key)
    store = GridStore(tmp_path / "grid.sqlite3", grid_scope(cfg))
    bound = store.bind_plant(grid_scope(cfg, "plant"), GridSnapshot(100, (remote,)))
    assert bound.pending() is None
    assert bound.load_checkpoint()["through"] == cut.isoformat()
    reads = []

    def read(_entities, start, end):
        reads.append((start, end))
        return {}

    sync = GridHistorySync(bound, KYIV, cut, entities=PHASES, read_history=read)
    assert not sync.sync_backfill()
    assert reads == [(midnight(cut.astimezone(KYIV).date(), KYIV), cut)]
    assert bound.pending() is None
