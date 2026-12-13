import json
import logging
import time
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time as datetime_time, timedelta
from hashlib import sha256
from itertools import groupby
from math import isfinite
from typing import Any, Callable
from zoneinfo import ZoneInfo

import requests

from .config import SolaroidConfig
from .grid_store import GRID_STORE_PATH, GridBindingChanged, GridInterval, GridSnapshot, GridState, GridStore, GridWindow
from .ha import HistoryState, get_entity_ids, get_state_history, get_time_zone
from .solaroid import post_payload


HISTORY_LAG = timedelta(minutes=1)
HISTORY_REPLAY_WINDOW = timedelta(hours=1)
BACKFILL_BATCH_DAYS = 7
BACKFILL_PAUSE_SECONDS = 2
ONE_DAY = timedelta(days=1)


@dataclass(frozen=True)
class Checkpoint:
    through: datetime
    settled_through: datetime
    backfill_before: date | None
    recent: dict[str, list[HistoryState]]


def resolve_grid_sensors(available: set[str], configured: tuple[str, ...]) -> tuple[str, ...] | None:
    if configured:
        return configured if available.issuperset(configured) else None

    groups = []
    for entity in available:
        if not entity.startswith("sensor.") or not (
            entity == "sensor.grid_l1_voltage" or entity.endswith("_grid_l1_voltage")
        ):
            continue
        prefix = entity.removesuffix("grid_l1_voltage")
        phases = tuple(f"{prefix}grid_l{phase}_voltage" for phase in (1, 2, 3))
        if available.issuperset(phases):
            groups.append(phases)
    return groups[0] if len(groups) == 1 else None


def midnight(day: date, zone: ZoneInfo) -> datetime:
    return datetime.combine(day, datetime_time.min, tzinfo=zone).astimezone(UTC)


def phase_present(state: str | None) -> bool | None:
    if not isinstance(state, str):
        return None
    try:
        voltage = float(state.replace(",", "."))
    except ValueError:
        return None
    return voltage > 0 if isfinite(voltage) and voltage >= 0 else None


def utc_timestamp(value: str) -> datetime:
    timestamp = datetime.fromisoformat(value)
    if timestamp.tzinfo is None:
        raise ValueError("Checkpoint timestamp has no time zone")
    return timestamp.astimezone(UTC)


def reconcile_history(
    recent: dict[str, list[HistoryState]], history: dict[str, list[HistoryState]], through: datetime,
) -> dict[str, list[HistoryState]]:
    reconciled = {}
    for entity in recent.keys() | history.keys():
        readings = history.get(entity, [])
        first_reading = readings[0].at if readings else None
        keep_until = min(through, first_reading) if first_reading is not None else through
        samples = [sample for sample in recent.get(entity, ()) if sample.at < keep_until]

        # Retain purged overlap, but never extend cached voltage beyond its observed window.
        if samples and samples[-1].state is not None and (first_reading is None or through < first_reading):
            samples.append(HistoryState(through, None))

        for reading in readings:
            present = phase_present(reading.state)
            state = None if present is None else str(int(present))
            if not samples or samples[-1].state != state:
                samples.append(HistoryState(reading.at, state))
        reconciled[entity] = samples
    return reconciled


def trim_history(history: dict[str, list[HistoryState]], start: datetime) -> dict[str, list[HistoryState]]:
    result = {}
    for entity, samples in history.items():
        # Keep one carry-in reading for the next replay window.
        first = next((index for index, sample in enumerate(samples) if sample.at >= start), len(samples))
        result[entity] = samples[max(0, first - 1):]
    return result


def grid_intervals(
    entities: tuple[str, ...], history: dict[str, list[HistoryState]], start: datetime, end: datetime, zone: ZoneInfo,
) -> tuple[GridInterval, ...]:
    phases: dict[str, bool | None] = dict.fromkeys(entities)
    events = sorted(
        ((sample.at, entity, sample.state) for entity in entities for sample in history.get(entity, ())),
        key=lambda event: event[0],
    )
    intervals: list[GridInterval] = []
    current: GridState | None = None
    begin = start
    starts_at_transition = False

    for at, group in groupby(events, key=lambda event: event[0]):
        if at >= end:
            break
        for _, entity, state in group:
            phases[entity] = phase_present(state)
        following = "down" if False in phases.values() else "up" if all(phases.values()) else None
        if following == current:
            continue
        if current is not None and begin < at:
            intervals.append(GridInterval(
                begin, at, current, starts_at_transition, "transition" if following else "gap", zone.key,
            ))
        starts_at_transition = at >= start and current is not None
        begin, current = max(at, start), following

    if current is not None and begin < end:
        intervals.append(GridInterval(begin, end, current, starts_at_transition, "open", zone.key))
    return tuple(intervals)


