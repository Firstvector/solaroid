import json
import logging
import time
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time as datetime_time, timedelta
from hashlib import sha256
from math import isfinite
from pathlib import Path
from typing import Any, Callable, TypedDict
from zoneinfo import ZoneInfo

from .config import SolaroidConfig
from .ha import HistoryState, get_entity_ids, get_state_history, get_time_zone
from .solaroid import post_payload


STATE_PATH = Path("/data/solaroid-grid-history.json")
HISTORY_LAG = timedelta(minutes=1)
HISTORY_REPLAY_WINDOW = timedelta(hours=1)
BACKFILL_BATCH_DAYS = 7
BACKFILL_PAUSE_SECONDS = 2
ONE_DAY = timedelta(days=1)
ONE_MICROSECOND = timedelta(microseconds=1)


class GridDay(TypedDict):
    date: str
    outageSeconds: int
    observedSeconds: int


@dataclass(frozen=True)
class GridDuration:
    outage_us: int = 0
    observed_us: int = 0

    def __add__(self, other: "GridDuration") -> "GridDuration":
        return GridDuration(self.outage_us + other.outage_us, self.observed_us + other.observed_us)

    def row(self, day: date) -> GridDay | None:
        observed = self.observed_us // 1_000_000
        if observed == 0:
            return None
        return {
            "date": day.isoformat(),
            "outageSeconds": self.outage_us // 1_000_000,
            "observedSeconds": observed,
        }


@dataclass(frozen=True)
class Checkpoint:
    through: datetime
    settled_through: datetime
    settled_totals: GridDuration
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


def grid_duration(
    entities: tuple[str, ...], history: dict[str, list[HistoryState]], start: datetime, end: datetime,
) -> GridDuration:
    phases: dict[str, bool | None] = dict.fromkeys(entities)
    events = sorted(
        ((sample.at, entity, sample.state) for entity in entities for sample in history.get(entity, ())),
        key=lambda event: event[0],
    )
    start = start.astimezone(UTC)
    end = end.astimezone(UTC)
    cursor = start
    outage_us = observed_us = 0

    def account_until(until: datetime) -> None:
        nonlocal cursor, outage_us, observed_us
        if until <= cursor:
            return
        elapsed = (until - cursor) // ONE_MICROSECOND
        if False in phases.values():
            outage_us += elapsed
            observed_us += elapsed
        elif all(phases.values()):
            observed_us += elapsed
        cursor = until

    for at, entity, state in events:
        if at >= end:
            break
        account_until(at)
        phases[entity] = phase_present(state)
    account_until(end)
    return GridDuration(outage_us, observed_us)


