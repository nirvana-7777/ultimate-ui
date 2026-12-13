"""/api/local-recordings: allow-listed proxy to ultimate-recording."""

import json
from unittest.mock import patch

import pytest
import requests

from src.api_client import UpstreamError, _upstream_message

CSRF = {"X-Requested-With": "pytest"}
URL = "http://recording:8100"


@pytest.fixture
def configured():
    """recording_service.url is set; everything else falls through to the real config."""
    from src import app as app_module

    real_get = app_module.config.get

    def fake_get(key, *args, **kwargs):
        if key == "recording_service.url":
            return URL
        return real_get(key, *args, **kwargs)

    with patch.object(app_module.config, "get", side_effect=fake_get):
        yield


@pytest.fixture
def rec_client():
    with patch("src.app.get_recording_service_client") as mock:
        yield mock.return_value


def test_not_configured_answers_501(client):
    r = client.get("/api/local-recordings/recordings")
    assert r.status_code == 501
    assert "RECORDING_SERVICE_URL" in json.loads(r.data)["error"]


def test_lists_recordings_and_forwards_query(client, configured, rec_client):
    rec_client.call.return_value = [{"id": "abc", "status": "done"}]
    r = client.get("/api/local-recordings/recordings?status=done")
    assert r.status_code == 200
    assert json.loads(r.data) == [{"id": "abc", "status": "done"}]
    rec_client.call.assert_called_once_with(
        "GET", "/recordings", params={"status": "done"}, json=None
    )


def test_timer_plan_is_forwarded_not_treated_as_id(client, configured, rec_client):
    rec_client.call.return_value = {"mode": "catchup"}
    r = client.get(
        "/api/local-recordings/timers/plan?provider=p&channel_id=c&start=1&end=2"
    )
    assert r.status_code == 200
    args = rec_client.call.call_args
    assert args.args == ("GET", "/timers/plan")
    assert args.kwargs["params"]["channel_id"] == "c"


def test_create_timer_passes_json_body(client, configured, rec_client):
    rec_client.call.return_value = {"id": "t1", "status": "scheduled"}
    body = {"provider": "p", "channel_id": "c", "start": 1, "end": 2, "mode": "auto"}
    r = client.post(
        "/api/local-recordings/timers",
        data=json.dumps(body),
        content_type="application/json",
        headers=CSRF,
    )
    assert r.status_code == 200
    rec_client.call.assert_called_once_with("POST", "/timers", params=None, json=body)


def test_mutating_requests_need_the_csrf_header(client, configured, rec_client):
    r = client.delete("/api/local-recordings/recordings/abc")
    assert r.status_code in (400, 403)
    rec_client.call.assert_not_called()


def test_delete_answers_204(client, configured, rec_client):
    rec_client.call.return_value = None
    r = client.delete("/api/local-recordings/timers/abc123", headers=CSRF)
    assert r.status_code == 204
    rec_client.call.assert_called_once_with(
        "DELETE", "/timers/abc123", params=None, json=None
    )


def test_stop_is_forwarded(client, configured, rec_client):
    rec_client.call.return_value = {"id": "t1"}
    r = client.post("/api/local-recordings/timers/t1/stop", headers=CSRF)
    assert r.status_code == 200
    assert rec_client.call.call_args.args == ("POST", "/timers/t1/stop")


def test_timeshift_session_lifecycle_is_forwarded(client, configured, rec_client):
    rec_client.call.return_value = {"session_id": "s1", "format": "hls"}
    body = {"provider": "p", "channel_id": "c", "paused_at": 1.5, "client_id": "u1"}
    r = client.post(
        "/api/local-recordings/sessions",
        data=json.dumps(body),
        content_type="application/json",
        headers=CSRF,
    )
    assert r.status_code == 200
    rec_client.call.assert_called_with("POST", "/sessions", params=None, json=body)

    r = client.put(
        "/api/local-recordings/sessions/s1/heartbeat",
        data=json.dumps({"client_id": "u1"}),
        content_type="application/json",
        headers=CSRF,
    )
    assert r.status_code == 200
    rec_client.call.assert_called_with(
        "PUT", "/sessions/s1/heartbeat", params=None, json={"client_id": "u1"}
    )

    rec_client.call.return_value = None
    r = client.delete("/api/local-recordings/sessions/s1?client_id=u1", headers=CSRF)
    assert r.status_code == 204
    rec_client.call.assert_called_with(
        "DELETE", "/sessions/s1", params={"client_id": "u1"}, json=None
    )


@pytest.mark.parametrize(
    "method,path,status",
    [
        ("GET", "health", 404),
        ("GET", "timers/a/b/c", 404),
        ("GET", "timers/../recordings", 404),
        ("GET", "recordings/" + "x" * 40, 404),
        ("PUT", "timers/abc", 405),
        ("PUT", "sessions/abc", 405),
        ("GET", "sessions/abc/heartbeat", 405),
        ("GET", "sessions", 405),
        ("GET", "sessions/a/b/c", 404),
        ("POST", "recordings", 405),
    ],
)
def test_everything_else_is_refused(
    client, configured, rec_client, method, path, status
):
    r = client.open(f"/api/local-recordings/{path}", method=method, headers=CSRF)
    assert r.status_code == status
    rec_client.call.assert_not_called()


def test_upstream_errors_reach_the_ui(client, configured, rec_client):
    rec_client.call.side_effect = UpstreamError(
        "Recording service", "Geschützter Stream (Widevine/PlayReady)", 409
    )
    r = client.get("/api/local-recordings/timers/plan?provider=p")
    assert r.status_code == 409
    assert "Widevine" in json.loads(r.data)["error"]


def test_recording_service_error_body_is_readable():
    resp = requests.Response()
    resp.status_code = 409
    resp._content = json.dumps(
        {
            "error": {
                "code": "capture_conflict",
                "message": "Mehr als 2 Sender gleichzeitig",
            }
        }
    ).encode()
    assert _upstream_message(resp) == "Mehr als 2 Sender gleichzeitig"


def test_env_var_configures_the_service(monkeypatch, tmp_path):
    from src.config import Config

    monkeypatch.setenv("RECORDING_SERVICE_URL", URL)
    monkeypatch.setenv("RECORDING_SERVICE_PUBLIC_URL", "http://nas:8100")
    cfg = Config(str(tmp_path / "c.yaml"))
    assert cfg.get("recording_service.url") == URL
    assert cfg.get("recording_service.public_url") == "http://nas:8100"
    assert cfg.get("recording_service.timeout") == 20


def test_spa_bootstrap_carries_public_url(client):
    data = json.loads(client.get("/api/ui-config").data)
    assert set(data["recording_service"]) == {"url", "public_url", "timeout"}
