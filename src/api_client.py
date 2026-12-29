"""
API clients for webepg and ultimate-backend.

Error model
-----------
Every request that the UI needs *data* from raises :class:`UpstreamError` when
the upstream service is unreachable, times out, answers with an error status
or returns something that is not JSON. The previous version swallowed these
errors and returned ``[]`` / ``{}``, which made "backend down" indistinguishable
from "backend has no data" - the React UI could therefore never show its error
banner. Only the monitoring helpers (:meth:`WebEPGClient.get_health`,
:meth:`~WebEPGClient.get_import_status`, :meth:`~WebEPGClient.get_statistics`)
stay tolerant on purpose: a status page must render while a service is down.
"""

import datetime
import logging
from typing import Any, Dict, List, Optional
from urllib.parse import quote

import requests
from requests.exceptions import RequestException, Timeout

logger = logging.getLogger(__name__)


def _seg(value: Any) -> str:
    """Percent-encode a value for use as ONE URL path segment.

    Channel identifiers can be names or aliases ("ZDF HD", "Das Erste"), so
    they are encoded instead of validated. This also stops a decoded ``?``,
    ``#`` or ``/`` in a route parameter from rewriting the upstream URL.
    """
    encoded = quote(str(value), safe="")
    if encoded and set(encoded) == {"."}:
        # "." / ".." are dot-segments that HTTP clients normalise away.
        encoded = encoded.replace(".", "%2E")
    return encoded


class UpstreamError(Exception):
    """An upstream service could not deliver what the UI asked for.

    ``message`` is safe to show to the browser (no internal hostnames);
    ``detail`` is for the server log only; ``status`` is the HTTP status the
    Flask layer should answer with.
    """

    def __init__(
        self,
        service: str,
        message: str,
        status: int = 502,
        detail: Optional[str] = None,
    ):
        super().__init__(message)
        self.service = service
        self.message = message
        self.status = status
        self.detail = detail or message


def _upstream_message(resp: requests.Response) -> str:
    """Best-effort human message from an upstream error body (4xx only)."""
    try:
        body = resp.json()
    except ValueError:
        return ""
    if isinstance(body, dict):
        # The Ultimate Backend answers {"error": <short>, "message": <reason>}
        # (e.g. "Timer rejected by provider" + why): show both.
        err, reason = body.get("error"), body.get("message")
        if isinstance(err, dict):
            # ultimate-recording: {"error": {"code": ..., "message": ...}}
            inner = err.get("message") or err.get("code")
            if isinstance(inner, str) and inner.strip():
                return inner.strip()[:200]
        if (
            isinstance(err, str)
            and isinstance(reason, str)
            and err.strip()
            and reason.strip()
            and err.strip() != reason.strip()
        ):
            return f"{err.strip()}: {reason.strip()}"[:200]
        for key in ("error", "message", "detail"):
            value = body.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()[:200]
    return ""


class _BaseClient:
    service_name = "Upstream"

    def __init__(self, base_url: str, timeout: int = 10):
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.session = requests.Session()

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: Optional[Dict[str, Any]] = None,
        json: Any = None,
        timeout: Optional[float] = None,
        with_headers: bool = False,
    ) -> Any:
        name = self.service_name
        url = f"{self.base_url}{path}"
        try:
            resp = self.session.request(
                method,
                url,
                params=params,
                json=json,
                timeout=timeout or self.timeout,
            )
        except Timeout as e:
            raise UpstreamError(
                name, f"{name} timed out", 504, f"{method} {url}: {e}"
            ) from e
        except RequestException as e:
            raise UpstreamError(
                name, f"{name} is not reachable", 502, f"{method} {url}: {e}"
            ) from e

        if resp.status_code == 501:
            raise UpstreamError(
                name,
                _upstream_message(resp) or f"{name} does not support this",
                501,
                f"{method} {url}: HTTP 501",
            )

        if resp.status_code >= 400:
            # 4xx = the request was wrong (e.g. unknown provider id): pass the
            # status through. 5xx = the upstream is broken: report a bad gateway.
            if resp.status_code < 500:
                msg = _upstream_message(resp) or f"{name} rejected the request"
                raise UpstreamError(
                    name,
                    msg,
                    resp.status_code,
                    f"{method} {url}: HTTP {resp.status_code}",
                )
            raise UpstreamError(
                name,
                f"{name} returned an error (HTTP {resp.status_code})",
                502,
                f"{method} {url}: HTTP {resp.status_code}",
            )

        if resp.status_code == 204 or not resp.content:
            return None
        try:
            data = resp.json()
            return (data, resp.headers) if with_headers else data
        except ValueError as e:
            raise UpstreamError(
                name,
                f"{name} returned an invalid response",
                502,
                f"{method} {url}: {e}",
            ) from e

    def _expect_list(self, data: Any, what: str) -> List[Dict]:
        if not isinstance(data, list):
            raise UpstreamError(
                self.service_name,
                f"{self.service_name} returned an unexpected {what} format",
                502,
            )
        return data