def grid_scope(config: SolaroidConfig, plant_id: str | None = None) -> str:
    parts = [config.url, config.token] if plant_id is None else [config.url, "plant", plant_id]
    return sha256(json.dumps(parts).encode()).hexdigest()


def _get_grid_metadata(config: SolaroidConfig, query: str) -> dict[str, Any]:
    try:
        response = requests.get(
            config.url,
            params={query: "1"},
            headers={"Authorization": f"Bearer {config.token}"},
            timeout=15,
            allow_redirects=False,
        )
        response.raise_for_status()
        result = response.json()
    except (requests.RequestException, ValueError) as error:
        raise RuntimeError("Grid metadata lookup failed") from error

    if response.status_code != 200 or not isinstance(result, dict) or result.get("ok") is not True:
        raise RuntimeError("Invalid grid metadata response")
    return result


def get_grid_plant(config: SolaroidConfig) -> str:
    plant_id = _get_grid_metadata(config, "gridTarget").get("plantId")
    if not isinstance(plant_id, str) or not plant_id:
        raise RuntimeError("Grid target lookup did not identify an ingest plant")
    return plant_id


def get_grid_snapshot(config: SolaroidConfig, plant_id: str) -> GridSnapshot:
    result = _get_grid_metadata(config, "gridJournal")
    if result.get("plantId") != plant_id:
        raise RuntimeError("Grid journal is not for the verified ingest plant")
    try:
        journal = result["gridJournal"]
        revision, rows = journal["revision"], journal["intervals"]
        if type(revision) is not int or not 0 <= revision < 2**53 or not isinstance(rows, list):
            raise ValueError()
        intervals = tuple(
            GridInterval(
                utc_timestamp(row["startedAt"]), utc_timestamp(row["observedUntil"]),
                row["state"], row["startsAtTransition"], row["endKind"], row["timeZone"],
            )
            for row in rows
        )
        if any(
            interval.started_at >= interval.observed_until
            or interval.state not in ("up", "down")
            or type(interval.starts_at_transition) is not bool
            or interval.end_kind not in ("transition", "gap", "open")
            or not isinstance(interval.time_zone, str)
            or not interval.time_zone
            for interval in intervals
        ) or any(left.observed_until > right.started_at for left, right in zip(intervals, intervals[1:])):
            raise ValueError()
    except (KeyError, TypeError, ValueError) as error:
        raise RuntimeError("Invalid grid journal snapshot") from error
    return GridSnapshot(revision, intervals)


def connect_grid_journal(config: SolaroidConfig, credential: GridStore) -> tuple[str, GridStore]:
    plant_id = get_grid_plant(config)
    scope = grid_scope(config, plant_id)
    snapshot = None if credential.has_plant_journal(scope) else get_grid_snapshot(config, plant_id)
    return plant_id, credential.bind_plant(scope, snapshot)


class GridHistorySync:
    def __init__(
        self,
        store: GridStore,
        zone: ZoneInfo,
        until: datetime,
        *,
        entities: tuple[str, ...],
        read_history: Callable[[tuple[str, ...], datetime, datetime], dict[str, list[HistoryState]]] = get_state_history,
    ) -> None:
        self._zone = zone
        self._entities = entities
        self._read_history = read_history
        self.store = store
        first_day = (until - HISTORY_REPLAY_WINDOW).astimezone(zone).date()
        start = midnight(first_day, zone)
        self._checkpoint = self._load() or Checkpoint(start, start, first_day, {})

    def _load(self) -> Checkpoint | None:
        try:
            state = self.store.load_checkpoint()
            if state is None:
                return None
            through = utc_timestamp(state["through"])
            settled_through = utc_timestamp(state["settled_through"])
            if settled_through > through:
                raise ValueError("Invalid grid history checkpoint")
            before = date.fromisoformat(state["backfill_before"]) if state["backfill_before"] is not None else None
            saved_history = state.get("recent", {})
            if not isinstance(saved_history, dict):
                raise ValueError("Invalid recent grid history")
            recent = {
                entity: [HistoryState(utc_timestamp(at), value) for at, value in samples]
                for entity, samples in saved_history.items()
            }
            if state.get("entities") != list(self._entities) or state.get("time_zone") != self._zone.key:
                return Checkpoint(through, through, before, {})
            return Checkpoint(through, settled_through, before, recent)
        except (KeyError, TypeError, ValueError):
            logging.warning("Invalid grid history checkpoint; reading retained history again")
            return None

    def _commit(
        self, checkpoint: Checkpoint, window: GridWindow | None = None, *, preserve_known: bool = False,
    ) -> None:
        self.store.save({
            "entities": list(self._entities),
            "time_zone": self._zone.key,
            "through": checkpoint.through.isoformat(),
            "settled_through": checkpoint.settled_through.isoformat(),
            "backfill_before": checkpoint.backfill_before.isoformat() if checkpoint.backfill_before else None,
            "recent": {
                entity: [[sample.at.isoformat(), sample.state] for sample in samples]
                for entity, samples in checkpoint.recent.items()
            },
        }, checkpoint.through, window, preserve_known=preserve_known)
        self._checkpoint = checkpoint

    def sync_latest(self, until: datetime) -> bool:
        """Save one window locally, including replay of recent Recorder changes."""
        checkpoint = self._checkpoint
        if checkpoint.through >= until:
            return False

        day = checkpoint.through.astimezone(self._zone).date()
        end = min(until, midnight(day + ONE_DAY, self._zone))
        start = checkpoint.settled_through
        fresh = self._read_history(self._entities, start, end)
        history = reconcile_history(checkpoint.recent, fresh, checkpoint.through)
        settled_through = max(start, end - HISTORY_REPLAY_WINDOW)
        self._commit(
            replace(
                checkpoint,
                through=end,
                settled_through=settled_through,
                recent=trim_history(history, settled_through),
            ),
            GridWindow(start, end, grid_intervals(self._entities, history, start, end, self._zone)),
        )
        return end < until

    def sync_backfill(self) -> bool:
        """Walk backwards with HA's start-of-window states, even on days without changes."""
        checkpoint = self._checkpoint
        before = checkpoint.backfill_before
        if before is None:
            return False

        for _ in range(BACKFILL_BATCH_DAYS):
            day = before - ONE_DAY
            start = midnight(day, self._zone)
            end = min(midnight(before, self._zone), checkpoint.through)
            if start >= end:
                before = day
                continue
            history = self._read_history(self._entities, start, end)
            if not history:
                # No transitions or carry-in states: there are no earlier states left.
                self._commit(replace(checkpoint, backfill_before=None))
                return False
            checkpoint = replace(checkpoint, backfill_before=day)
            self._commit(checkpoint, GridWindow(
                start, end, grid_intervals(self._entities, history, start, end, self._zone),
            ), preserve_known=True)
            before = day
        if self._checkpoint.backfill_before != before:
            self._commit(replace(checkpoint, backfill_before=before))
        return True