class GridHistorySync:
    def __init__(
        self,
        config: SolaroidConfig,
        zone: ZoneInfo,
        until: datetime,
        *,
        entities: tuple[str, ...],
        path: Path = STATE_PATH,
        read_history: Callable[[tuple[str, ...], datetime, datetime], dict[str, list[HistoryState]]] = get_state_history,
        post: Callable[[str, str, dict[str, Any]], dict[str, Any]] = post_payload,
    ) -> None:
        self._config = config
        self._zone = zone
        self._entities = entities
        self._path = path
        self._read_history = read_history
        self._post = post
        self._scope = sha256(json.dumps([config.url, config.token, self._entities, zone.key]).encode()).hexdigest()
        first_day = (until - HISTORY_REPLAY_WINDOW).astimezone(zone).date()
        start = midnight(first_day, zone)
        self._checkpoint = self._load() or Checkpoint(start, start, GridDuration(), first_day, {})

    def _load(self) -> Checkpoint | None:
        try:
            state = json.loads(self._path.read_text(encoding="utf-8"))
            if state["scope"] != self._scope:
                return None
            through = utc_timestamp(state["through"])
            settled_through = utc_timestamp(state.get("settled_through", state["through"]))
            outage = state["outage_us"]
            observed = state["observed_us"]
            if settled_through > through or type(outage) is not int or type(observed) is not int or not 0 <= outage <= observed:
                raise ValueError("Invalid grid history checkpoint")
            before = date.fromisoformat(state["backfill_before"]) if state["backfill_before"] is not None else None
            saved_history = state.get("recent", {})
            if not isinstance(saved_history, dict):
                raise ValueError("Invalid recent grid history")
            recent = {
                entity: [HistoryState(utc_timestamp(at), value) for at, value in samples]
                for entity, samples in saved_history.items()
            }
            return Checkpoint(through, settled_through, GridDuration(outage, observed), before, recent)
        except FileNotFoundError:
            return None
        except (KeyError, TypeError, ValueError):
            logging.warning("Invalid grid history checkpoint; reading retained history again")
            return None

    def _commit(self, checkpoint: Checkpoint, rows: list[GridDay]) -> None:
        if rows:
            result = self._post(self._config.url, self._config.token, {"gridDays": rows})
            if result.get("ok") is not True or result.get("gridDaysStored") != len(rows):
                raise RuntimeError("Grid history batch was not acknowledged")

        state = {
            "scope": self._scope,
            "through": checkpoint.through.isoformat(),
            "settled_through": checkpoint.settled_through.isoformat(),
            "outage_us": checkpoint.settled_totals.outage_us,
            "observed_us": checkpoint.settled_totals.observed_us,
            "backfill_before": checkpoint.backfill_before.isoformat() if checkpoint.backfill_before else None,
            "recent": {
                entity: [[sample.at.isoformat(), sample.state] for sample in samples]
                for entity, samples in checkpoint.recent.items()
            },
        }
        temporary = self._path.with_suffix(".tmp")
        temporary.write_text(json.dumps(state), encoding="utf-8")
        temporary.replace(self._path)
        self._checkpoint = checkpoint

    def _daily_rows(
        self, checkpoint: Checkpoint, history: dict[str, list[HistoryState]], end: datetime,
    ) -> dict[date, GridDay]:
        rows = {}
        start = checkpoint.settled_through
        prefix = checkpoint.settled_totals
        while start < end or prefix.observed_us:
            day = start.astimezone(self._zone).date()
            boundary = min(end, midnight(day + ONE_DAY, self._zone))
            totals = prefix + grid_duration(self._entities, history, start, boundary)
            if row := totals.row(day):
                rows[day] = row
            start, prefix = boundary, GridDuration()
        return rows

    def sync_latest(self, until: datetime) -> bool:
        """Advance by at most one local day and reconcile recently published totals."""
        checkpoint = self._checkpoint
        if checkpoint.through >= until:
            return False

        day = checkpoint.through.astimezone(self._zone).date()
        end = min(until, midnight(day + ONE_DAY, self._zone))
        start = checkpoint.settled_through
        fresh = self._read_history(self._entities, start, end)
        history = reconcile_history(checkpoint.recent, fresh, checkpoint.through)
        previous = self._daily_rows(checkpoint, checkpoint.recent, checkpoint.through)
        rows = self._daily_rows(checkpoint, history, end)

        settled_through = max(start, end - HISTORY_REPLAY_WINDOW)
        settled_day = settled_through.astimezone(self._zone).date()
        settled_day_start = midnight(settled_day, self._zone)
        prefix = checkpoint.settled_totals if settled_day_start <= start else GridDuration()
        totals = prefix + grid_duration(self._entities, history, max(start, settled_day_start), settled_through)
        self._commit(
            replace(
                checkpoint,
                through=end,
                settled_through=settled_through,
                settled_totals=totals,
                recent=trim_history(history, settled_through),
            ),
            [row for day, row in rows.items() if row != previous.get(day)],
        )
        return end < until

    def sync_backfill(self) -> bool:
        """Walk backwards with HA's start-of-window states, even on days without changes."""
        checkpoint = self._checkpoint
        before = checkpoint.backfill_before
        if before is None:
            return False

        rows = []
        for _ in range(BACKFILL_BATCH_DAYS):
            day = before - ONE_DAY
            start, end = midnight(day, self._zone), midnight(before, self._zone)
            if start == end:
                before = day
                continue
            history = self._read_history(self._entities, start, end)
            if not history:
                # No transitions or carry-in states: there are no earlier states left.
                before = None
                break
            if row := grid_duration(self._entities, history, start, end).row(day):
                rows.append(row)
            before = day

        self._commit(replace(checkpoint, backfill_before=before), rows)
        return before is not None


def sync_grid_history(config: SolaroidConfig, interval: int) -> None:
    configured = config.gridVoltageSensors
    if configured and (
        len(configured) != 3 or len(set(configured)) != 3
        or not all(entity.startswith("sensor.") for entity in configured)
    ):
        logging.warning("Grid history disabled: configure three distinct voltage sensors")
        return

    sync = None
    waiting_for_sensors = False
    next_live = 0.0

    while True:
        try:
            if sync is None:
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
                sync = GridHistorySync(config, get_time_zone(), datetime.now(UTC) - HISTORY_LAG, entities=entities)

            if time.monotonic() >= next_live:
                if sync.sync_latest(datetime.now(UTC) - HISTORY_LAG):
                    time.sleep(BACKFILL_PAUSE_SECONDS)
                    continue
                next_live = time.monotonic() + interval

            if sync.sync_backfill():
                time.sleep(BACKFILL_PAUSE_SECONDS)
                continue
            time.sleep(max(0, next_live - time.monotonic()))
        except Exception as error:
            logging.warning("Grid history sync deferred: %s", error)
            time.sleep(interval)