class WebEPGClient(_BaseClient):
    """Client for interacting with webepg backend."""

    service_name = "WebEPG"

    # ------------------------------------------------------------------
    # Tolerant helpers (monitoring)
    # ------------------------------------------------------------------
    def get_health(self) -> bool:
        """Check if webepg is healthy. Never raises."""
        try:
            response = self.session.get(
                f"{self.base_url}/api/v1/health",
                timeout=min(self.timeout, 2),  # shorter timeout for health check
            )
            return response.status_code == 200
        except RequestException:
            logger.debug("WebEPG health check failed: could not connect")
            return False
        except Exception as e:  # pragma: no cover - defensive
            logger.debug(f"WebEPG health check failed: {e}")
            return False

    def get_import_status(self) -> Dict:
        """Get import job status. Returns {} when webepg is unavailable."""
        try:
            data = self._request("GET", "/api/v1/import/status")
        except UpstreamError as e:
            logger.warning(f"Import status unavailable: {e.detail}")
            return {}
        return data if isinstance(data, dict) else {}

    def get_statistics(self) -> Dict:
        """Get EPG statistics, falling back to a rough estimate."""
        try:
            data = self._request("GET", "/api/v1/statistics")
            if isinstance(data, dict):
                return data
        except UpstreamError as e:
            logger.warning(f"Statistics unavailable, estimating: {e.detail}")
        return self._calculate_basic_stats()

    def _calculate_basic_stats(self) -> Dict:
        """Calculate basic statistics from available data."""
        stats = {"total_channels": 0, "estimated_programs_today": 0}
        try:
            channels = self.get_channels()
            stats["total_channels"] = len(channels)

            now = datetime.datetime.now(datetime.timezone.utc)
            today = now.isoformat()
            tomorrow = (now + datetime.timedelta(days=1)).isoformat()

            programs_today = 0
            for channel in channels[:5]:  # sample first 5 channels
                if "id" in channel:
                    programs_today += len(
                        self.get_channel_programs(str(channel["id"]), today, tomorrow)
                    )
            stats["estimated_programs_today"] = programs_today
        except Exception as e:
            logger.debug(f"Basic statistics fallback incomplete: {e}")
        return stats

    # ------------------------------------------------------------------
    # Channels / programs
    # ------------------------------------------------------------------
    def get_channels(self) -> List[Dict]:
        """Get all channels. Raises UpstreamError on any failure."""
        data = self._request("GET", "/api/v1/channels")
        return self._expect_list(data, "channel list")

    def get_channel(self, channel_identifier: str) -> Optional[Dict]:
        """Get specific channel by ID, name, or alias (None if unknown)."""
        try:
            return self._request("GET", f"/api/v1/channels/{_seg(channel_identifier)}")
        except UpstreamError as e:
            if e.status == 404:
                return None
            raise

    def get_channel_programs(
        self,
        channel_identifier: str,
        start: str,
        end: str,
        provider: Optional[str] = None,
    ) -> List[Dict]:
        """Get programs for a channel within a time range.

        ``provider`` scopes provider-native channel ids (Ultimate Backend ids
        are only unambiguous together with their provider).
        """
        params = {"start": start, "end": end}
        if provider:
            params["provider"] = provider
        data = self._request(
            "GET",
            f"/api/v1/channels/{_seg(channel_identifier)}/programs",
            params=params,
        )
        return self._expect_list(data, "program list")

    # ------------------------------------------------------------------
    # Providers
    # ------------------------------------------------------------------
    def get_providers(self) -> List[Dict]:
        """Get all EPG providers."""
        data = self._request("GET", "/api/v1/providers")
        return self._expect_list(data, "provider list")

    def get_provider(self, provider_id: int) -> Any:
        return self._request("GET", f"/api/v1/providers/{_seg(provider_id)}")

    def create_provider(
        self, name: str, xmltv_url: str, enabled: Optional[bool] = None
    ) -> Any:
        """Create a new EPG provider (optionally with an explicit enabled flag)."""
        result = self._request(
            "POST", "/api/v1/providers", json={"name": name, "xmltv_url": xmltv_url}
        )
        if enabled is not None and isinstance(result, dict) and result.get("id"):
            return self.update_provider(
                result["id"],
                {"name": name, "xmltv_url": xmltv_url, "enabled": enabled},
            )
        return result

    def update_provider(self, provider_id: int, data: Dict[str, Any]) -> Any:
        return self._request("PUT", f"/api/v1/providers/{_seg(provider_id)}", json=data)

    def delete_provider(self, provider_id: int) -> None:
        self._request("DELETE", f"/api/v1/providers/{_seg(provider_id)}")

    def test_provider(self, provider_id: int) -> Any:
        return self._request("GET", f"/api/v1/providers/{_seg(provider_id)}/test")

    def trigger_provider_import(self, provider_id: int) -> Any:
        return self._request(
            "POST", f"/api/v1/providers/{_seg(provider_id)}/import/trigger"
        )

    # ------------------------------------------------------------------
    # Aliases
    # ------------------------------------------------------------------
    def create_channel_alias(
        self, channel_identifier: str, alias: str, alias_type: Optional[str] = None
    ) -> Any:
        """Create a channel alias."""
        data = {"alias": alias}
        if alias_type:
            data["alias_type"] = alias_type
        return self._request(
            "POST",
            f"/api/v1/channels/{_seg(channel_identifier)}/aliases",
            json=data,
        )

    def list_channel_aliases(self, channel_identifier: str) -> Any:
        return self._request(
            "GET", f"/api/v1/channels/{_seg(channel_identifier)}/aliases"
        )

    def list_aliases(self) -> Any:
        return self._request("GET", "/api/v1/aliases")

    def list_aliases_paginated(self, params: Dict[str, Any]) -> Any:
        return self._request("GET", "/api/v1/aliases/paginated", params=params)

    def get_alias_statistics(self) -> Any:
        return self._request("GET", "/api/v1/aliases/statistics")

    def get_alias_mapping(self) -> Any:
        return self._request("GET", "/api/v1/aliases/mapping")

    def delete_alias(self, alias_id: int) -> None:
        self._request("DELETE", f"/api/v1/aliases/{_seg(alias_id)}")

    # ------------------------------------------------------------------
    # Import
    # ------------------------------------------------------------------
    def trigger_import(self) -> Any:
        """Manually trigger import job. Raises UpstreamError on failure."""
        data = self._request("POST", "/api/v1/import/trigger", timeout=30)
        return data if data is not None else {}