def upload_grid_history(
    config: SolaroidConfig, store: GridStore, plant_id: str,
    post: Callable[[str, str, dict[str, Any]], dict[str, Any]] = post_payload,
) -> bool:
    batch = store.pending()
    if batch is None:
        return False
    result = post(config.url, config.token, {"gridHistory": {**batch, "plantId": plant_id}})
    if result.get("ok") is not True or result.get("gridRevision") != batch["revision"]:
        raise RuntimeError("Grid history batch was not acknowledged")
    store.acknowledge(batch["revision"])
    return True


def sync_grid_uploads(config: SolaroidConfig, interval: int) -> None:
    credential = None
    binding = None
    while True:
        try:
            if credential is None:
                credential = GridStore(GRID_STORE_PATH, grid_scope(config))
            if binding is None:
                binding = connect_grid_journal(config, credential)
            plant_id, store = binding
            if not upload_grid_history(config, store, plant_id):
                time.sleep(5)
        except Exception as error:
            logging.warning("Grid history upload deferred: %s", error)
            binding = None
            time.sleep(interval)


def sync_grid_history(config: SolaroidConfig, interval: int) -> None:
    configured = config.gridVoltageSensors
    if configured and (
        len(configured) != 3 or len(set(configured)) != 3
        or not all(entity.startswith("sensor.") for entity in configured)
    ):
        logging.warning("Grid history disabled: configure three distinct voltage sensors")
        return

    credential = None
    sync = None
    waiting_for_sensors = False
    next_live = 0.0

    while True:
        try:
            if credential is None:
                credential = GridStore(GRID_STORE_PATH, grid_scope(config))
            if sync is None or sync.store.scope != credential.current_scope():
                entities = resolve_grid_sensors(get_entity_ids(), configured)
                if entities is None:
                    if not waiting_for_sensors:
                        if configured:
                            logging.info("Grid history waiting for all three configured voltage sensors")
                        else:
                            logging.info("Grid history could not find a unique phase sensor group; set gridVoltageSensors to select one")
                        waiting_for_sensors = True
                    time.sleep(interval)
                    continue
                sync = GridHistorySync(
                    credential.current_journal(), get_time_zone(), datetime.now(UTC) - HISTORY_LAG, entities=entities,
                )
                next_live = 0.0

            if time.monotonic() >= next_live:
                if sync.sync_latest(datetime.now(UTC) - HISTORY_LAG):
                    time.sleep(BACKFILL_PAUSE_SECONDS)
                    continue
                next_live = time.monotonic() + interval

            if sync.sync_backfill():
                time.sleep(BACKFILL_PAUSE_SECONDS)
                continue
            time.sleep(max(0, next_live - time.monotonic()))
        except GridBindingChanged:
            continue
        except Exception as error:
            logging.warning("Grid history sync deferred: %s", error)
            time.sleep(interval)
