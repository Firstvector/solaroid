from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from os import environ
from typing import Any, Callable, TypeAlias
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from requests import request, Response, utils as requests_utils

CallService: TypeAlias = Callable[[str, dict[str, Any]], None]


class HomeAssistantError(RuntimeError):
    pass


@dataclass(frozen=True)
class HistoryState:
    at: datetime
    state: str | None


def _ha_request(method: str, path: str, json: dict | None = None) -> Response:
    response = request(
        method=method,
        url=f"http://supervisor/core/api{path}",
        headers={"Authorization": f"Bearer {environ.get('SUPERVISOR_TOKEN')}"},
        timeout=15,
        json=json,
    )

    response.raise_for_status()
    return response


def _parse_state(data: dict[str, Any]) -> float:
    raw = data.get("state")

    if raw in (None, "", "unknown", "unavailable"):
        raise ValueError(f"Value is '{raw}'")

    try:
        value = float(str(raw).replace(",", "."))
    except ValueError as error:
        raise ValueError(f"Value is not numeric: {raw}") from error

    if value != value or value in (float("inf"), float("-inf")):
        raise ValueError(f"Value is not finite: {raw}")

    return value


def get_entity_state(entity_id: str) -> float:
    try:
        return _parse_state(_ha_request("get", f"/states/{requests_utils.quote(entity_id, safe='')}").json())
    except Exception as error:
        raise HomeAssistantError(f"Failed to read {entity_id}") from error


def get_instance_name() -> str:
    try:
        data = _ha_request("get", "/config").json()
        name = data.get("location_name")

        if not isinstance(name, str) or not name.strip():
            raise ValueError("location_name is missing")

        return name.strip()
    except Exception as error:
        raise HomeAssistantError("Failed to read Home Assistant instance name") from error


def get_time_zone() -> ZoneInfo:
    try:
        return ZoneInfo(_ha_request("get", "/config").json()["time_zone"])
    except Exception as error:
        raise HomeAssistantError("Failed to read Home Assistant time zone") from error


def get_entity_ids() -> set[str]:
    try:
        states = _ha_request("get", "/states").json()
        if not isinstance(states, list):
            raise ValueError("Expected a list of states")
        return {state["entity_id"] for state in states}
    except Exception as error:
        raise HomeAssistantError("Failed to list Home Assistant entities") from error


def get_state_history(
    entity_ids: tuple[str, ...], start: datetime, end: datetime,
) -> dict[str, list[HistoryState]]:
    # HA's query bounds are exclusive. Include a transition exactly at our start.
    start = start - timedelta(milliseconds=1)
    query = urlencode({
        "filter_entity_id": ",".join(entity_ids),
        "end_time": end.isoformat(),
        "minimal_response": "1",
        "no_attributes": "1",
    })

    try:
        path = f"/history/period/{requests_utils.quote(start.isoformat(), safe='')}?{query}"
        data = _ha_request("get", path).json()
        if not isinstance(data, list):
            raise ValueError("Expected a list of entity histories")

        result: dict[str, list[HistoryState]] = {}
        for states in data:
            if not isinstance(states, list):
                raise ValueError("Expected a list of states")
            if not states:
                continue

            entity_id = states[0]["entity_id"]
            if entity_id not in entity_ids or entity_id in result:
                raise ValueError("Unexpected history entity")

            samples = []
            for state in states:
                at = datetime.fromisoformat(state.get("last_updated") or state["last_changed"])
                if at.tzinfo is None:
                    raise ValueError("History timestamp has no time zone")
                samples.append(HistoryState(at.astimezone(UTC), state["state"]))
            result[entity_id] = samples
        return result
    except Exception as error:
        raise HomeAssistantError("Failed to read grid voltage history") from error


def call_service(service: str, data: dict[str, Any]) -> None:
    try:
        domain, name = service.split(".", 1)
    except ValueError as error:
        raise HomeAssistantError(f"Invalid service: {service}") from error

    try:
        _ha_request("post",f"/services/{domain}/{name}", data)
    except Exception as error:
        raise HomeAssistantError(f"Failed to call {service}") from error
