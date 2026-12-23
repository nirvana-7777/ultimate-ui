from unittest.mock import patch

URL = "/api/proxy/vod/download?provider=zdf&id=video:{}"


def _client(manifest):
    p = patch("src.app.get_ultimate_backend_client")
    mock = p.start()
    mock.return_value.get_vod_manifest.return_value = manifest
    return p


def test_head_ok_for_unencrypted(client):
    p = _client({"ts_stream_url": "http://ts/x.ts", "encrypted": False})
    try:
        assert client.head(URL.format("a")).status_code == 200
    finally:
        p.stop()


def test_drm_refused(client):
    p = _client({"ts_stream_url": "http://ts/x.ts", "encrypted": True})
    try:
        assert client.head(URL.format("b")).status_code == 403
    finally:
        p.stop()


def test_no_ts_proxy(client):
    p = _client({"ts_stream_url": None, "encrypted": False})
    try:
        assert client.head(URL.format("c")).status_code == 503
    finally:
        p.stop()


def test_slash_in_id_refused(client):
    assert client.head("/api/proxy/vod/download?provider=zdf&id=a/b").status_code == 400
