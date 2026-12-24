"""GET /api/vod-link/<provider>/<vod_id>: proxy of the backend's VOD reference lookup."""

from unittest.mock import MagicMock, patch

import pytest

from src.app import UpstreamError


@pytest.fixture
def backend():
    mock = MagicMock()
    with patch("src.app.get_ultimate_backend_client", return_value=mock):
        yield mock


def test_target_is_passed_on(client, backend):
    backend.get_vod_link.return_value = {"provider": "zdf", "content_id": "video:x-100"}
    resp = client.get("/api/vod-link/magenta2/GN_EP1")
    assert resp.get_json() == {
        "target": {"provider": "zdf", "content_id": "video:x-100"}
    }
    backend.get_vod_link.assert_called_once_with("magenta2", "GN_EP1")


def test_404_means_no_vod_and_other_errors_stay_errors(client, backend):
    backend.get_vod_link.side_effect = UpstreamError("backend", "no VOD", 404)
    resp = client.get("/api/vod-link/magenta2/GN_EP1")
    assert (resp.status_code, resp.get_json()) == (200, {"target": None})

    backend.get_vod_link.side_effect = UpstreamError("backend", "broken", 502)
    assert client.get("/api/vod-link/magenta2/GN_EP1").status_code == 502
