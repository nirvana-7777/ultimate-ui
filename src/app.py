"""
Flask application for ultimate-ui.

Serves the React SPA (src/static/dist, built from ultimate-ui-react/) and a
JSON API that proxies WebEPG and the Ultimate Backend, so the browser never
needs CORS access to either of them.

Security model
--------------
* There is NO authentication here. Run the UI on a trusted network or put a
  reverse proxy with auth (see nginx/nginx.conf) in front of it.
* Every state-changing request (POST/PUT/PATCH/DELETE) must carry an
  ``X-Requested-With`` header. Browsers cannot send a custom header
  cross-origin without a CORS preflight, and this app sends no CORS headers,
  so a third-party web page cannot make a visitor's browser change settings
  (CSRF protection).
* Errors returned to the browser never contain upstream hostnames or Python
  exception text; details go to the log.
"""

import hashlib
import logging
import os
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Tuple
from urllib.parse import urlparse

import pytz
import requests
from flask import (
    Flask,
    Response,
    jsonify,
    redirect,
    render_template,
    request,
    stream_with_context,
)
from werkzeug.exceptions import HTTPException

from . import __version__, backend_epg, epg_batch
from .api_client import (
    RecordingServiceClient,
    UltimateBackendClient,
    UpstreamError,
    VodCrawlerClient,
    WebEPGClient,
)
from .config import Config, ConfigError

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
)
logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Configuration + lazily created upstream clients
# ---------------------------------------------------------------------------
config_path = os.getenv("ULTIMATE_UI_CONFIG", "config/config.yaml")
config = Config(config_path)

_clients_lock = threading.Lock()
_webepg_client: Optional[WebEPGClient] = None
_ultimate_backend_client: Optional[UltimateBackendClient] = None
_vod_crawler_client: Optional[VodCrawlerClient] = None
_recording_service_client: Optional[RecordingServiceClient] = None


def _get_config_value(key, default):
    """Safely get config value with fallback."""
    value = config.get(key)
    return value if value is not None else default


def get_webepg_client() -> WebEPGClient:
    """Get or create WebEPG client with lazy initialization."""
    global _webepg_client
    with _clients_lock:
        if _webepg_client is None:
            _webepg_client = WebEPGClient(
                base_url=_get_config_value("webepg.url", "http://localhost:8080"),
                timeout=_get_config_value("webepg.timeout", 10),
            )
        return _webepg_client


def get_ultimate_backend_client() -> UltimateBackendClient:
    """Get or create Ultimate Backend client with lazy initialization."""
    global _ultimate_backend_client
    with _clients_lock:
        if _ultimate_backend_client is None:
            _ultimate_backend_client = UltimateBackendClient(
                base_url=_get_config_value(
                    "ultimate_backend.url", "http://localhost:3000"
                ),
                timeout=_get_config_value("ultimate_backend.timeout", 10),
            )
        return _ultimate_backend_client


def _epg_from_backend() -> bool:
    return str(_get_config_value("epg.source", "webepg")).lower() == "backend"


def _epg_channels():
    if _epg_from_backend():
        return backend_epg.get_channels(get_ultimate_backend_client())
    return get_webepg_client().get_channels()


def get_recording_service_client() -> RecordingServiceClient:
    """Get or create the ultimate-recording client (url must be configured)."""
    global _recording_service_client
    with _clients_lock:
        if _recording_service_client is None:
            _recording_service_client = RecordingServiceClient(
                base_url=_get_config_value("recording_service.url", ""),
                timeout=_get_config_value("recording_service.timeout", 20),
            )
        return _recording_service_client


def get_vod_crawler_client() -> VodCrawlerClient:
    """Get or create VOD crawler client with lazy initialization."""
    global _vod_crawler_client
    with _clients_lock:
        if _vod_crawler_client is None:
            _vod_crawler_client = VodCrawlerClient(
                base_url=_get_config_value("vod_crawler.url", "http://localhost:7888"),
                timeout=_get_config_value("vod_crawler.timeout", 20),
            )
        return _vod_crawler_client


def update_clients():
    """Drop cached clients so the next request uses the new configuration."""
    global _webepg_client, _ultimate_backend_client, _vod_crawler_client
    global _recording_service_client
    with _clients_lock:
        _webepg_client = None
        _ultimate_backend_client = None
        _vod_crawler_client = None
        _recording_service_client = None


app = Flask(__name__, template_folder="templates", static_folder="static")
# No SECRET_KEY: the app uses no sessions or signed cookies.

CSRF_HEADER = "X-Requested-With"
_MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


class ClientError(Exception):
    """The request itself is invalid (answered with a 4xx JSON error)."""

    def __init__(self, message: str, status: int = 400, **extra: Any):
        super().__init__(message)
        self.message = message
        self.status = status
        self.extra = extra


def _err(message: str, http_status: int, **extra: Any):
    body = {"success": False, "error": message, "message": message}
    body.update(extra)
    return jsonify(body), http_status


# ---------------------------------------------------------------------------
# SPA bootstrap data
# ---------------------------------------------------------------------------
# Only what the React UI actually reads. Everything else in config.yaml is NOT
# sent to the browser. Any key added here ships to the browser and must not
# contain secrets.
SPA_CONFIG_KEYS = {
    "webepg": ["url", "timeout"],
    "ultimate_backend": ["url", "public_url", "timeout"],
    "vod_crawler": ["url", "timeout"],
    "recording_service": ["url", "public_url", "timeout"],
    "ui": ["theme", "refresh_interval", "timezone"],
    "player": [
        "default_size",
        "default_bitrate",
        "autoplay",
        "muted",
        "default_volume",
    ],
    "database": ["retention_days"],
    "catchup": ["max_hours"],
}


def _public_spa_config(cfg: dict) -> dict:
    out = {}
    for section, keys in SPA_CONFIG_KEYS.items():
        src = cfg.get(section) or {}
        out[section] = (
            {k: src[k] for k in keys if k in src} if isinstance(src, dict) else {}
        )
    return out


_asset_hash_cache: Dict[str, Tuple[int, str]] = {}


def _asset_version(name: str) -> str:
    """SHA-256 prefix of a built asset, used as ?v= (re-hashed only on change)."""
    path = os.path.join(app.static_folder or "static", "dist", "assets", name)
    try:
        mtime = os.stat(path).st_mtime_ns
        cached = _asset_hash_cache.get(name)
        if cached and cached[0] == mtime:
            return cached[1]
        with open(path, "rb") as f:
            digest = hashlib.sha256(f.read()).hexdigest()[:12]
        _asset_hash_cache[name] = (mtime, digest)
        return digest
    except OSError:
        return "0"


