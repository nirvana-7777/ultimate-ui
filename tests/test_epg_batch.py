from unittest.mock import MagicMock, patch

from src import epg_batch
from src.api_client import UltimateBackendClient, UpstreamError, WebEPGClient


def test_old_webepg_falls_back_to_single_requests():
    client = WebEPGClient("http://webepg")
    client._request = MagicMock(side_effect=UpstreamError("w", "x", 404))
    client.get_channel_programs = MagicMock(return_value=[{"title": "A"}])
    result = epg_batch.from_webepg(client, ["1", "2"], "s", "e")
    assert result == {"1": [{"title": "A"}], "2": [{"title": "A"}]}


def test_backend_grid():
    client = UltimateBackendClient("http://backend")
    client._request = MagicMock(return_value={"grid": {"1": [{"start": 0, "end": 60}]}})
    result = epg_batch.from_backend(client, ["1", "2"], "s", "e", "p")
    assert list(result) == ["1"] and result["1"][0]["id"] == "1_0"


def test_backend_grid_failure_isolates_channels():
    client = UltimateBackendClient("http://backend")

    def request(method, path, params=None):
        if path.endswith("/epg/grid") or "/channels/bad/" in path:
            raise UpstreamError("b", "x")
        return {"programs": []}

    client._request = request
    assert epg_batch.from_backend(client, ["ok", "bad"], "s", "e", "p") == {"ok": []}


def test_route(client):
    with patch("src.app.epg_batch.from_webepg", return_value={"1": []}) as load:
        response = client.get("/api/programs?channel=1&channel=2&start=s&end=e")
    assert response.get_json() == {"success": True, "programs": {"1": []}}
    assert load.call_args.args[1] == ["1", "2"]
    assert client.get("/api/programs?start=s&end=e").status_code == 400
