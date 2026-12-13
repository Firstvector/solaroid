import json
import sqlite3
import time
from contextlib import contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from itertools import batched
from pathlib import Path
from typing import Any, Literal
from zoneinfo import ZoneInfo


GRID_STORE_PATH = Path("/data/solaroid-grid-history.sqlite3")
MAX_GRID_CHANGES = 20_000

GridState = Literal["up", "down"]
EndKind = Literal["transition", "gap", "open"]


class GridBindingChanged(RuntimeError):
    """Collection must reload its checkpoint after a credential is bound."""


def grid_timestamp(value: datetime) -> str:
    return value.astimezone(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")


@dataclass(frozen=True)
class GridInterval:
    started_at: datetime
    observed_until: datetime
    state: GridState
    starts_at_transition: bool
    end_kind: EndKind
    time_zone: str

    def payload(self) -> dict[str, Any]:
        return {
            "startedAt": grid_timestamp(self.started_at),
            "observedUntil": grid_timestamp(self.observed_until),
            "state": self.state,
            "startsAtTransition": self.starts_at_transition,
            "endKind": self.end_kind,
            "timeZone": self.time_zone,
        }


@dataclass(frozen=True)
class GridWindow:
    start: datetime
    end: datetime
    intervals: tuple[GridInterval, ...]


@dataclass(frozen=True)
class GridSnapshot:
    revision: int
    intervals: tuple[GridInterval, ...]


def replace_grid_window(
    existing: list[GridInterval], window: GridWindow, through: datetime,
) -> list[GridInterval]:
    fragments = list(window.intervals)
    for interval in existing:
        if interval.started_at < window.start:
            fragments.append(replace(
                interval, observed_until=window.start, end_kind="gap",
            ))
        if interval.observed_until > window.end:
            fragments.append(replace(
                interval, started_at=window.end, starts_at_transition=False,
            ))

    return _join_intervals(fragments, through)


def merge_observed_intervals(
    existing: list[GridInterval], observed: tuple[GridInterval, ...], through: datetime,
) -> list[GridInterval]:
    # Prefer newly observed states, but don't erase saved history where Recorder returned no coverage.
    fragments = list(observed)
    index = 0
    for row in existing:
        start = row.started_at
        while index < len(observed) and observed[index].observed_until <= start:
            index += 1
        while index < len(observed) and observed[index].started_at < row.observed_until:
            incoming = observed[index]
            if start < incoming.started_at:
                fragments.append(replace(
                    row, started_at=start, observed_until=incoming.started_at,
                    starts_at_transition=row.starts_at_transition and start == row.started_at, end_kind="gap",
                ))
            start = incoming.observed_until
            if start >= row.observed_until:
                break
            index += 1
        if start < row.observed_until:
            fragments.append(replace(
                row, started_at=start, starts_at_transition=row.starts_at_transition and start == row.started_at,
            ))
    return _join_intervals(fragments, through)


def _join_intervals(fragments: list[GridInterval], through: datetime) -> list[GridInterval]:
    merged: list[GridInterval] = []
    for interval in sorted(fragments, key=lambda row: row.started_at):
        if merged and merged[-1].observed_until == interval.started_at:
            previous = merged[-1]
            if previous.state == interval.state and previous.time_zone == interval.time_zone:
                merged[-1] = replace(previous, observed_until=interval.observed_until, end_kind=interval.end_kind)
                continue
            if previous.state != interval.state:
                merged[-1] = replace(previous, end_kind="transition")
                interval = replace(interval, starts_at_transition=True)
        merged.append(interval)

    return [
        replace(interval, end_kind="gap")
        if interval.end_kind == "open" and interval.observed_until < through else interval
        for interval in merged
    ]


class GridStore:
    def __init__(self, path: Path, credential_scope: str, *, scope: str | None = None) -> None:
        self._path = path
        self._credential_scope = credential_scope
        self.scope = scope if scope is not None else credential_scope
        path.parent.mkdir(parents=True, exist_ok=True)
        with self._connect() as db:
            db.executescript("""
                create table if not exists grid_checkpoint (
                    scope text primary key,
                    value text not null,
                    revision integer not null
                );
                create table if not exists grid_intervals (
                    scope text not null,
                    started_at text not null,
                    observed_until text not null,
                    state text not null,
                    starts_at_transition integer not null,
                    end_kind text not null,
                    time_zone text not null,
                    primary key (scope, started_at)
                );
                create table if not exists grid_outbox (
                    scope text not null,
                    revision integer not null,
                    payload text not null,
                    primary key (scope, revision)
                );
                create table if not exists grid_credentials (
                    credential_scope text primary key,
                    journal_scope text not null
                );
            """)

    @contextmanager
    def _connect(self):
        db = sqlite3.connect(self._path)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def _with_scope(self, scope: str) -> "GridStore":
        return self if scope == self.scope else GridStore(self._path, self._credential_scope, scope=scope)

    def current_scope(self) -> str:
        with self._connect() as db:
            return self._selected_scope(db)

    def current_journal(self) -> "GridStore":
        return self._with_scope(self.current_scope())

    def _selected_scope(self, db: sqlite3.Connection) -> str:
        row = db.execute(
            "select journal_scope from grid_credentials where credential_scope = ?", (self._credential_scope,),
        ).fetchone()
        return row["journal_scope"] if row else self._credential_scope

    def has_plant_journal(self, plant_scope: str) -> bool:
        with self._connect() as db:
            return self._read_checkpoint(db, plant_scope) is not None

    def bind_plant(self, plant_scope: str, snapshot: GridSnapshot | None = None) -> "GridStore":
        with self._connect() as db:
            db.execute("begin immediate")
            verified = self._read_checkpoint(db, plant_scope)
            staged = (
                self._read_checkpoint(db, self._credential_scope)
                if self._selected_scope(db) == self._credential_scope else None
            )
            if verified is None:
                if snapshot is None:
                    raise RuntimeError("Fresh grid journal requires a remote snapshot")
                self._restore_journal(db, plant_scope, staged, snapshot)
            elif staged is not None:
                self._attach_staged_history(db, plant_scope, staged, verified)
            db.execute("""
                insert into grid_credentials (credential_scope, journal_scope) values (?, ?)
                on conflict (credential_scope) do update set journal_scope = excluded.journal_scope
            """, (self._credential_scope, plant_scope))
        return self._with_scope(plant_scope)

    def _restore_journal(
        self, db: sqlite3.Connection, plant_scope: str, staged: sqlite3.Row | None, snapshot: GridSnapshot,
    ) -> None:
        staged_scope = self._credential_scope
        if staged is not None and snapshot.revision == 0 and not snapshot.intervals:
            db.execute("update grid_intervals set scope = ? where scope = ?", (plant_scope, staged_scope))
            db.execute("update grid_outbox set scope = ? where scope = ?", (plant_scope, staged_scope))
            db.execute("update grid_checkpoint set scope = ? where scope = ?", (plant_scope, staged_scope))
            return

        resume = json.loads(staged["value"]) if staged is not None else None
        if snapshot.intervals:
            last = snapshot.intervals[-1]
            remote_end = last.observed_until
            if resume is None or remote_end > datetime.fromisoformat(resume["through"]):
                # No cached phase states from Supabase. Resume after its saved coverage, then backfill.
                local_day = remote_end.astimezone(ZoneInfo(last.time_zone)).date()
                resume = {
                    "through": remote_end.isoformat(),
                    "settled_through": remote_end.isoformat(),
                    "backfill_before": (local_day + timedelta(days=1)).isoformat(),
                    "recent": {},
                }
            else:
                resume["settled_through"] = max(
                    datetime.fromisoformat(resume["settled_through"]), remote_end,
                ).isoformat()

        remote = list(snapshot.intervals)
        observed = self._read_intervals(db, staged_scope) if staged is not None else []
        merged = merge_observed_intervals(
            remote, tuple(observed), datetime.fromisoformat(resume["through"]),
        ) if resume is not None else remote
        self._write_changes(db, plant_scope, [], merged)
        removed, changed = self._interval_changes(remote, merged)
        revision = max(snapshot.revision, staged["revision"] if staged is not None else 0)
        self._write_checkpoint(db, plant_scope, resume, revision, removed, changed)
        if staged is not None:
            self._clear_staging(db)

    def _attach_staged_history(
        self, db: sqlite3.Connection, plant_scope: str, staged: sqlite3.Row, verified: sqlite3.Row,
    ) -> None:
        checkpoint = json.loads(verified["value"])
        staged_checkpoint = json.loads(staged["value"])
        staged_through = datetime.fromisoformat(staged_checkpoint["through"])
        resume = staged_checkpoint
        if checkpoint is not None:
            verified_through = datetime.fromisoformat(checkpoint["through"])
            resume = dict(staged_checkpoint if staged_through > verified_through else checkpoint)
            if staged_through > verified_through:
                resume["settled_through"] = max(
                    verified_through, datetime.fromisoformat(staged_checkpoint["settled_through"]),
                ).isoformat()
            resume["backfill_before"] = max(
                (before for before in (checkpoint["backfill_before"], staged_checkpoint["backfill_before"]) if before),
                default=None,
            )

        existing = self._read_intervals(db, plant_scope)
        observed = self._read_intervals(db, self._credential_scope)
        merged = merge_observed_intervals(existing, tuple(observed), datetime.fromisoformat(resume["through"]))
        removed, changed = self._write_changes(db, plant_scope, existing, merged)
        self._write_checkpoint(db, plant_scope, resume, verified["revision"], removed, changed)
        self._clear_staging(db)

    def _clear_staging(self, db: sqlite3.Connection) -> None:
        staged_scope = self._credential_scope
        db.execute("delete from grid_intervals where scope = ?", (staged_scope,))
        db.execute("delete from grid_outbox where scope = ?", (staged_scope,))
        db.execute("delete from grid_checkpoint where scope = ?", (staged_scope,))

    @staticmethod
    def _read_checkpoint(db: sqlite3.Connection, scope: str) -> sqlite3.Row | None:
        return db.execute(
            "select value, revision from grid_checkpoint where scope = ?", (scope,),
        ).fetchone()

    def load_checkpoint(self) -> dict[str, Any] | None:
        with self._connect() as db:
            row = self._read_checkpoint(db, self.scope)
        return json.loads(row["value"]) if row else None

    def save(
        self, checkpoint: dict[str, Any], through: datetime, window: GridWindow | None = None,
        *, preserve_known: bool = False,
    ) -> None:
        with self._connect() as db:
            db.execute("begin immediate")
            if self._selected_scope(db) != self.scope:
                raise GridBindingChanged()
            previous = self._read_checkpoint(db, self.scope)
            revision = previous["revision"] if previous else 0
            removed, changed = [], []
            if window is not None:
                existing = self._read_intervals(db, self.scope, window)
                after = merge_observed_intervals(existing, window.intervals, through) if preserve_known else (
                    replace_grid_window(existing, window, through)
                )
                removed, changed = self._write_changes(db, self.scope, existing, after)
            self._write_checkpoint(db, self.scope, checkpoint, revision, removed, changed)

    @staticmethod
    def _read_intervals(db: sqlite3.Connection, scope: str, window: GridWindow | None = None) -> list[GridInterval]:
        if window is None:
            rows = db.execute("select * from grid_intervals where scope = ? order by started_at", (scope,))
        else:
            rows = db.execute("""
                select * from grid_intervals where scope = ? and started_at <= ? and observed_until >= ?
                order by started_at
            """, (scope, grid_timestamp(window.end), grid_timestamp(window.start)))
        return [
            GridInterval(
                datetime.fromisoformat(row["started_at"]), datetime.fromisoformat(row["observed_until"]),
                row["state"], bool(row["starts_at_transition"]), row["end_kind"], row["time_zone"],
            )
            for row in rows
        ]

    @staticmethod
    def _interval_changes(existing: list[GridInterval], merged: list[GridInterval]) -> tuple[list[str], list[GridInterval]]:
        before = {grid_timestamp(row.started_at): row for row in existing}
        after = {grid_timestamp(row.started_at): row for row in merged}
        removed = sorted(before.keys() - after.keys())
        changed = [row for key, row in after.items() if row != before.get(key)]
        return removed, changed

    @staticmethod
    def _write_changes(
        db: sqlite3.Connection, scope: str, existing: list[GridInterval], merged: list[GridInterval],
    ) -> tuple[list[str], list[GridInterval]]:
        removed, changed = GridStore._interval_changes(existing, merged)
        db.executemany("delete from grid_intervals where scope = ? and started_at = ?", (
            (scope, key) for key in removed
        ))
        db.executemany("""
            insert into grid_intervals values (?, ?, ?, ?, ?, ?, ?)
            on conflict (scope, started_at) do update set observed_until = excluded.observed_until,
                state = excluded.state, starts_at_transition = excluded.starts_at_transition,
                end_kind = excluded.end_kind, time_zone = excluded.time_zone
        """, (
            (scope, grid_timestamp(row.started_at), grid_timestamp(row.observed_until),
             row.state, row.starts_at_transition, row.end_kind, row.time_zone)
            for row in changed
        ))
        return removed, changed

    def _write_checkpoint(
        self, db: sqlite3.Connection, scope: str, checkpoint: dict[str, Any] | None, revision: int,
        removed: list[str], changed: list[GridInterval],
    ) -> None:
        for removals, additions in self._chunks(removed, [row.payload() for row in changed]):
            revision = max(revision + 1, time.time_ns() // 1000)
            payload = {"removedStarts": removals, "intervals": additions}
            db.execute(
                "insert into grid_outbox (scope, revision, payload) values (?, ?, ?)",
                (scope, revision, json.dumps(payload)),
            )
        db.execute("""
            insert into grid_checkpoint (scope, value, revision) values (?, ?, ?)
            on conflict (scope) do update set value = excluded.value, revision = excluded.revision
        """, (scope, json.dumps(checkpoint), revision))

    @staticmethod
    def _chunks(removed: list[str], changed: list[dict[str, Any]]):
        if len(removed) + len(changed) <= MAX_GRID_CHANGES:
            if removed or changed:
                yield removed, changed
            return

        # A very dense window must remove obsolete spans before inserting the replacements.
        for keys in batched([*removed, *(row["startedAt"] for row in changed)], MAX_GRID_CHANGES):
            yield keys, []
        for intervals in batched(changed, MAX_GRID_CHANGES):
            yield [], intervals

    def pending(self) -> dict[str, Any] | None:
        with self._connect() as db:
            batches = db.execute("""
                select revision, payload from grid_outbox where scope = ? order by revision limit 32
            """, (self.scope,)).fetchall()
        changes = {}
        size = revision = 0
        for batch in batches:
            payload = json.loads(batch["payload"])
            size += len(payload["removedStarts"]) + len(payload["intervals"])
            if size > MAX_GRID_CHANGES:
                break
            for started_at in payload["removedStarts"]:
                changes[started_at] = None
            for row in payload["intervals"]:
                changes[row["startedAt"]] = row
            revision = batch["revision"]
        if not revision:
            return None
        return {
            "revision": revision,
            "removedStarts": [key for key, row in changes.items() if row is None],
            "intervals": [row for row in changes.values() if row is not None],
        }

    def acknowledge(self, revision: int) -> None:
        with self._connect() as db:
            db.execute("delete from grid_outbox where scope = ? and revision <= ?", (self.scope, revision))
