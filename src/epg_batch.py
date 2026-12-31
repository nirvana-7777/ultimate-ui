"""Programmes of several channels in one call, from WebEPG or the Ultimate Backend.

The result maps channel id to programme list. A channel that is missing could
not be loaded (the frontend may retry it); an empty list means "no data".
"""

from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Dict, List

from . import backend_epg
from .api_client import UltimateBackendClient, UpstreamError, WebEPGClient, _seg

Programs = Dict[str, List[Dict[str, Any]]]


def _one_by_one(channels: List[str], load: Callable[[str], List[Dict]]) -> Programs:
    def attempt(channel):
        try:
            return channel, load(channel), None
        except UpstreamError as e:
            return channel, None, e

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(attempt, channels))
    loaded = {channel: programs for channel, programs, error in results if not error}
    if not loaded and results:
        raise results[0][2]
    return loaded


def from_webepg(client: WebEPGClient, channels, start, end, provider=None) -> Programs:
    params = {"channel": channels, "start": start, "end": end}
    if provider:
        params["provider"] = provider
    try:
        data = client._request("GET", "/api/v1/programs", params=params)
    except UpstreamError as e:
        if e.status != 404:
            raise
        # WebEPG without the batch endpoint
        return _one_by_one(
            channels,
            lambda c: client.get_channel_programs(c, start, end, provider=provider),
        )
    programs = data.get("programs") if isinstance(data, dict) else None
    if not isinstance(programs, dict):
        raise UpstreamError(
            client.service_name, "WebEPG returned an unexpected program list"
        )
    return programs


def from_backend(
    client: UltimateBackendClient, channels, start, end, provider
) -> Programs:
    def single(channel):
        return backend_epg.get_programs(client, provider, channel, start, end)

    # The grid takes a comma-separated list.
    if any("," in c for c in channels):
        return _one_by_one(channels, single)
    try:
        data = client._request(
            "GET",
            f"/api/providers/{_seg(provider)}/epg/grid",
            params={
                "channels": ",".join(channels),
                "start_time": start,
                "end_time": end,
            },
        )
    except UpstreamError as e:
        if e.status == 416:
            return {c: [] for c in channels}
        # One failing channel can fail the whole grid: isolate it.
        return _one_by_one(channels, single)
    grid = data.get("grid") if isinstance(data, dict) else None
    if not isinstance(grid, dict):
        raise UpstreamError(
            client.service_name, "Ultimate Backend returned an unexpected grid"
        )
    return {
        c: [
            backend_epg.to_program(c, e)
            for e in grid[c]
            if e.get("start") is not None and e.get("end") is not None
        ]
        for c in channels
        if c in grid
    }
