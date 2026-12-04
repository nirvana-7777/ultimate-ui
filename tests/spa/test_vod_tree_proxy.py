BE = "http://backend.internal:7777"


def test_root_of_a_provider(client, requests_mock):
    m = requests_mock.get(
        f"{BE}/api/providers/joyn/vod",
        json={"provider": "joyn", "entries": [{"type": "vod_category", "id": "a"}]},
    )
    r = client.get("/api/vod-tree/joyn")
    assert r.status_code == 200 and r.json["entries"][0]["id"] == "a"
    assert m.last_request.qs == {}


def test_node_id_keeps_its_slashes_and_encodes_the_rest(client, requests_mock):
    m = requests_mock.get(
        f"{BE}/api/providers/rtlplus/vod/video-tv/lane%3A1", json={"entries": []}
    )
    assert client.get("/api/vod-tree/rtlplus/video-tv/lane:1").status_code == 200
    assert m.called


def test_cursor_and_size_are_forwarded(client, requests_mock):
    m = requests_mock.get(f"{BE}/api/providers/joyn/vod/x", json={"entries": []})
    assert client.get("/api/vod-tree/joyn/x?cursor=abc&size=30").status_code == 200
    assert m.last_request.qs == {"cursor": ["abc"], "size": ["30"]}


def test_rejects_bad_input(client):
    assert client.get("/api/vod-tree/..").status_code == 400
    assert client.get("/api/vod-tree/joyn/a/../channels").status_code == 400
    assert client.get("/api/vod-tree/joyn/x?size=0").status_code == 400
    assert client.get("/api/vod-tree/joyn/x?size=abc").status_code == 400
    assert client.get("/api/vod-tree/joyn/x?cursor=" + "c" * 3000).status_code == 400


def test_passes_upstream_404(client, requests_mock):
    requests_mock.get(
        f"{BE}/api/providers/nope/vod",
        status_code=404,
        json={"error": "Provider not found"},
    )
    assert client.get("/api/vod-tree/nope").status_code == 404
