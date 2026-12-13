from datetime import datetime
from os import environ
from typing import Any, Callable, TypeAlias
from urllib.parse import urlencode

from requests import request, Response, utils as requests_utils

CallService: TypeAlias = Callable[[str, dict[str, Any]], None]


class HomeAssistantError(RuntimeError):
    pass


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


def get_entity_ids() -> list[str]:
    try:
        return [row["entity_id"] for row in _ha_request("get", "/states").json()]
    except Exception as error:
        raise HomeAssistantError("Failed to list Home Assistant entities") from error


def get_state_history(
    entity_id: str, start: datetime, end: datetime, *, include_initial: bool,
) -> list[dict[str, Any]]:
    query = {
        "filter_entity_id": entity_id,
        "end_time": end.isoformat(),
        "minimal_response": "1",
        "no_attributes": "1",
        "significant_changes_only": "0",
    }
    if not include_initial:
        query["skip_initial_state"] = "1"

    try:
        start_path = requests_utils.quote(start.isoformat(), safe="")
        histories = _ha_request("get", f"/history/period/{start_path}?{urlencode(query)}").json()
        if not isinstance(histories, list) or len(histories) > 1 or (histories and not isinstance(histories[0], list)):
            raise ValueError("Invalid single-entity history response")
        return histories[0] if histories else []
    except Exception as error:
        raise HomeAssistantError(f"Failed to read Recorder history for {entity_id}") from error


def get_instance_name() -> str:
    try:
        data = _ha_request("get", "/config").json()
        name = data.get("location_name")

        if not isinstance(name, str) or not name.strip():
            raise ValueError("location_name is missing")

        return name.strip()
    except Exception as error:
        raise HomeAssistantError("Failed to read Home Assistant instance name") from error


def call_service(service: str, data: dict[str, Any]) -> None:
    try:
        domain, name = service.split(".", 1)
    except ValueError as error:
        raise HomeAssistantError(f"Invalid service: {service}") from error

    try:
        _ha_request("post",f"/services/{domain}/{name}", data)
    except Exception as error:
        raise HomeAssistantError(f"Failed to call {service}") from error
