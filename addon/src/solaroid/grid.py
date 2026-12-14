import logging
from dataclasses import dataclass
from datetime import datetime, time, timedelta, UTC
from typing import Any
from zoneinfo import ZoneInfo

from .ha import get_entity_ids, get_state_history, HomeAssistantError

KYIV = ZoneInfo("Europe/Kyiv")
HISTORY_START = datetime(1970, 1, 1, tzinfo=UTC)


def discover_grid_sensor() -> str | None:
    matches = [
        entity for entity in get_entity_ids()
        if entity.startswith("binary_sensor.") and entity.endswith("_grid_availability")
    ]
    if len(matches) > 1:
        logging.warning("Grid history disabled: multiple binary_sensor.*_grid_availability matches")
    return matches[0] if len(matches) == 1 else None


def timestamp(value: datetime) -> str:
    return value.astimezone(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")


def grid_days(
    history: list[dict[str, Any]], start: datetime, end: datetime,
) -> list[dict[str, Any]]:
    changes: dict[datetime, str] = {}
    for row in history:
        at = datetime.fromisoformat(row.get("last_updated") or row["last_changed"])
        if at.tzinfo is None:
            raise ValueError("Recorder timestamp has no timezone")
        state = row["state"]
        if state not in ("on", "off", "unknown", "unavailable"):
            raise ValueError("Unexpected Recorder state")
        if at < end:
            changes[at.astimezone(UTC)] = state if state in ("on", "off") else "unavailable"

    # An unchanged state (including a Recorder carry-in) is not a new outage.
    events: list[tuple[datetime, str]] = []
    for at, state in sorted(changes.items()):
        if not events or state != events[-1][1]:
            events.append((at, state))

    days: dict[str, dict[str, Any]] = {}
    for index, (at, state) in enumerate(events):
        until = events[index + 1][0] if index + 1 < len(events) else end
        cursor = max(at, start)
        while cursor < until:
            day = cursor.astimezone(KYIV).date()
            midnight = datetime.combine(day + timedelta(days=1), time.min, KYIV).astimezone(UTC)
            stop = min(midnight, until)
            span: dict[str, Any] = {"from": timestamp(cursor), "until": timestamp(stop), "state": state}
            bucket = days.setdefault(day.isoformat(), {"date": day.isoformat(), "from": span["from"], "spans": []})
            if state == "off" and cursor == at:
                if index == 0:
                    bucket["missingPredecessor"] = True
                elif events[index - 1][1] == "on":
                    span["confirmedStart"] = True
            bucket["until"] = span["until"]
            bucket["spans"].append(span)
            cursor = stop

    return list(days.values())


@dataclass
class GridHistory:
    entity_id: str
    last_stored_at: datetime | None = None

    def snapshot(self, now: datetime) -> dict[str, Any] | None:
        end = now - timedelta(minutes=1)
        previous_day = now.astimezone(KYIV).date() - timedelta(days=1)
        backfill = self.last_stored_at is None or now - self.last_stored_at > timedelta(minutes=30)
        start = HISTORY_START if backfill else datetime.combine(previous_day, time.min, KYIV).astimezone(UTC)
        try:
            history = get_state_history(
                self.entity_id,
                start if backfill else start - timedelta(microseconds=1),
                end,
                include_initial=not backfill,
            )
            days = grid_days(history, start, end)
        except (HomeAssistantError, ValueError, KeyError, TypeError):
            logging.warning("Grid history read failed; posting energy only", exc_info=True)
            return None

        return {"recordedAt": timestamp(now), "days": days} if days else None