class UltimateBackendClient(_BaseClient):
    """Client for interacting with ultimate-backend."""

    service_name = "Ultimate Backend"

    def get_providers(self) -> Any:
        """Get available providers from ultimate-backend."""
        return self._request("GET", "/api/providers")

    def get_provider_channels(self, provider_id: str) -> Any:
        """Get channels for a specific provider."""
        return self._request("GET", f"/api/providers/{_seg(provider_id)}/channels")

    def get_manifest(self, provider_id: str, channel_id: str) -> Dict[str, Any]:
        """Get the catchup manifest of one channel."""
        data = self._request(
            "GET",
            f"/api/providers/{_seg(provider_id)}/channels/{_seg(channel_id)}/manifest",
        )
        if not isinstance(data, dict):
            raise UpstreamError(
                self.service_name,
                "Ultimate Backend returned an unexpected manifest",
                502,
            )
        return data

    def get_vod_manifest(self, provider_id: str, vod_id: str) -> Dict[str, Any]:
        """Manifest of one VOD title, plus "encrypted" (the backend sends the
        DRM configs as a response header, not in the body)."""
        result = self._request(
            "GET",
            f"/api/providers/{_seg(provider_id)}/vod/{_seg(vod_id)}/manifest",
            with_headers=True,
        )
        if not result or not isinstance(result[0], dict):
            raise UpstreamError(
                self.service_name,
                "Ultimate Backend returned an unexpected manifest",
                502,
            )
        data, headers = result
        return {**data, "encrypted": bool(headers.get("X-Kodi-Drm-Configs"))}

    def get_all_channels(self) -> Dict[str, Any]:
        """Get all channels grouped by provider (failing providers are skipped)."""
        providers = self.get_providers()
        if isinstance(providers, dict):
            providers = providers.get("providers", [])
        all_channels: Dict[str, Any] = {}

        for provider in providers or []:
            provider_id = provider.get("id")
            if not provider_id:
                continue
            try:
                channels = self.get_provider_channels(provider_id)
            except UpstreamError as e:
                logger.warning(f"Skipping provider {provider_id}: {e.detail}")
                continue
            all_channels[provider_id] = {
                "provider_info": provider,
                "channels": channels,
            }

        return all_channels

    # -- Events (one provider at a time) -------------------------------------
    # The backend route lives in routes/events.py. Without a time range the
    # provider returns every known event (live and upcoming).

    def list_events(
        self,
        provider_id: str,
        start_time: Optional[str] = None,
        end_time: Optional[str] = None,
    ) -> Any:
        """Events of one provider (JSON as the backend sends it).

        start_time / end_time are ISO 8601 strings: only events ending after
        start_time and starting before end_time are returned.
        """
        params: Dict[str, Any] = {}
        if start_time:
            params["start_time"] = start_time
        if end_time:
            params["end_time"] = end_time
        return self._request(
            "GET",
            f"/api/providers/{_seg(provider_id)}/events",
            params=params or None,
        )

    # -- VOD tree (the backend's own browse routes, one provider at a time) ---
    # The backend route lives in routes/vod.py: root = no content id, otherwise
    # the id of a node from an earlier answer (it may contain slashes).

    def list_vod_node(
        self,
        provider_id: str,
        content_id: str = "",
        cursor: Optional[str] = None,
        size: Optional[int] = None,
    ) -> Any:
        """Children of one VOD node (JSON as the backend sends it)."""
        path = f"/api/providers/{_seg(provider_id)}/vod"
        node = content_id.lstrip("/")
        if node:
            path += "/" + "/".join(_seg(part) for part in node.split("/"))
        params: Dict[str, Any] = {}
        if cursor:
            params["cursor"] = cursor
        if size:
            params["size"] = size
        # First calls of a provider fetch live from the upstream: allow it more than the default.
        return self._request(
            "GET", path, params=params or None, timeout=max(self.timeout, 45)
        )

    def search_vod(
        self, provider_id: str, query: str, cursor: Optional[str] = None
    ) -> Any:
        """One provider's VOD search (the UI asks every provider on its own)."""
        params = {"q": query}
        if cursor:
            params["cursor"] = cursor
        return self._request(
            "GET",
            f"/api/providers/{_seg(provider_id)}/vod/search",
            params=params,
            timeout=max(self.timeout, 25),
        )

    def get_vod_link(self, provider_id: str, vod_id: str) -> Any:
        """Playable target of an EPG VOD reference (``provider_vod_id``)."""
        return self._request(
            "GET",
            f"/api/providers/{_seg(provider_id)}/vod-link/{_seg(vod_id)}",
            timeout=max(self.timeout, 45),
        )

    # -- Recordings and timers (cloud recordings, one provider at a time) ----
    # The backend routes live in routes/recordings.py and routes/timers.py.

    def list_recordings(self, provider_id: str) -> Any:
        """Recordings of one provider (JSON as the backend sends it)."""
        return self._request("GET", f"/api/providers/{_seg(provider_id)}/recordings")

    # -- Bookmarks (resume positions) ----------------------------------------
    # The backend routes live in routes/bookmarks.py.

    def list_bookmarks(self) -> Any:
        """VOD resume positions of all enabled providers."""
        # The backend asks one provider after the other: allow more than the default.
        return self._request(
            "GET",
            "/api/bookmarks/all",
            params={"content_type": "VOD", "include_stale": "true"},
            timeout=max(self.timeout, 60),
        )

    def save_bookmark(self, provider_id: str, content_id: str, body: Dict) -> Any:
        return self._request(
            "POST",
            f"/api/providers/{_seg(provider_id)}/bookmarks/{_seg(content_id)}",
            json=body,
            timeout=max(self.timeout, 30),
        )

    def delete_bookmark(self, provider_id: str, content_id: str) -> None:
        self._request(
            "DELETE",
            f"/api/providers/{_seg(provider_id)}/bookmarks/{_seg(content_id)}",
            timeout=max(self.timeout, 30),
        )

    # -- Favorites (saved series / titles) -----------------------------------
    # The backend routes live in routes/favorites.py.

    def list_favorites(self) -> Any:
        """Favorites of all enabled providers (programs and clips; not live channels)."""
        # One provider after the other, like the bookmarks.
        return self._request("GET", "/api/favorites/all", timeout=max(self.timeout, 60))

    def add_favorite(self, provider_id: str, content_id: str, body: Dict) -> Any:
        return self._request(
            "POST",
            f"/api/providers/{_seg(provider_id)}/favorites/{_seg(content_id)}",
            json=body,
            timeout=max(self.timeout, 30),
        )

    def remove_favorite(self, provider_id: str, content_id: str) -> None:
        self._request(
            "DELETE",
            f"/api/providers/{_seg(provider_id)}/favorites/{_seg(content_id)}",
            timeout=max(self.timeout, 30),
        )

    def delete_recording(self, provider_id: str, recording_id: str) -> None:
        """Permanently delete one recording at the provider."""
        self._request(
            "DELETE",
            f"/api/providers/{_seg(provider_id)}/recordings/{_seg(recording_id)}",
            timeout=max(self.timeout, 30),
        )

    def get_timer_types(self, provider_id: str) -> Any:
        return self._request("GET", f"/api/providers/{_seg(provider_id)}/timer-types")

    def list_timers(self, provider_id: str, include_inactive: bool = False) -> Any:
        params = {"include_inactive": "true"} if include_inactive else None
        return self._request(
            "GET", f"/api/providers/{_seg(provider_id)}/timers", params=params
        )

    def create_timer(self, provider_id: str, body: Dict[str, Any]) -> Any:
        return self._request(
            "POST",
            f"/api/providers/{_seg(provider_id)}/timers",
            json=body,
            timeout=max(self.timeout, 30),
        )

    def update_timer(
        self, provider_id: str, client_index: int, body: Dict[str, Any]
    ) -> Any:
        return self._request(
            "PUT",
            f"/api/providers/{_seg(provider_id)}/timers/{int(client_index)}",
            json=body,
            timeout=max(self.timeout, 30),
        )

    def delete_timer(
        self,
        provider_id: str,
        client_index: int,
        force: bool = False,
        epg_event_id: Optional[str] = None,
    ) -> None:
        params: Dict[str, Any] = {}
        if force:
            params["force"] = "true"
        if epg_event_id:
            params["epg_event_id"] = epg_event_id
        self._request(
            "DELETE",
            f"/api/providers/{_seg(provider_id)}/timers/{int(client_index)}",
            params=params or None,
            timeout=max(self.timeout, 30),
        )


