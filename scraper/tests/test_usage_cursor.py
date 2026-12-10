import base64
import hashlib
import sys
from urllib.parse import parse_qs, urlparse

import pytest

import usage_cursor
from usage_cursor import (
    CursorAuthError,
    CursorUnavailable,
    TokenFile,
    dpapi_protect,
    dpapi_unprotect,
    fetch_usage,
    login_url,
    new_pkce,
    probe_refresh_chain,
    refresh_access_token,
    wait_for_login,
)


class FakeResponse:
    def __init__(self, status_code=200, body=None):
        self.status_code = status_code
        self._body = body

    def json(self):
        if self._body is None:
            raise ValueError("no json")
        return self._body


class FakeApi:
    """requests の差し替え。post(url, ...) を handler(url, kwargs) に回して呼び出しを記録する。"""

    def __init__(self, handler):
        self.handler = handler
        self.calls = []

    def post(self, url, **kwargs):
        self.calls.append((url, kwargs))
        return self.handler(url, kwargs)


def bearer(kwargs):
    return kwargs["headers"]["Authorization"].removeprefix("Bearer ")


def memory_token_file(tokens=None):
    box = {"tokens": tokens}

    class MemoryFile(TokenFile):
        def __init__(self):
            pass

        def load(self):
            return dict(box["tokens"]) if box["tokens"] else None

        def save(self, new_tokens):
            box["tokens"] = dict(new_tokens)

    return MemoryFile(), box


def test_token_file_roundtrip_and_unreadable_cases(tmp_path):
    f = TokenFile(str(tmp_path / "a.dat"), protect=lambda b: b[::-1], unprotect=lambda b: b[::-1])
    assert f.load() is None  # 無い
    f.save({"accessToken": "A", "refreshToken": "R"})
    assert f.load() == {"accessToken": "A", "refreshToken": "R"}
    (tmp_path / "a.dat").write_bytes(b"garbage")
    assert f.load() is None  # 壊れている(別ユーザーで復号できない等)
    f2 = TokenFile(str(tmp_path / "b.dat"), protect=lambda b: b, unprotect=lambda b: b)
    f2.save({"accessToken": "A"})  # refreshToken が無い
    assert f2.load() is None


@pytest.mark.skipif(sys.platform != "win32", reason="DPAPI は Windows のみ")
def test_real_dpapi_roundtrip_hides_plaintext():
    blob = dpapi_protect(b"secret-token-value")
    assert b"secret-token-value" not in blob
    assert dpapi_unprotect(blob) == b"secret-token-value"


def test_pkce_challenge_is_sha256_of_verifier_and_url_carries_the_params():
    pkce = new_pkce(rand=lambda n: bytes(range(n)), new_uuid=lambda: "u-1")
    digest = hashlib.sha256(pkce["verifier"].encode()).digest()
    assert pkce["challenge"] == base64.urlsafe_b64encode(digest).rstrip(b"=").decode()
    assert "=" not in pkce["verifier"]
    q = parse_qs(urlparse(login_url(pkce)).query)
    assert q == {"challenge": [pkce["challenge"]], "uuid": ["u-1"], "mode": ["login"], "redirectTarget": ["cli"]}


def test_wait_for_login_polls_through_404_until_approved():
    answers = iter([FakeResponse(404), FakeResponse(404), FakeResponse(200, {"accessToken": "A", "refreshToken": "R", "x": 1})])
    api = FakeApi(lambda url, kw: next(answers))
    pkce = {"uuid": "u", "verifier": "v", "challenge": "c"}
    assert wait_for_login(pkce, 5, api, sleep=lambda s: None) == {"accessToken": "A", "refreshToken": "R"}
    assert api.calls[0][1]["json"] == {"uuid": "u", "verifier": "v"}


def test_wait_for_login_gives_up_after_the_deadline_and_on_repeated_errors():
    clock = iter(range(0, 10_000, 100))
    api = FakeApi(lambda url, kw: FakeResponse(404))
    assert wait_for_login({"uuid": "u", "verifier": "v"}, 1, api, sleep=lambda s: None, monotonic=lambda: next(clock)) is None
    api = FakeApi(lambda url, kw: FakeResponse(500))
    with pytest.raises(CursorUnavailable):
        wait_for_login({"uuid": "u", "verifier": "v"}, 5, api, sleep=lambda s: None)


@pytest.mark.parametrize(
    "response, expected",
    [
        (FakeResponse(200, {"access_token": "N", "shouldLogout": False}), "N"),
        (FakeResponse(200, {"access_token": "N", "shouldLogout": True}), None),
        (FakeResponse(401, {}), None),
        (FakeResponse(400, {}), None),
        (FakeResponse(200, {}), None),
    ],
)
def test_refresh_access_token_reading(response, expected):
    assert refresh_access_token("R", FakeApi(lambda url, kw: response)) == expected


def test_refresh_server_error_is_unavailable_not_logout():
    with pytest.raises(CursorUnavailable):
        refresh_access_token("R", FakeApi(lambda url, kw: FakeResponse(503)))