@app.context_processor
def inject_config():
    """Template variables.

    ``config`` / ``current_year`` / ``current_time`` / ``config_path`` are the
    original (pre-SPA) variables; ``spa_config`` and ``asset_v`` are what
    templates/spa.html uses. Only ``spa_config`` is ever sent to the browser.
    """
    cfg = config.to_dict()
    return {
        "config": cfg,
        "current_year": datetime.now().year,
        "current_time": datetime.now().strftime("%a, %d.%m %H:%M"),
        "config_path": config_path,
        "spa_config": _public_spa_config(cfg),
        "asset_v": {
            "js": _asset_version("index.js"),
            "css": _asset_version("index.css"),
        },
    }


# ---------------------------------------------------------------------------
# Jinja filters
# ---------------------------------------------------------------------------
# Unused by templates/spa.html; kept unchanged for existing tests and any custom
# template that still relies on them.
def _parse_iso(value):
    """ISO string (with Z / offset / naive=UTC) or datetime -> aware datetime."""
    if isinstance(value, str):
        if "Z" in value:
            date = datetime.fromisoformat(value.replace("Z", "+00:00"))
        elif "+" in value or "-" in value[10:]:  # has timezone offset
            date = datetime.fromisoformat(value)
        else:
            date = datetime.fromisoformat(value + "+00:00")  # assume UTC
    else:
        date = value
    if date.tzinfo is None:
        date = date.replace(tzinfo=timezone.utc)
    return date


@app.template_filter("format_time")
def format_time(value):
    """Format datetime to HH:MM time string with timezone conversion."""
    if not value:
        return ""

    try:
        ui_timezone = config.get("ui.timezone", "Europe/Berlin")
        local_date = _parse_iso(value).astimezone(pytz.timezone(ui_timezone))
        return local_date.strftime("%H:%M")

    except Exception as e:
        logger.warning(f"Could not format time {value}: {e}")
        # Fallback: try to return just the time part if it's a string
        if isinstance(value, str) and "T" in value:
            try:
                return value.split("T")[1][:5]  # Extract HH:MM from ISO string
            except (IndexError, ValueError, AttributeError) as fallback_error:
                logger.debug(f"Fallback formatting also failed: {fallback_error}")

        # Return a safe representation
        if isinstance(value, str):
            return value[:16]  # Return first 16 chars of string
        elif hasattr(value, "__str__"):
            return str(value)
        else:
            return ""


@app.template_filter("format_datetime")
def format_datetime(value):
    """Format datetime with date and time in local timezone."""
    if not value:
        return ""

    try:
        ui_timezone = config.get("ui.timezone", "Europe/Berlin")
        local_date = _parse_iso(value).astimezone(pytz.timezone(ui_timezone))
        return local_date.strftime("%d.%m.%Y %H:%M")

    except Exception as e:
        logger.warning(f"Could not format datetime {value}: {e}")
        return str(value)


@app.template_filter("truncate")
def truncate_filter(text, length=100):
    """Truncate text to specified length."""
    if not text:
        return ""
    if len(text) <= length:
        return text
    return text[:length] + "..."


@app.template_filter("time_diff")
def time_diff_filter(start, end):
    """Calculate time difference between two datetimes."""
    if not start or not end:
        return "-"
    try:
        if isinstance(start, str):
            start = datetime.fromisoformat(start.replace("Z", "+00:00"))
        if isinstance(end, str):
            end = datetime.fromisoformat(end.replace("Z", "+00:00"))

        diff = end - start
        hours = diff.seconds // 3600
        minutes = (diff.seconds % 3600) // 60
        seconds = diff.seconds % 60

        if hours > 0:
            return f"{hours}h {minutes}m {seconds}s"
        elif minutes > 0:
            return f"{minutes}m {seconds}s"
        else:
            return f"{seconds}s"
    except Exception as e:
        logger.warning(f"Could not calculate time diff: {e}")
        return "-"


# ---------------------------------------------------------------------------
# Request hooks
# ---------------------------------------------------------------------------
@app.before_request
def _before_request():
    if request.path.startswith("/static/"):
        return None

    # Another gunicorn worker may have saved a new config.yaml.
    if config.reload_if_changed():
        update_clients()
        logger.info("config file changed on disk - configuration reloaded")

    if request.method in _MUTATING_METHODS and not request.headers.get(CSRF_HEADER):
        return _err(f"Missing {CSRF_HEADER} header", 403)
    return None


@app.after_request
def _after_request(resp: Response):
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    # Built assets are content-addressed (?v=<hash> / hashed chunk names).
    if request.path.startswith("/static/dist/assets/") and resp.status_code == 200:
        resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    elif request.path.startswith("/api/") or request.path in ("/config", "/health"):
        resp.headers.setdefault("Cache-Control", "no-store")
    return resp


# ---------------------------------------------------------------------------
# Error handlers
# ---------------------------------------------------------------------------
@app.errorhandler(ClientError)
def _handle_client_error(e: ClientError):
    return _err(e.message, e.status, **e.extra)


@app.errorhandler(UpstreamError)
def _handle_upstream_error(e: UpstreamError):
    logger.warning(f"{e.service}: {e.detail}")
    return _err(e.message, e.status)


@app.errorhandler(HTTPException)
def _handle_http_exception(e: HTTPException):
    code = e.code or 500
    if request.path.startswith("/api/") or request.method != "GET":
        return _err(e.name, code)
    if code == 404 and not request.path.startswith("/static/"):
        # Unknown browser URL: hand it to the SPA (its router redirects to /).
        return render_template("spa.html"), 404
    return e.name, code


@app.errorhandler(Exception)
def _handle_unexpected(e: Exception):
    logger.exception(f"Unhandled error on {request.method} {request.path}")
    return _err("Internal server error", 500)


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------
_IDENT_RE = re.compile(r"^(?!\.+$)[A-Za-z0-9._-]+$")  # no "." / ".." only


def _json_body() -> Dict[str, Any]:
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ClientError("Request body must be a JSON object")
    return data


def _int_arg(name: str, default: int, lo: int, hi: int) -> int:
    raw = request.args.get(name)
    if raw is None or raw == "":
        return default
    try:
        value = int(raw)
    except ValueError:
        raise ClientError(f"{name} must be an integer")
    if not lo <= value <= hi:
        raise ClientError(f"{name} must be between {lo} and {hi}")
    return value


def _check_http_url(value: Any, field: str, allow_empty: bool = False) -> str:
    if value is None or (isinstance(value, str) and not value.strip()):
        if allow_empty:
            return ""
        raise ValueError(f"{field} is required")
    if not isinstance(value, str) or len(value) > 2048:
        raise ValueError(f"{field} must be a URL string")
    value = value.strip()
    parsed = urlparse(value)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError(f"{field} must be an http(s) URL")
    if any(c.isspace() for c in value):
        raise ValueError(f"{field} must not contain whitespace")
    return value


