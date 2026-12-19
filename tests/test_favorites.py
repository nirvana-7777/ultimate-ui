"""Favorites proxy: validation, forwarding and error mapping."""

from unittest.mock import MagicMock, patch

import pytest

CSRF = {"X-Requested-With": "pytest"}


@pytest.fixture
def backend():
    mock = MagicMock()
    with patch("src.app.get_ultimate_backend_client", return_value=mock):
        yield mock


def test_list_hides_upstream_error_texts(client, backend):
    backend.list_favorites.return_value = {
        "favorites": [{"ContentId": "series_1"}],
        "errors": {"zdf": "http://internal-host failed"},
    }
    res = client.get("/api/favorites")
    assert res.get_json() == {
        "favorites": [{"ContentId": "series_1"}],
        "failed": ["zdf"],
    }


def test_list_survives_a_non_dict_answer(client, backend):
    backend.list_favorites.return_value = None
    assert client.get("/api/favorites").get_json() == {"favorites": [], "failed": []}


def test_add_forwards_only_known_fields(client, backend):
    backend.add_favorite.return_value = {"FavoriteId": "zdf:series_1"}
    res = client.post(
        "/api/favorites/zdf/series_1",
        json={
            "favorite_type": "program",
            "title": "Serie",
            "series_title": "Serie",
            "thumbnail_url": "https://img.example/a.jpg",
            "evil": "x",
        },
        headers=CSRF,
    )
    assert res.status_code == 200
    backend.add_favorite.assert_called_once_with(
        "zdf",
        "series_1",
        {
            "favorite_type": "PROGRAM",
            "title": "Serie",
            "series_title": "Serie",
            "thumbnail_url": "https://img.example/a.jpg",
        },
    )


def test_add_defaults_to_program_and_drops_non_http_thumbnails(client, backend):
    backend.add_favorite.return_value = {}
    client.post(
        "/api/favorites/zdf/series_1",
        json={"thumbnail_url": "javascript:alert(1)"},
        headers=CSRF,
    )
    backend.add_favorite.assert_called_once_with(
        "zdf", "series_1", {"favorite_type": "PROGRAM"}
    )


@pytest.mark.parametrize("favorite_type", ["LIVE", "EVENT", "nonsense"])
def test_add_rejects_other_types(client, backend, favorite_type):
    res = client.post(
        "/api/favorites/zdf/series_1",
        json={"favorite_type": favorite_type},
        headers=CSRF,
    )
    assert res.status_code == 400
    backend.add_favorite.assert_not_called()


def test_add_rejects_ids_with_slash(client, backend):
    res = client.post("/api/favorites/zdf/a%2Fb", json={}, headers=CSRF)
    assert res.status_code in (400, 404)
    backend.add_favorite.assert_not_called()


def test_remove_needs_csrf_header(client, backend):
    res = client.delete("/api/favorites/zdf/series_1")
    assert res.status_code in (400, 403)
    backend.remove_favorite.assert_not_called()


def test_remove_forwards(client, backend):
    res = client.delete("/api/favorites/zdf/series_1", headers=CSRF)
    assert res.status_code == 204
    backend.remove_favorite.assert_called_once_with("zdf", "series_1")