USAGE = {"planUsage": {"totalPercentUsed": 10.0}}


def rpc_api(valid_tokens, refresh_returns=("A2",)):
    """valid_tokens の Bearer だけ 200、他は 401。/oauth/token は refresh_returns を順に返す(尽きたら 401)。"""
    refreshes = iter(refresh_returns)

    def handler(url, kw):
        if url.endswith("/oauth/token"):
            token = next(refreshes, None)
            return FakeResponse(200, {"access_token": token}) if token else FakeResponse(401, {})
        if bearer(kw) in valid_tokens:
            return FakeResponse(200, USAGE if "GetCurrentPeriodUsage" in url else {"planInfo": {"planName": "Pro"}})
        return FakeResponse(401, {})

    return FakeApi(handler)


def test_fetch_usage_without_login_is_auth_missing():
    f, _ = memory_token_file(None)
    with pytest.raises(CursorAuthError) as info:
        fetch_usage(f, rpc_api({"A"}))
    assert info.value.code == "auth_missing"


def test_fetch_usage_valid_token_does_not_refresh():
    f, box = memory_token_file({"accessToken": "A", "refreshToken": "R"})
    api = rpc_api({"A"})
    usage, plan = fetch_usage(f, api)
    assert usage == USAGE and plan == {"planInfo": {"planName": "Pro"}}
    assert not any(url.endswith("/oauth/token") for url, _ in api.calls)
    assert box["tokens"] == {"accessToken": "A", "refreshToken": "R"}


def test_fetch_usage_refreshes_once_on_401_and_keeps_refresh_token_unless_rolling():
    f, box = memory_token_file({"accessToken": "A", "refreshToken": "R"})
    fetch_usage(f, rpc_api({"A2"}))
    assert (box["tokens"]["accessToken"], box["tokens"]["refreshToken"]) == ("A2", "R")
    assert box["tokens"]["savedAt"]

    f, box = memory_token_file({"accessToken": "A", "refreshToken": "R", "rolling": True})
    fetch_usage(f, rpc_api({"A2"}))
    assert (box["tokens"]["accessToken"], box["tokens"]["refreshToken"]) == ("A2", "A2")


def test_fetch_usage_refresh_rejected_means_login_expired():
    f, box = memory_token_file({"accessToken": "A", "refreshToken": "R"})
    with pytest.raises(CursorAuthError) as info:
        fetch_usage(f, rpc_api(set(), refresh_returns=()))
    assert info.value.code == "auth_expired"
    assert box["tokens"]["accessToken"] == "A"  # 失敗したときに保存を壊さない


def test_fetch_usage_still_401_after_refresh_is_expired_and_server_error_is_unavailable():
    f, _ = memory_token_file({"accessToken": "A", "refreshToken": "R"})
    with pytest.raises(CursorAuthError):
        fetch_usage(f, rpc_api(set(), refresh_returns=("A2",)))
    f, _ = memory_token_file({"accessToken": "A", "refreshToken": "R"})
    with pytest.raises(CursorUnavailable):
        fetch_usage(f, FakeApi(lambda url, kw: FakeResponse(500, {})))


def test_probe_detects_a_rolling_chain():
    api = rpc_api({"A", "A2", "A3"}, refresh_returns=("A2", "A3"))
    result, saved = probe_refresh_chain({"accessToken": "A", "refreshToken": "R"}, api)
    assert result["refresh_with_refreshed_access"] is True and result["rpc_after_chain"] is True
    assert saved == {"accessToken": "A3", "refreshToken": "A3", "rolling": True}
    assert "A3" not in str(result) and "R" not in result.values()  # 結果にトークンを入れない


def test_probe_without_rolling_keeps_the_original_refresh_token():
    # 1回目は A2、A2 を渡した2回目は拒否、R をもう一度渡した3回目は A2b。
    answers = iter(["A2", None, "A2b"])

    def handler(url, kw):
        if url.endswith("/oauth/token"):
            token = next(answers)
            return FakeResponse(200, {"access_token": token}) if token else FakeResponse(401, {})
        return FakeResponse(200, USAGE)

    result, saved = probe_refresh_chain({"accessToken": "A", "refreshToken": "R"}, FakeApi(handler))
    assert result["refresh_with_refreshed_access"] is False
    assert result["refresh_with_issued_refresh_again"] is True
    assert saved == {"accessToken": "A2b", "refreshToken": "R", "rolling": False}


def test_probe_stops_when_the_first_refresh_is_rejected():
    result, saved = probe_refresh_chain({"accessToken": "A", "refreshToken": "R"}, rpc_api({"A"}, refresh_returns=()))
    assert result["refresh_with_issued_refresh"] is False
    assert saved == {"accessToken": "A", "refreshToken": "R"}


def test_module_never_puts_tokens_in_exceptions():
    err = CursorUnavailable("oauth/token が HTTP 503 を返しました")
    assert "eyJ" not in str(err)
    assert usage_cursor.API.startswith("https://api2.cursor.sh")