def _int_in(lo: int, hi: int):
    def check(value: Any, field: str) -> int:
        if isinstance(value, bool):
            raise ValueError(f"{field} must be an integer")
        try:
            number = int(value)
        except (TypeError, ValueError):
            raise ValueError(f"{field} must be an integer")
        if not lo <= number <= hi:
            raise ValueError(f"{field} must be between {lo} and {hi}")
        return number

    return check


def _choice(*options: str):
    def check(value: Any, field: str) -> str:
        if value not in options:
            raise ValueError(f"{field} must be one of: {', '.join(options)}")
        return value

    return check


def _bool(value: Any, field: str) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str) and value.lower() in ("true", "false"):
        return value.lower() == "true"
    raise ValueError(f"{field} must be true or false")


def _timezone(value: Any, field: str) -> str:
    if not isinstance(value, str) or value not in pytz.all_timezones_set:
        raise ValueError(f"{field} is not a known timezone")
    return value


def _bitrate(value: Any, field: str) -> str:
    value = str(value)
    if value == "auto" or (value.isdigit() and 100_000 <= int(value) <= 100_000_000):
        return value
    raise ValueError(f"{field} must be 'auto' or a bitrate in bit/s")


# payload key -> (config path, validator). Keys that are absent from the
# payload are left untouched (partial updates are fine).
_CONFIG_FIELDS = {
    "webepg_url": ("webepg.url", lambda v, f: _check_http_url(v, f)),
    "webepg_timeout": ("webepg.timeout", _int_in(1, 120)),
    "ultimate_backend_url": (
        "ultimate_backend.url",
        lambda v, f: _check_http_url(v, f),
    ),
    "ultimate_backend_public_url": (
        "ultimate_backend.public_url",
        lambda v, f: _check_http_url(v, f, allow_empty=True),
    ),
    "ultimate_backend_timeout": ("ultimate_backend.timeout", _int_in(1, 120)),
    "recording_service_url": (
        "recording_service.url",
        lambda v, f: _check_http_url(v, f, allow_empty=True),
    ),
    "recording_service_public_url": (
        "recording_service.public_url",
        lambda v, f: _check_http_url(v, f, allow_empty=True),
    ),
    "recording_service_timeout": ("recording_service.timeout", _int_in(1, 120)),
    "vod_crawler_url": ("vod_crawler.url", lambda v, f: _check_http_url(v, f)),
    "vod_crawler_timeout": ("vod_crawler.timeout", _int_in(1, 120)),
    "ui_theme": ("ui.theme", _choice("dark", "light", "auto")),
    "refresh_interval": ("ui.refresh_interval", _int_in(30, 86400)),
    "timezone": ("ui.timezone", _timezone),
    "player_size": ("player.default_size", _choice("small", "medium", "large")),
    "player_bitrate": ("player.default_bitrate", _bitrate),
    "autoplay": ("player.autoplay", _bool),
    "muted": ("player.muted", _bool),
    "default_volume": ("player.default_volume", _int_in(0, 100)),
    "catchup_max_hours": ("catchup.max_hours", _int_in(1, 8760)),
    "retention_days": ("database.retention_days", _int_in(1, 365)),
}


def validate_config_payload(
    data: Dict[str, Any],
) -> Tuple[Dict[str, Any], Dict[str, str]]:
    """Validate the flat settings payload and return (nested_update, errors)."""
    cleaned: Dict[str, Any] = {}
    errors: Dict[str, str] = {}
    for key, (dotted, validator) in _CONFIG_FIELDS.items():
        if key not in data:
            continue
        try:
            value = validator(data[key], key)
        except ValueError as e:
            errors[key] = str(e)
            continue
        section, name = dotted.split(".")
        cleaned.setdefault(section, {})[name] = value
    return cleaned, errors


def _env_override_warnings(submitted: Dict[str, Any]) -> list:
    """Warn when an environment variable beats the value the user just saved."""
    warnings = []
    for dotted, env_name in config.overridden_by_env().items():
        section, name = dotted.split(".")
        if section in submitted and name in submitted[section]:
            if submitted[section][name] != config.get(dotted):
                warnings.append(
                    f"{env_name} is set in the container environment and overrides "
                    f"the saved value for {dotted}; remove it to use the UI setting."
                )
    return warnings


# ---------------------------------------------------------------------------
# Pages (all served by the React SPA)
# ---------------------------------------------------------------------------
@app.route("/", methods=["GET"])
@app.route("/providers", methods=["GET"])
@app.route("/monitoring", methods=["GET"])
@app.route("/mapping", methods=["GET"])
@app.route("/vod", methods=["GET"])
@app.route("/recordings", methods=["GET"])
@app.route("/events", methods=["GET"])
@app.route("/bookmarks", methods=["GET"])
@app.route("/favorites", methods=["GET"])
@app.route("/search", methods=["GET"])
def spa_index():
    return render_template("spa.html")


@app.route("/epg", methods=["GET"])
def legacy_epg_redirect():
    """Old server-rendered EPG page; the SPA shows the EPG at '/'."""
    return redirect("/", code=301)


@app.route("/health")
def health():
    """Simple health check endpoint (does not call upstream services)."""
    return jsonify(
        {"status": "healthy", "service": "ultimate-ui", "version": __version__}
    )


@app.route("/api/ui-config", methods=["GET"])
def ui_config():
    """Public SPA settings as JSON: the data templates/spa.html embeds as
    window.__ULTIMATE_CONFIG__. The Android app has no template and loads them
    here at start (same whitelist, see SPA_CONFIG_KEYS)."""
    return jsonify(_public_spa_config(config.to_dict()))


@app.route("/favicon.ico")
def favicon():
    return "", 204


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
@app.route("/config", methods=["GET", "POST"])
def configuration():
    """GET: SPA page. POST: validate and persist settings (JSON body)."""
    if request.method == "GET":
        return render_template("spa.html")

    data = _json_body()
    cleaned, errors = validate_config_payload(data)
    if errors:
        summary = "Invalid settings: " + "; ".join(errors.values())
        return _err(summary, 400, errors=errors)

    try:
        config.save(cleaned)
    except (OSError, ConfigError) as e:
        logger.error(f"Could not save configuration to {config.path}: {e}")
        return _err(
            "Configuration could not be saved (is the config directory writable "
            "for the container user?)",
            500,
        )
    update_clients()
    return jsonify(
        {
            "success": True,
            "message": "Configuration saved!",
            "warnings": _env_override_warnings(cleaned),
        }
    )


