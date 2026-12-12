from datetime import UTC, datetime
from types import SimpleNamespace
from urllib.parse import parse_qs, unquote, urlsplit

import pytest

from solaroid import ha
from solaroid.ha import get_instance_name, HomeAssistantError


def test_get_instance_name_reads_and_trims_location_name(monkeypatch: pytest.MonkeyPatch) -> None:
    response = SimpleNamespace(json=lambda: {"location_name": "  Bondas  "})
    monkeypatch.setattr(ha, "_ha_request", lambda method, path: response)

    assert get_instance_name() == "Bondas"


@pytest.mark.parametrize("location_name", [None, "", "   ", 42])
def test_get_instance_name_rejects_missing_or_invalid_name(
    monkeypatch: pytest.MonkeyPatch,
    location_name: object,
) -> None:
    response = SimpleNamespace(json=lambda: {"location_name": location_name})
    monkeypatch.setattr(ha, "_ha_request", lambda method, path: response)

    with pytest.raises(HomeAssistantError, match="Failed to read Home Assistant instance name"):
        get_instance_name()


def test_entity_ids_include_sensors_that_are_currently_unavailable(monkeypatch: pytest.MonkeyPatch) -> None:
    def request(method: str, path: str) -> SimpleNamespace:
        assert (method, path) == ("get", "/states")
        return SimpleNamespace(json=lambda: [
            {"entity_id": "sensor.gateway_grid_l1_voltage", "state": "229"},
            {"entity_id": "sensor.gateway_grid_l2_voltage", "state": "unavailable"},
        ])

    monkeypatch.setattr(ha, "_ha_request", request)

    assert ha.get_entity_ids() == {"sensor.gateway_grid_l1_voltage", "sensor.gateway_grid_l2_voltage"}


def test_history_request_and_minimal_response(monkeypatch: pytest.MonkeyPatch) -> None:
    payload = [[
        {
            "entity_id": "sensor.phase_two",
            "state": "230",
            "last_changed": "2026-12-10T10:53:40+00:00",
            "last_updated": "2026-12-10T11:59:59.999000+00:00",
        },
        {"state": "0", "last_changed": "2026-12-10T12:01:00+00:00"},
        {
            "entity_id": "sensor.phase_two",
            "state": "unavailable",
            "last_changed": "2026-12-10T12:05:00+00:00",
            "last_updated": "2026-12-10T12:05:00+00:00",
        },
    ]]

    def request(method: str, path: str) -> SimpleNamespace:
        url = urlsplit(path)
        assert method == "get"
        assert unquote(url.path) == "/history/period/2026-12-10T11:59:59.999000+00:00"
        assert parse_qs(url.query) == {
            "filter_entity_id": ["sensor.phase_one,sensor.phase_two,sensor.phase_three"],
            "end_time": ["2026-12-10T12:20:00+00:00"],
            "minimal_response": ["1"],
            "no_attributes": ["1"],
        }
        return SimpleNamespace(json=lambda: payload)

    monkeypatch.setattr(ha, "_ha_request", request)

    history = ha.get_state_history(
        ("sensor.phase_one", "sensor.phase_two", "sensor.phase_three"),
        datetime(2026, 12, 10, 12, tzinfo=UTC),
        datetime(2026, 12, 10, 12, 20, tzinfo=UTC),
    )

    assert history == {"sensor.phase_two": [
        ha.HistoryState(datetime(2026, 12, 10, 11, 59, 59, 999_000, tzinfo=UTC), "230"),
        ha.HistoryState(datetime(2026, 12, 10, 12, 1, tzinfo=UTC), "0"),
        ha.HistoryState(datetime(2026, 12, 10, 12, 5, tzinfo=UTC), "unavailable"),
    ]}


def test_history_rejects_missing_timestamps(monkeypatch: pytest.MonkeyPatch) -> None:
    payload = [[{"entity_id": "sensor.phase_one", "state": "0"}]]
    monkeypatch.setattr(ha, "_ha_request", lambda _method, _path: SimpleNamespace(json=lambda: payload))
    with pytest.raises(HomeAssistantError, match="Failed to read grid voltage history"):
        ha.get_state_history(
            ("sensor.phase_one",), datetime(2026, 12, 10, tzinfo=UTC), datetime(2026, 12, 11, tzinfo=UTC),
        )
