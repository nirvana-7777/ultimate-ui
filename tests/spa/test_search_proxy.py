BE = "http://backend.internal:7777"


def test_query_and_cursor_are_forwarded(client, requests_mock):
    m = requests_mock.get(
        f"{BE}/api/providers/joyn/vod/search", json={"entries": []}
    )
    assert client.get("/api/search/joyn?q=tatort&cursor=abc").status_code == 200
    assert m.last_request.qs == {"q": ["tatort"], "cursor": ["abc"]}


def test_rejects_bad_input(client):
    assert client.get("/api/search/joyn").status_code == 400
    assert client.get("/api/search/joyn?q=%20").status_code == 400
    assert client.get("/api/search/joyn?q=" + "x" * 201).status_code == 400
    assert client.get("/api/search/..?q=a").status_code == 400