@app.route("/config/reset", methods=["POST"])
def configuration_reset():
    """Overwrite the saved settings with the built-in defaults."""
    try:
        config.reset()
    except (OSError, ConfigError) as e:
        logger.error(f"Could not reset configuration at {config.path}: {e}")
        return _err(
            "Configuration could not be reset (config directory not writable?)", 500
        )
    update_clients()
    return jsonify(
        {
            "success": True,
            "message": "Configuration reset to defaults",
            "warnings": _env_override_warnings(Config.DEFAULT_CONFIG),
        }
    )


# ---------------------------------------------------------------------------
# WebEPG proxy: providers
# ---------------------------------------------------------------------------
@app.route("/api/providers", methods=["GET"])
def api_list_providers():
    return jsonify(get_webepg_client().get_providers())


@app.route("/api/providers/<int:provider_id>", methods=["GET"])
def api_get_provider(provider_id):
    return jsonify(get_webepg_client().get_provider(provider_id))


@app.route("/api/providers", methods=["POST"])
def api_create_provider():
    data = _json_body()
    name = data.get("name")
    if not isinstance(name, str) or not name.strip():
        raise ClientError("name is required")
    try:
        xmltv_url = _check_http_url(data.get("xmltv_url"), "xmltv_url")
    except ValueError as e:
        raise ClientError(str(e))
    enabled = data.get("enabled")
    if enabled is not None and not isinstance(enabled, bool):
        raise ClientError("enabled must be true or false")
    result = get_webepg_client().create_provider(name.strip(), xmltv_url, enabled)
    return jsonify(result), 201


@app.route("/api/providers/<int:provider_id>", methods=["PUT"])
def api_update_provider(provider_id):
    data = _json_body()
    if "xmltv_url" in data:
        try:
            data["xmltv_url"] = _check_http_url(data["xmltv_url"], "xmltv_url")
        except ValueError as e:
            raise ClientError(str(e))
    return jsonify(get_webepg_client().update_provider(provider_id, data))


@app.route("/api/providers/<int:provider_id>", methods=["DELETE"])
def api_delete_provider(provider_id):
    get_webepg_client().delete_provider(provider_id)
    return "", 204


@app.route("/api/providers/<int:provider_id>/test", methods=["GET"])
def api_test_provider(provider_id):
    return jsonify(get_webepg_client().test_provider(provider_id))


@app.route("/api/providers/<int:provider_id>/import/trigger", methods=["POST"])
def api_trigger_provider_import(provider_id):
    return jsonify(get_webepg_client().trigger_provider_import(provider_id))


# ---------------------------------------------------------------------------
# WebEPG proxy: import, channels, aliases
# ---------------------------------------------------------------------------
@app.route("/api/import/status", methods=["GET"])
def api_import_status():
    # Tolerant on purpose: {} when WebEPG is down (the providers page still renders).
    return jsonify(get_webepg_client().get_import_status())


@app.route("/api/import/trigger", methods=["POST"])
def api_trigger_import():
    return jsonify(get_webepg_client().trigger_import())


@app.route("/api/channels", methods=["GET"])
def api_list_channels():
    return jsonify(get_webepg_client().get_channels())


@app.route("/api/aliases", methods=["GET"])
def api_list_all_aliases():
    return jsonify(get_webepg_client().list_aliases())


@app.route("/api/aliases/paginated", methods=["GET"])
def api_list_aliases_paginated():
    page = _int_arg("page", 1, 1, 1_000_000)
    per_page = _int_arg("per_page", 100, 1, 1000)
    params: Dict[str, Any] = {"page": page, "per_page": per_page}
    alias_type = request.args.get("alias_type")
    if alias_type:
        params["alias_type"] = alias_type
    channel_id = _int_arg("channel_id", 0, 0, 2**31)
    if channel_id:
        params["channel_id"] = channel_id
    return jsonify(get_webepg_client().list_aliases_paginated(params))


@app.route("/api/aliases/statistics", methods=["GET"])
def api_get_alias_statistics():
    return jsonify(get_webepg_client().get_alias_statistics())


@app.route("/api/aliases/mapping", methods=["GET"])
def api_get_alias_mapping():
    return jsonify(get_webepg_client().get_alias_mapping())


@app.route("/api/channels/<channel_identifier>/aliases", methods=["GET"])
def api_list_channel_aliases(channel_identifier):
    return jsonify(get_webepg_client().list_channel_aliases(channel_identifier))


@app.route("/api/aliases/<int:alias_id>", methods=["DELETE"])
def api_delete_alias(alias_id):
    get_webepg_client().delete_alias(alias_id)
    return "", 204


@app.route("/api/epg/channels")
def api_get_channels():
    """Channels with pagination support for infinite scroll."""
    page = _int_arg("page", 0, 0, 1_000_000)
    limit = _int_arg("limit", 20, 1, 200)

    all_channels = _epg_channels()
    start_idx = page * limit
    end_idx = start_idx + limit
    return jsonify(
        {
            "success": True,
            "channels": all_channels[start_idx:end_idx],
            "page": page,
            "limit": limit,
            "total": len(all_channels),
            "has_more": end_idx < len(all_channels),
        }
    )


@app.route("/api/channels/<channel_id>/programs")
def api_get_channel_programs(channel_id):
    """Programs for one channel; ``provider`` scopes provider-native ids."""
    start = request.args.get("start")
    end = request.args.get("end")
    if not start:
        start = datetime.now(timezone.utc).isoformat()
    if not end:
        end = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()

    provider = request.args.get("provider") or None
    if _epg_from_backend():
        if not provider:
            raise ClientError("provider is required when the EPG source is the backend")
        programs = backend_epg.get_programs(
            get_ultimate_backend_client(), provider, channel_id, start, end
        )
    else:
        programs = get_webepg_client().get_channel_programs(
            channel_id, start, end, provider=provider
        )
    return jsonify({"success": True, "programs": programs, "channel_id": channel_id})


@app.route("/api/programs")
def api_get_programs_batch():
    """Programs of several channels (repeated ``channel`` parameter)."""
    channels = list(dict.fromkeys(c for c in request.args.getlist("channel") if c))
    start = request.args.get("start")
    end = request.args.get("end")
    if not channels or len(channels) > 100 or not start or not end:
        raise ClientError("start, end and 1 to 100 channel parameters are required")
    provider = request.args.get("provider") or None
    if _epg_from_backend():
        if not provider:
            raise ClientError("provider is required when the EPG source is the backend")
        programs = epg_batch.from_backend(
            get_ultimate_backend_client(), channels, start, end, provider
        )
    else:
        programs = epg_batch.from_webepg(
            get_webepg_client(), channels, start, end, provider
        )
    return jsonify({"success": True, "programs": programs})


@app.route("/api/epg/refresh")
def api_refresh_epg():
    """Fresh channel list."""
    channels = _epg_channels()
    return jsonify(
        {
            "success": True,
            "channels": channels,
            "total": len(channels),
            "timestamp": datetime.now().isoformat(),
        }
    )