class RecordingServiceClient(_BaseClient):
    """ultimate-recording (local recordings and timers). Only Flask talks to it for JSON."""

    service_name = "Recording service"

    def call(
        self,
        method: str,
        path: str,
        *,
        params: Optional[Dict[str, Any]] = None,
        json: Any = None,
    ) -> Any:
        return self._request(method, f"/api/v1{path}", params=params, json=json)


class VodCrawlerClient(_BaseClient):
    """Client for the VOD crawler service (FastAPI, /api/*).

    Like the other data clients it raises :class:`UpstreamError` on every
    failure, so "crawler down" is never mistaken for "library is empty".
    """

    service_name = "VOD Crawler"

    def get_health(self) -> Dict[str, Any]:
        """Crawler /health body. Raises UpstreamError when unreachable/unhealthy.

        The crawler answers 200 with ``status: degraded`` when its database is
        fine but no crawl finished recently, and 503 when the database is down.
        """
        data = self._request("GET", "/health", timeout=min(self.timeout, 5))
        return data if isinstance(data, dict) else {}

    def get_status(self) -> Dict[str, Any]:
        data = self._request("GET", "/api/status")
        if not isinstance(data, dict):
            raise UpstreamError(
                self.service_name,
                "VOD Crawler returned an unexpected status format",
                502,
            )
        return data

    def get_movies(self, params: Dict[str, Any]) -> Any:
        return self._request("GET", "/api/library/movies", params=params)

    def get_shows(self, provider: Optional[str] = None) -> Any:
        params = {"provider": provider} if provider else None
        return self._request("GET", "/api/library/shows", params=params)

    def get_show_episodes(self, show_id: str, params: Dict[str, Any]) -> Any:
        return self._request(
            "GET", f"/api/library/shows/{_seg(show_id)}/episodes", params=params
        )

    def trigger_sync(self, provider: Optional[str] = None) -> Any:
        body: Dict[str, Any] = {"provider": provider} if provider else {}
        data = self._request("POST", "/api/sync", json=body, timeout=30)
        return data if data is not None else {}
