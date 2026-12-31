from unittest.mock import MagicMock, patch

import pytest

from src import backend_epg
from src.api_client import UltimateBackendClient, UpstreamError
from src.config import Config, ConfigError


def _client(**kwargs):
    client = UltimateBackendClient("http://backend")
    client._request = MagicMock(**kwargs)
    return client


def test_programs_are_translated():
    entry = {
        "start": 0,
        "end": 60,
        "title": "News",
        "episode_name": "Late",
        "icon": "i.png",
        "cast": ["A"],
        "program_id": "p1",
        "epg_event_id": "e1",
    }
    client = _client(return_value={"programs": [entry]})
    (program,) = backend_epg.get_programs(client, "prov", "c 1", "s", "e")
    assert program["start_time"] == "1970-01-01T00:00:00+00:00"
    assert program["end_time"] == "1970-01-01T00:01:00+00:00"
    assert program["subtitle"] == "Late"
    assert program["icon_url"] == "i.png"
    assert program["actors"] == ["A"]
    assert program["id"] == "c 1_0"
    assert program["epg_event_id"] == "e1"
    assert client._request.call_args.args[1] == "/api/providers/prov/channels/c%201/epg"


def test_outside_window_is_empty_but_other_errors_raise():
    outside = _client(side_effect=UpstreamError("b", "x", 416))
    assert backend_epg.get_programs(outside, "p", "c", "s", "e") == []
    broken = _client(side_effect=UpstreamError("b", "x", 502))
    with pytest.raises(UpstreamError):
        backend_epg.get_programs(broken, "p", "c", "s", "e")


def test_channels_skip_disabled_failing_and_duplicate_ids():
    client = UltimateBackendClient("http://backend")
    client.get_providers = MagicMock(
        return_value={
            "providers": [
                {"name": "a"},
                {"name": "off", "enabled": False},
                {"name": "broken"},
                {"name": "b"},
            ]
        }
    )

    def channels(name):
        if name == "broken":
            raise UpstreamError("b", "x")
        assert name != "off"
        return {"channels": [{"Id": "1", "Name": f"One {name}"}]}

    client.get_provider_channels = channels
    result = backend_epg.get_channels(client)
    assert [(c["id"], c["provider"]) for c in result] == [("1", "a")]


def test_route_uses_backend(client, monkeypatch):
    monkeypatch.setattr("src.app._epg_from_backend", lambda: True)
    with patch("src.app.backend_epg.get_programs", return_value=[]) as get:
        assert client.get("/api/channels/1/programs?provider=a").status_code == 200
    assert get.call_args.args[1:3] == ("a", "1")
    assert client.get("/api/channels/1/programs").status_code == 400


def test_epg_source_env(monkeypatch):
    monkeypatch.setenv("EPG_SOURCE", "Backend")
    assert Config().get("epg.source") == "backend"
    monkeypatch.setenv("EPG_SOURCE", "nope")
    with pytest.raises(ConfigError):
        Config()