# ---------------------------------------------------------------------------
# Ultimate Backend proxy (channel mapping)
# ---------------------------------------------------------------------------
@app.route("/api/mapping/providers")
def api_get_mapping_providers():
    return jsonify(
        {"success": True, "providers": get_ultimate_backend_client().get_providers()}
    )


@app.route("/api/mapping/channels/<provider_id>")
def api_get_provider_channels(provider_id):
    if not _IDENT_RE.match(provider_id):
        raise ClientError("invalid provider identifier")
    return jsonify(
        {
            "success": True,
            "channels": get_ultimate_backend_client().get_provider_channels(
                provider_id
            ),
        }
    )


@app.route("/api/mapping/create-alias", methods=["POST"])
def api_create_alias():
    """Create a channel alias in webepg-service."""
    data = _json_body()
    channel_identifier = data.get("channel_identifier")
    alias = data.get("alias")
    alias_type = data.get("alias_type")
    if (
        not isinstance(channel_identifier, (str, int))
        or not str(channel_identifier).strip()
    ):
        raise ClientError("channel_identifier is required")
    if not isinstance(alias, str) or not alias.strip():
        raise ClientError("alias is required")
    if alias_type is not None and not isinstance(alias_type, str):
        raise ClientError("alias_type must be a string")

    result = get_webepg_client().create_channel_alias(
        str(channel_identifier), alias, alias_type
    )
    return jsonify(
        {"success": True, "alias": result, "message": "Alias created successfully"}
    )


# ---------------------------------------------------------------------------
# VOD crawler proxy
# ---------------------------------------------------------------------------
# Read-only library browsing plus "start a sync". The browser never talks to the
# crawler directly; query parameters are validated here and forwarded as a fixed
# set, so nothing from the request can rewrite the upstream URL.
_VOD_PAGE_MAX = 200
_VOD_SEARCH_MAX = 100


def _vod_provider_arg() -> Optional[str]:
    provider = request.args.get("provider") or None
    if provider is not None and not _IDENT_RE.match(provider):
        raise ClientError("invalid provider identifier")
    return provider


def _vod_include_priced_arg() -> str:
    raw = (request.args.get("include_priced") or "false").lower()
    if raw not in ("true", "false"):
        raise ClientError("include_priced must be true or false")
    return raw


@app.route("/api/vod/status")
def api_vod_status():
    return jsonify(get_vod_crawler_client().get_status())


@app.route("/api/vod/movies")
def api_vod_movies():
    params: Dict[str, Any] = {
        "include_priced": _vod_include_priced_arg(),
        "limit": _int_arg("limit", 60, 1, _VOD_PAGE_MAX),
        "offset": _int_arg("offset", 0, 0, 10_000_000),
    }
    provider = _vod_provider_arg()
    if provider:
        params["provider"] = provider
    q = (request.args.get("q") or "").strip()
    if len(q) > _VOD_SEARCH_MAX:
        raise ClientError(f"q must be at most {_VOD_SEARCH_MAX} characters")
    if q:
        params["q"] = q
    return jsonify(get_vod_crawler_client().get_movies(params))


@app.route("/api/vod/shows")
def api_vod_shows():
    return jsonify(get_vod_crawler_client().get_shows(_vod_provider_arg()))


@app.route("/api/vod/shows/<show_id>/episodes")
def api_vod_show_episodes(show_id):
    if not show_id.strip() or len(show_id) > 255:
        raise ClientError("invalid show identifier")
    params: Dict[str, Any] = {
        "include_priced": _vod_include_priced_arg(),
        "limit": _int_arg("limit", 100, 1, 1000),
        "offset": _int_arg("offset", 0, 0, 10_000_000),
    }
    provider = _vod_provider_arg()
    if provider:
        params["provider"] = provider
    return jsonify(get_vod_crawler_client().get_show_episodes(show_id, params))


@app.route("/api/vod/sync", methods=["POST"])
def api_vod_sync():
    """Start a background sync (409 from the crawler = one is already running)."""
    data = request.get_json(silent=True)
    provider = None
    if isinstance(data, dict) and data.get("provider"):
        provider = data["provider"]
        if not isinstance(provider, str) or not _IDENT_RE.match(provider):
            raise ClientError("invalid provider identifier")
    return jsonify(get_vod_crawler_client().trigger_sync(provider))


# ---------------------------------------------------------------------------
# Recordings + timers proxy (Ultimate Backend, one provider at a time)
# ---------------------------------------------------------------------------
# Browsing, deleting and timer management go through Flask (internal backend
# URL, validated parameters). Only *playback* talks to the backend directly
# from the browser, exactly like live and catchup streams.
_TIMER_FIELDS = frozenset(
    {
        "title",
        "timer_type_id",
        "state",
        "parent_client_index",
        "client_channel_uid",
        "channel_name",
        "start_time",
        "end_time",
        "first_day",
        "start_any_time",
        "end_any_time",
        "margin_start",
        "margin_end",
        "epg_search_string",
        "full_text_epg_search",
        "epg_uid",
        "epg_event_id",
        "weekdays",
        "prevent_duplicate_episodes",
        "series_link",
        "directory",
        "priority",
        "lifetime",
        "max_recordings",
        "recording_group",
        "genre_type",
        "genre_sub_type",
        "description",
    }
)


def _rec_provider(provider: str) -> str:
    if not _IDENT_RE.match(provider):
        raise ClientError("invalid provider identifier")
    return provider


def _rec_id(recording_id: str) -> str:
    if not recording_id.strip() or len(recording_id) > 255:
        raise ClientError("invalid recording identifier")
    return recording_id


