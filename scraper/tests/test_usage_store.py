import json

import pytest

from store import StoreError
from usage_store import UsageStore

NOW = "2026-12-10T07:09:00Z"


class FakeResponse:
    def __init__(self, status_code=201, text=""):
        self.status_code = status_code
        self.text = text


class FakeSession:
    def __init__(self, response=None):
        self.response = response or FakeResponse()
        self.calls = []

    def post(self, url, params=None, headers=None, data=None, timeout=None):
        self.calls.append(("POST", url, params, headers, json.loads(data)))
        return self.response

    def patch(self, url, params=None, headers=None, data=None, timeout=None):
        self.calls.append(("PATCH", url, params, headers, json.loads(data)))
        return self.response


def row(key, resets=None, **extra):
    return {"service": "claude", "window_key": key, "used_percent": 12.5, "resets_at": resets, **extra}


def test_upsert_fills_every_key_so_postgrest_accepts_the_batch():
    session = FakeSession()
    # 片方は resets_at・detail が無い行。キー集合が揃わないと PostgREST は PGRST102 で 400 にする。
    count = UsageStore("http://x", "k", session).upsert_windows(
        [row("week_all", "2026-12-10T09:00:00Z", detail={"a": 1}), {"service": "agy", "window_key": "3p_5h", "used_percent": 0.0}],
        NOW,
    )
    method, url, params, headers, payload = session.calls[0]
    assert count == 2 and method == "POST"
    assert url == "http://x/rest/v1/usage_windows"
    assert params == {"on_conflict": "service,window_key"}
    assert "merge-duplicates" in headers["Prefer"]
    assert len({tuple(sorted(r)) for r in payload}) == 1
    assert payload[1]["resets_at"] is None and payload[1]["detail"] == {}
    assert all(r["observed_at"] == NOW and r["attempted_at"] == NOW and r["last_error"] is None for r in payload)


def test_upsert_with_no_rows_does_not_call():
    session = FakeSession()
    assert UsageStore("http://x", "k", session).upsert_windows([], NOW) == 0
    assert session.calls == []


def test_http_error_raises_store_error_without_the_key():
    session = FakeSession(FakeResponse(400, "bad"))
    with pytest.raises(StoreError) as info:
        UsageStore("http://x", "SECRET-KEY", session).upsert_windows([row("week_all")], NOW)
    assert "SECRET-KEY" not in str(info.value)


def test_mark_failed_touches_only_the_attempt_columns_of_that_service():
    session = FakeSession(FakeResponse(204))
    UsageStore("http://x", "k", session).mark_failed("cursor", "auth_expired", NOW)
    method, _, params, _, payload = session.calls[0]
    assert method == "PATCH" and params == {"service": "eq.cursor"}
    assert payload == {"attempted_at": NOW, "last_error": "auth_expired"}  # 値(used_percent)や observed_at は動かさない


def test_mark_failed_rejects_free_text_codes():
    with pytest.raises(ValueError):
        UsageStore("http://x", "k", FakeSession()).mark_failed("cursor", "Bearer eyJ-leaked-token", NOW)
