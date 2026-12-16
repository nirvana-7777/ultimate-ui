"""Bookmarks proxy: validation, forwarding and error mapping."""

from unittest.mock import MagicMock, patch

import pytest

from src.api_client import UltimateBackendClient, UpstreamError

CSRF = {"X-Requested-With": "pytest"}


@pytest.fixture
def backend():
    mock = MagicMock()
    with patch("src.app.get_ultimate_backend_client", return_value=mock):
        yield mock


def test_list_hides_upstream_error_texts(client, backend):
    backend.list_bookmarks.return_value = {
        "bookmarks": [{"ContentId": "clip_1"}],
        "errors": {"magenta2": "http://internal-host failed"},
    }
    res = client.get("/api/bookmarks")
    assert res.get_json() == {
        "bookmarks": [{"ContentId": "clip_1"}],
        "failed": ["magenta2"],
    }


def test_save_forwards_vod_position(client, backend):
    res = client.post(
        "/api/bookmarks/magenta2/movie:GN_1",
        json={"position_seconds": 120, "duration_seconds": 3600},
        headers=CSRF,
    )
    assert res.status_code == 204
    backend.save_bookmark.assert_called_once_with(
        "magenta2",
        "movie:GN_1",
        {"content_type": "VOD", "position_seconds": 120, "duration_seconds": 3600},
    )


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"position_seconds": -2},
        {"position_seconds": "5"},
        {"position_seconds": 5, "duration_seconds": 0},
    ],
)
def test_save_rejects_bad_bodies(client, backend, body):
    res = client.post("/api/bookmarks/rtlplus/clip_1", json=body, headers=CSRF)
    assert res.status_code == 400
    backend.save_bookmark.assert_not_called()


def test_delete_needs_csrf_header(client, backend):
    assert client.delete("/api/bookmarks/rtlplus/clip_1").status_code >= 400
    backend.delete_bookmark.assert_not_called()


def test_backend_501_is_passed_through():
    response = MagicMock(status_code=501, content=b"x")
    response.json.return_value = {"error": "Deletion not supported"}
    api = UltimateBackendClient("http://backend")
    with patch.object(api.session, "request", return_value=response):
        with pytest.raises(UpstreamError) as err:
            api.delete_bookmark("magenta2", "movie:GN_1")
    assert err.value.status == 501