def _timer_body() -> Dict[str, Any]:
    """Request body reduced to the fields the backend knows."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or not data:
        raise ClientError("request body must be a JSON object")
    body = {k: v for k, v in data.items() if k in _TIMER_FIELDS}
    title = body.get("title")
    if title is not None and (not isinstance(title, str) or len(title) > 255):
        raise ClientError("title must be a string of at most 255 characters")
    return body


@app.route("/api/recordings/<provider>", methods=["GET"])
def api_list_recordings(provider):
    return jsonify(
        get_ultimate_backend_client().list_recordings(_rec_provider(provider))
    )


@app.route("/api/recordings/<provider>/<recording_id>", methods=["DELETE"])
def api_delete_recording(provider, recording_id):
    get_ultimate_backend_client().delete_recording(
        _rec_provider(provider), _rec_id(recording_id)
    )
    return "", 204


@app.route("/api/timers/<provider>/types", methods=["GET"])
def api_timer_types(provider):
    return jsonify(
        get_ultimate_backend_client().get_timer_types(_rec_provider(provider))
    )


@app.route("/api/timers/<provider>", methods=["GET"])
def api_list_timers(provider):
    raw = (request.args.get("include_inactive") or "false").lower()
    if raw not in ("true", "false"):
        raise ClientError("include_inactive must be true or false")
    return jsonify(
        get_ultimate_backend_client().list_timers(
            _rec_provider(provider), raw == "true"
        )
    )


@app.route("/api/timers/<provider>", methods=["POST"])
def api_create_timer(provider):
    saved = get_ultimate_backend_client().create_timer(
        _rec_provider(provider), _timer_body()
    )
    return jsonify(saved if saved is not None else {}), 201


@app.route("/api/timers/<provider>/<int:client_index>", methods=["PUT"])
def api_update_timer(provider, client_index):
    saved = get_ultimate_backend_client().update_timer(
        _rec_provider(provider), client_index, _timer_body()
    )
    return jsonify(saved if saved is not None else {})


@app.route("/api/timers/<provider>/<int:client_index>", methods=["DELETE"])
def api_delete_timer(provider, client_index):
    raw = (request.args.get("force") or "false").lower()
    if raw not in ("true", "false"):
        raise ClientError("force must be true or false")
    event_id = (request.args.get("epg_event_id") or "").strip()
    if len(event_id) > 255:
        raise ClientError("epg_event_id must be at most 255 characters")
    get_ultimate_backend_client().delete_timer(
        _rec_provider(provider), client_index, raw == "true", event_id or None
    )
    return "", 204


# Local recordings and timers: JSON goes through Flask to ultimate-recording, the
# browser plays media (timeshift manifests, recording files) directly from the
# service's public_url. Only these routes are forwarded (allow-list).
_REC_ID = r"[A-Za-z0-9]{1,32}"
_LOCAL_REC_ROUTES = [
    ("GET", re.compile(r"^recordings$")),
    ("GET", re.compile(rf"^recordings/{_REC_ID}$")),
    ("DELETE", re.compile(rf"^recordings/{_REC_ID}$")),
    ("GET", re.compile(r"^timers$")),
    ("GET", re.compile(r"^timers/plan$")),
    ("GET", re.compile(rf"^timers/{_REC_ID}$")),
    ("POST", re.compile(r"^timers$")),
    ("POST", re.compile(rf"^timers/{_REC_ID}/stop$")),
    ("DELETE", re.compile(rf"^timers/{_REC_ID}$")),
    # Local timeshift (starts at the pause): session, heartbeat and leaving. The playlists and
    # segments themselves are fetched by the browser from the service's public_url.
    ("POST", re.compile(r"^sessions$")),
    ("GET", re.compile(rf"^sessions/{_REC_ID}$")),
    ("PUT", re.compile(rf"^sessions/{_REC_ID}/heartbeat$")),
    ("DELETE", re.compile(rf"^sessions/{_REC_ID}$")),
]


@app.route(
    "/api/local-recordings",
    defaults={"subpath": ""},
    methods=["GET", "POST", "PUT", "DELETE"],
)
@app.route(
    "/api/local-recordings/<path:subpath>",
    methods=["GET", "POST", "PUT", "DELETE"],
)
def api_local_recordings(subpath):
    if not _get_config_value("recording_service.url", ""):
        return _err(
            "Lokale Aufnahmen sind nicht konfiguriert (RECORDING_SERVICE_URL)", 501
        )
    path = subpath.strip("/")
    matching = [(m, rx) for m, rx in _LOCAL_REC_ROUTES if rx.match(path)]
    if not matching:
        return _err("Unbekannter Pfad", 404)
    if not any(m == request.method for m, _ in matching):
        return _err("Methode nicht erlaubt", 405)
    body = request.get_json(silent=True) if request.method in ("POST", "PUT") else None
    params = dict(request.args.items()) if request.method in ("GET", "DELETE") else None
    data = get_recording_service_client().call(
        request.method, f"/{path}", params=params or None, json=body
    )
    if data is None:
        return "", 204
    return jsonify(data)


# ---------------------------------------------------------------------------
# Events proxy (Ultimate Backend, one provider at a time)
# ---------------------------------------------------------------------------
# Listing goes through Flask like recordings; playback talks to the backend
# directly from the browser (.../events/<id>/manifest).
def _iso_arg(name: str) -> Optional[str]:
    """Optional ISO 8601 query parameter, validated before it is forwarded."""
    raw = (request.args.get(name) or "").strip()
    if not raw:
        return None
    if len(raw) > 64:
        raise ClientError(f"{name} is too long")
    try:
        datetime.fromisoformat(raw)
    except ValueError:
        raise ClientError(f"{name} must be an ISO 8601 timestamp")
    return raw


@app.route("/api/events/<provider>", methods=["GET"])
def api_list_events(provider):
    return jsonify(
        get_ultimate_backend_client().list_events(
            _rec_provider(provider), _iso_arg("start_time"), _iso_arg("end_time")
        )
    )


# ---------------------------------------------------------------------------
# Bookmarks proxy (Ultimate Backend resume positions)
# ---------------------------------------------------------------------------
def _bookmark_id(content_id: str) -> str:
    # The backend route takes a single path segment: ids with "/" cannot be addressed.
    if (
        not content_id.strip()
        or len(content_id) > 255
        or "/" in content_id
        or any(ord(c) < 32 for c in content_id)
    ):
        raise ClientError("invalid content identifier")
    return content_id


@app.route("/api/bookmarks", methods=["GET"])
def api_list_bookmarks():
    data = get_ultimate_backend_client().list_bookmarks()
    data = data if isinstance(data, dict) else {}
    errors = data.get("errors")
    return jsonify(
        {
            "bookmarks": data.get("bookmarks") or [],
            # Names only: the upstream texts can contain hostnames.
            "failed": sorted(errors) if isinstance(errors, dict) else [],
        }
    )


@app.route("/api/bookmarks/<provider>/<content_id>", methods=["POST"])
def api_save_bookmark(provider, content_id):
    data = _json_body()
    position = data.get("position_seconds")
    duration = data.get("duration_seconds")
    if type(position) is not int or position < -1:
        raise ClientError("position_seconds must be an integer >= -1")
    if duration is not None and (type(duration) is not int or duration <= 0):
        raise ClientError("duration_seconds must be a positive integer")
    body: Dict[str, Any] = {"content_type": "VOD", "position_seconds": position}
    if duration is not None:
        body["duration_seconds"] = duration
    title = data.get("title")
    if isinstance(title, str) and title:
        body["title"] = title[:255]
    get_ultimate_backend_client().save_bookmark(
        _rec_provider(provider), _bookmark_id(content_id), body
    )
    return "", 204


@app.route("/api/bookmarks/<provider>/<content_id>", methods=["DELETE"])
def api_delete_bookmark(provider, content_id):
    get_ultimate_backend_client().delete_bookmark(
        _rec_provider(provider), _bookmark_id(content_id)
    )
    return "", 204


# ---------------------------------------------------------------------------
# Favorites proxy (Ultimate Backend: saved series and titles)
# ---------------------------------------------------------------------------
_FAVORITE_TYPES = {"PROGRAM", "CLIP"}


@app.route("/api/favorites", methods=["GET"])
def api_list_favorites():
    data = get_ultimate_backend_client().list_favorites()
    data = data if isinstance(data, dict) else {}
    errors = data.get("errors")
    return jsonify(
        {
            "favorites": data.get("favorites") or [],
            # Names only: the upstream texts can contain hostnames.
            "failed": sorted(errors) if isinstance(errors, dict) else [],
        }
    )


@app.route("/api/favorites/<provider>/<content_id>", methods=["POST"])
def api_add_favorite(provider, content_id):
    data = _json_body()
    favorite_type = str(data.get("favorite_type") or "PROGRAM").upper()
    if favorite_type not in _FAVORITE_TYPES:
        raise ClientError("favorite_type must be PROGRAM or CLIP")
    body: Dict[str, Any] = {"favorite_type": favorite_type}
    for field in ("title", "series_title"):
        value = data.get(field)
        if isinstance(value, str) and value:
            body[field] = value[:255]
    thumb = data.get("thumbnail_url")
    if isinstance(thumb, str) and thumb.startswith(("http://", "https://")):
        body["thumbnail_url"] = thumb[:2048]
    result = get_ultimate_backend_client().add_favorite(
        _rec_provider(provider), _bookmark_id(content_id), body
    )
    return jsonify(result if isinstance(result, dict) else {})


@app.route("/api/favorites/<provider>/<content_id>", methods=["DELETE"])
def api_remove_favorite(provider, content_id):
    get_ultimate_backend_client().remove_favorite(
        _rec_provider(provider), _bookmark_id(content_id)
    )
    return "", 204


# ---------------------------------------------------------------------------
# VOD tree proxy (Ultimate Backend browse routes, Android TV)
# ---------------------------------------------------------------------------
# Not to be confused with /api/vod/* (the crawler's library). The TV walks the
# backend's tree itself; playback talks to the backend directly.
_VOD_NODE_MAX = 1024


def _vod_node_id(content_id: str) -> str:
    """Node id from the URL, checked before it becomes part of an upstream path."""
    node = content_id.strip()
    if len(node) > _VOD_NODE_MAX or any(ord(c) < 32 for c in node):
        raise ClientError("invalid VOD node identifier")
    if any(part in (".", "..") for part in node.split("/")):
        raise ClientError("invalid VOD node identifier")
    return node


@app.route("/api/vod-tree/<provider>", defaults={"content_id": ""}, methods=["GET"])
@app.route("/api/vod-tree/<provider>/<path:content_id>", methods=["GET"])
def api_vod_tree(provider, content_id):
    cursor = (request.args.get("cursor") or "").strip()
    if len(cursor) > 2048:
        raise ClientError("cursor is too long")
    raw_size = (request.args.get("size") or "").strip()
    size = None
    if raw_size:
        if not raw_size.isdigit() or not 1 <= int(raw_size) <= 100:
            raise ClientError("size must be between 1 and 100")
        size = int(raw_size)
    return jsonify(
        get_ultimate_backend_client().list_vod_node(
            _rec_provider(provider), _vod_node_id(content_id), cursor or None, size
        )
    )


@app.route("/api/search/<provider>", methods=["GET"])
def api_search(provider):
    query = (request.args.get("q") or "").strip()
    if not query or len(query) > 200:
        raise ClientError("q must have 1 to 200 characters")
    cursor = (request.args.get("cursor") or "").strip()
    if len(cursor) > 2048:
        raise ClientError("cursor is too long")
    return jsonify(
        get_ultimate_backend_client().search_vod(
            _rec_provider(provider), query, cursor or None
        )
    )


@app.route("/api/vod-link/<provider>/<vod_id>", methods=["GET"])
def api_vod_link(provider, vod_id):
    """Where a programme's VOD version can be played; ``target`` is null if nowhere."""
    try:
        target = get_ultimate_backend_client().get_vod_link(
            _rec_provider(provider), _rec_id(vod_id)
        )
    except UpstreamError as e:
        if e.status != 404:
            raise
        target = None
    return jsonify({"target": target})


