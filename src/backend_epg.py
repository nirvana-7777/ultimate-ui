"""EPG from the Ultimate Backend, for installations without WebEPG (EPG_SOURCE=backend).

Translates the backend's channel and programme JSON into the shape the frontend
already gets from WebEPG, so the React code does not need to know the source.
"""

from datetime import datetime, timezone
from typing import Any, Dict, List

from .api_client import UltimateBackendClient, UpstreamError, _seg

# The backend's default is 100, which a full day of short programmes can exceed.
PROGRAM_LIMIT = 500

# backend field -> frontend (WebEPG) field
_RENAMED = {"episode_name": "subtitle", "icon": "icon_url", "cast": "actors"}


def _iso(epoch: Any) -> str:
    return datetime.fromtimestamp(int(epoch), tz=timezone.utc).isoformat()


def to_program(channel_id: str, entry: Dict[str, Any]) -> Dict[str, Any]:
    program = {_RENAMED.get(key, key): value for key, value in entry.items()}
    start = program.pop("start")
    end = program.pop("end")
    program["start_time"] = _iso(start)
    program["end_time"] = _iso(end)
    # Unique per broadcast: program_id can repeat when a programme is re-aired.
    program["id"] = f"{channel_id}_{int(start)}"
    return program


def get_programs(
    client: UltimateBackendClient,
    provider: str,
    channel_id: str,
    start: str,
    end: str,
) -> List[Dict[str, Any]]:
    try:
        data = client._request(
            "GET",
            f"/api/providers/{_seg(provider)}/channels/{_seg(channel_id)}/epg",
            params={"start": start, "end": end, "limit": PROGRAM_LIMIT},
        )
    except UpstreamError as e:
        if e.status == 416:  # outside the provider's EPG window: no data, no error
            return []
        raise
    entries = data.get("programs") if isinstance(data, dict) else None
    if not isinstance(entries, list):
        raise UpstreamError(
            client.service_name,
            "Ultimate Backend returned an unexpected program list",
        )
    return [
        to_program(channel_id, e)
        for e in entries
        if e.get("start") is not None and e.get("end") is not None
    ]


def get_channels(client: UltimateBackendClient) -> List[Dict[str, Any]]:
    """Channels of all enabled providers.

    The frontend keys channels by id alone, so for an id that several providers
    use, only the first one is listed. The per-provider view is not affected.
    """
    data = client.get_providers()
    providers = data.get("providers", []) if isinstance(data, dict) else data
    channels: Dict[str, Dict[str, Any]] = {}
    failed = None
    for provider in providers or []:
        name = provider.get("name") or provider.get("id")
        if not name or provider.get("enabled") is False:
            continue
        try:
            listing = client.get_provider_channels(name)
        except UpstreamError as e:
            failed = e
            continue
        for ch in (listing or {}).get("channels", []):
            cid = ch.get("Id") or ch.get("id")
            if cid is None or str(cid) in channels:
                continue
            title = ch.get("Name") or ch.get("name") or str(cid)
            channels[str(cid)] = {
                "id": str(cid),
                "name": str(cid),
                "display_name": title,
                "icon_url": ch.get("LogoUrl") or ch.get("logo_url"),
                "provider": name,
            }
    if not channels and failed:
        raise failed
    return list(channels.values())