# ---------------------------------------------------------------------------
# Catchup download proxy
# ---------------------------------------------------------------------------
# The browser fetches catchup manifests directly from the Ultimate Backend
# (ultimate_backend.public_url, CORS required). Only the .ts download goes
# through Flask: it needs the internal URL and streams server-side.

_manifest_cache: Dict[Any, Any] = {}  # (provider, channel_id) -> (manifest, expiry_ts)
_manifest_cache_lock = threading.Lock()
_MANIFEST_CACHE_TTL = 60  # seconds
_MANIFEST_CACHE_MAX = 512
_MAX_DOWNLOAD_SECONDS = 24 * 3600


def _get_manifest_cached(
    provider: str, channel_id: str, kind: str = "channels"
) -> Dict[str, Any]:
    """Server-side manifest fetch (internal URL, 60 s cache). Never returned
    to the browser."""
    key = (kind, provider, str(channel_id))
    with _manifest_cache_lock:
        entry = _manifest_cache.get(key)
        if entry and entry[1] > time.time():
            return entry[0]

    client = get_ultimate_backend_client()
    fetch = client.get_vod_manifest if kind == "vod" else client.get_manifest
    data = fetch(provider, channel_id)

    with _manifest_cache_lock:
        _manifest_cache.pop(key, None)  # re-insert at the end: dict order = age
        _manifest_cache[key] = (data, time.time() + _MANIFEST_CACHE_TTL)
        if (
            len(_manifest_cache) > _MANIFEST_CACHE_MAX
        ):  # bound memory on long-running workers
            now = time.time()
            for k in [k for k, v in _manifest_cache.items() if v[1] <= now]:
                _manifest_cache.pop(k, None)
            # Still too many fresh entries: drop the oldest ones regardless of expiry.
            while len(_manifest_cache) > _MANIFEST_CACHE_MAX:
                _manifest_cache.pop(next(iter(_manifest_cache)), None)
    return data


@app.route("/api/proxy/catchup/download")
def proxy_catchup_download():
    """Stream a catchup recording as a downloadable .ts file.

    The URL is rebuilt server-side from the manifest's TS template - the
    client never supplies a URL (no SSRF surface). Flask answers HEAD for
    GET routes automatically; HEAD is used by the frontend as a pre-flight.
    """
    provider = request.args.get("provider", "")
    channel_id = request.args.get("channel", "")
    start = request.args.get("start", type=int)
    end = request.args.get("end", type=int)
    filename = request.args.get("filename", "")

    if not _IDENT_RE.match(provider):
        return _err("invalid provider identifier", 400)
    if not _IDENT_RE.match(channel_id):
        return _err("invalid channel identifier", 400)
    if (
        start is None
        or end is None
        or end <= start
        or end - start > _MAX_DOWNLOAD_SECONDS
    ):
        return _err("invalid start/end", 400)

    manifest = _get_manifest_cached(provider, channel_id)

    template = manifest.get("ts_catchup_stream_url_template")
    if not template or not isinstance(template, str):
        return _err(
            "catchup download not available for this channel",
            503,
            hint="TS_PROXY_URL is not configured on the Ultimate Backend",
        )

    if request.method == "HEAD":
        return "", 200  # pre-flight only: template exists, no bytes streamed

    stream_url = template.replace("{start_time}", str(start)).replace(
        "{end_time}", str(end)
    )
    if urlparse(stream_url).scheme not in ("http", "https"):
        logger.error(
            f"Refusing non-http(s) catchup template for {provider}/{channel_id}"
        )
        return _err("catchup download not available for this channel", 502)

    return _stream_ts_download(
        stream_url, filename or f"{channel_id}_{start}", f"{provider}/{channel_id}"
    )


@app.route("/api/proxy/vod/download")
def proxy_vod_download():
    """Stream an unencrypted VOD title as a downloadable .ts file.

    Same rules as the catchup download: the URL comes from the backend's
    manifest, never from the client, and HEAD is the frontend's pre-flight.
    """
    provider = _rec_provider(request.args.get("provider", ""))
    # VOD ids carry ":" and "~" (ZDF); the backend route takes one segment.
    vod_id = _bookmark_id(request.args.get("id", ""))
    if vod_id in (".", ".."):
        return _err("invalid content identifier", 400)

    manifest = _get_manifest_cached(provider, vod_id, kind="vod")
    if manifest.get("encrypted"):
        return _err("title is DRM protected", 403)

    stream_url = manifest.get("ts_stream_url")
    if not stream_url or not isinstance(stream_url, str):
        return _err(
            "download not available for this title",
            503,
            hint="TS_PROXY_URL is not configured on the Ultimate Backend",
        )
    if urlparse(stream_url).scheme not in ("http", "https"):
        logger.error(f"Refusing non-http(s) TS URL for {provider}/{vod_id}")
        return _err("download not available for this title", 502)

    if request.method == "HEAD":
        return "", 200

    return _stream_ts_download(
        stream_url, request.args.get("filename") or vod_id, f"{provider}/{vod_id}"
    )


def _stream_ts_download(stream_url: str, filename: str, label: str):
    """Pass a TS stream through to the browser as a file (Range forwarded)."""
    fwd_headers = {}
    rng = request.headers.get("Range")
    if rng:
        fwd_headers["Range"] = rng

    try:
        upstream = requests.get(
            stream_url, headers=fwd_headers, stream=True, timeout=(10, 300)
        )
    except requests.RequestException as e:
        logger.error(f"Download upstream fetch failed for {label}: {e}")
        return _err("upstream fetch failed", 502)

    if upstream.status_code not in (200, 206):
        code = upstream.status_code
        upstream.close()
        return _err(f"upstream returned {code}", code if 400 <= code < 600 else 502)

    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", filename)[:100]
    if not safe_name.endswith(".ts"):
        safe_name += ".ts"

    resp = Response(
        stream_with_context(upstream.iter_content(65536)),
        status=upstream.status_code,
        content_type=upstream.headers.get("Content-Type", "video/mp2t"),
    )
    resp.call_on_close(upstream.close)
    for h in ("Content-Length", "Content-Range", "Accept-Ranges"):
        if h in upstream.headers:
            resp.headers[h] = upstream.headers[h]
    resp.headers["Content-Disposition"] = f'attachment; filename="{safe_name}"'
    resp.headers["Cache-Control"] = "no-store"
    return resp


# ---------------------------------------------------------------------------
# Monitoring / connection tests
# ---------------------------------------------------------------------------
@app.route("/api/monitoring/status")
def api_get_monitoring_status():
    """Monitoring snapshot. Tolerant: renders even when WebEPG is down."""
    webepg = get_webepg_client()
    import_status = webepg.get_import_status()
    import_status.setdefault("recent_imports", [])
    return jsonify(
        {
            "success": True,
            "import_status": import_status,
            "statistics": webepg.get_statistics(),
            "webepg_health": webepg.get_health(),
            "timestamp": datetime.now().isoformat(),
        }
    )


@app.route("/api/test/webepg")
def api_test_webepg():
    """Test WebEPG connection (used by the Config page)."""
    webepg = get_webepg_client()
    if not webepg.get_health():
        return _err("WebEPG health check failed", 503, status="offline")
    try:
        count = len(webepg.get_channels())
    except UpstreamError as e:
        logger.warning(f"WebEPG test: {e.detail}")
        return _err(e.message, 503, status="offline")
    return jsonify({"success": True, "status": "online", "channels_count": count})


@app.route("/api/test/ultimate-backend")
def api_test_ultimate_backend():
    """Test ultimate-backend connection (used by the Config page)."""
    try:
        providers = get_ultimate_backend_client().get_providers()
    except UpstreamError as e:
        logger.warning(f"Ultimate Backend test: {e.detail}")
        return _err(e.message, 503, status="offline")
    if isinstance(providers, dict):
        providers = providers.get("providers", [])
    count = len(providers) if isinstance(providers, list) else 0
    return jsonify({"success": True, "status": "online", "providers_count": count})


@app.route("/api/test/vod-crawler")
def api_test_vod_crawler():
    """Test VOD crawler connection (used by the Config page)."""
    try:
        health = get_vod_crawler_client().get_health()
    except UpstreamError as e:
        logger.warning(f"VOD Crawler test: {e.detail}")
        return _err(e.message, 503, status="offline")
    return jsonify(
        {
            "success": True,
            "status": "online",
            # "degraded" = reachable, DB fine, but no recent successful crawl.
            "health": health.get("status"),
            "last_crawl": health.get("last_crawl"),
        }
    )


if __name__ == "__main__":
    # Development server only; production runs under gunicorn (see Dockerfile).
    debug_mode = os.getenv("FLASK_DEBUG", "False").lower() == "true"
    host = os.getenv("FLASK_HOST", "127.0.0.1")  # localhost by default
    port = int(os.getenv("FLASK_PORT", "7779"))
    app.run(debug=debug_mode, host=host, port=port)
