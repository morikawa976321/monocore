"""
cursor の利用枠を取る(専用ログイン + Bearer で DashboardService の RPC)。

■ 方式の根拠(2026-12-10 に実測。docs/usage-monitor-research.md「案A」)
    - ログインは cursor の CLI と同じ PKCE(`cursor.com/loginDeepControl` を人が開いて承認 →
      `POST api2.cursor.sh/auth/poll` でトークンを受け取る)。承認は人が1回やる必要がある。
    - 受け取るのは従来形式の JWT(有効 60 日)。`session_rt_`/DPoP ではないので素の Bearer で
      `GetCurrentPeriodUsage` が通る。更新は `POST /oauth/token`(client_id なし)。
    - CLI 本体のログイン(OS のシークレットストア・DPoP 束縛・更新で回転)には**触れない**。
      別のセッションを自前で作る。本体の認証ファイルを読んで流用すると、更新の回転で本体のログインを壊しうる。

■ トークンの置き場
    `~/.monocore/cursor-usage-auth.dat`。Windows の DPAPI(ユーザー単位)で暗号化した JSON。リポジトリ・
    docs・Supabase には置かない。**トークンはログにも例外メッセージにも出さない**(このモジュールの例外は
    HTTP ステータスと分類コードだけを持つ)。

■ 更新の連鎖(rolling)
    更新の応答は access_token だけで、refresh_token は返らない。次の更新で何を refresh_token として渡すかは
    `cursor-login --probe` で実測して、結果を保存ファイルの `rolling` に持つ(True なら更新で得た access_token が
    次の refresh_token。False なら最初の refreshToken を使い続ける)。
"""

import base64
import hashlib
import json
import os
import time
import uuid as uuidlib
from datetime import datetime, timezone

import requests

API = "https://api2.cursor.sh"
LOGIN_URL = "https://cursor.com/loginDeepControl"
TIMEOUT_SECONDS = 20
# DPAPI の追加エントロピー(他のアプリが同じユーザーで復号するのを手間にする程度のもの。秘密ではない)。
_ENTROPY = b"monocore-usage-cursor"
DEFAULT_AUTH_PATH = os.path.join(os.path.expanduser("~"), ".monocore", "cursor-usage-auth.dat")


class CursorAuthError(Exception):
    """ログインが無い・失効している。code は usage_windows.last_error の分類コード。"""

    def __init__(self, code):
        super().__init__(code)
        self.code = code


class CursorUnavailable(Exception):
    """通信・サーバーの失敗(再試行すれば直りうる)。メッセージにトークンを含めない。"""


# --- DPAPI ------------------------------------------------------------------

def _data_blob(data):
    import ctypes
    from ctypes import wintypes

    class DataBlob(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    buf = ctypes.create_string_buffer(data, len(data))
    return DataBlob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char))), buf, DataBlob


def _dpapi(data, protect):
    import ctypes

    blob_in, keep_in, DataBlob = _data_blob(data)
    entropy, keep_entropy, _ = _data_blob(_ENTROPY)
    out = DataBlob()
    crypt32, kernel32 = ctypes.windll.crypt32, ctypes.windll.kernel32
    ui_forbidden = 0x1  # CRYPTPROTECT_UI_FORBIDDEN: タスクスケジューラ下で確認ダイアログを出さない
    if protect:
        ok = crypt32.CryptProtectData(
            ctypes.byref(blob_in), "monocore usage", ctypes.byref(entropy), None, None, ui_forbidden, ctypes.byref(out)
        )
    else:
        ok = crypt32.CryptUnprotectData(
            ctypes.byref(blob_in), None, ctypes.byref(entropy), None, None, ui_forbidden, ctypes.byref(out)
        )
    del keep_in, keep_entropy
    if not ok:
        raise OSError("DPAPI の暗号化/復号に失敗しました")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        kernel32.LocalFree(out.pbData)


def dpapi_protect(data):
    return _dpapi(data, True)


def dpapi_unprotect(blob):
    return _dpapi(blob, False)


class TokenFile:
    def __init__(self, path=DEFAULT_AUTH_PATH, protect=dpapi_protect, unprotect=dpapi_unprotect):
        self.path = path
        self._protect, self._unprotect = protect, unprotect

    def load(self):
        """保存済みのトークン dict。無い・読めないなら None。"""
        try:
            with open(self.path, "rb") as f:
                blob = f.read()
            data = json.loads(self._unprotect(blob).decode("utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(data, dict) or not data.get("accessToken") or not data.get("refreshToken"):
            return None
        return data

    def save(self, tokens):
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        blob = self._protect(json.dumps(tokens).encode("utf-8"))
        tmp = self.path + ".tmp"
        with open(tmp, "wb") as f:
            f.write(blob)
        os.replace(tmp, self.path)


# --- ログイン(PKCE) ----------------------------------------------------------

def _b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def new_pkce(rand=os.urandom, new_uuid=lambda: str(uuidlib.uuid4())):
    verifier = _b64url(rand(32))
    challenge = _b64url(hashlib.sha256(verifier.encode("ascii")).digest())
    return {"verifier": verifier, "challenge": challenge, "uuid": new_uuid()}


def login_url(pkce):
    from urllib.parse import urlencode

    query = urlencode(
        {"challenge": pkce["challenge"], "uuid": pkce["uuid"], "mode": "login", "redirectTarget": "cli"}
    )
    return f"{LOGIN_URL}?{query}"


def wait_for_login(pkce, minutes, session=None, sleep=time.sleep, monotonic=time.monotonic):
    """承認されるまで /auth/poll を待つ。承認前は 404。トークン dict(accessToken・refreshToken)か None(時間切れ)。"""
    session = session or requests
    deadline = monotonic() + minutes * 60
    odd = 0
    while monotonic() < deadline:
        try:
            response = session.post(
                f"{API}/auth/poll",
                json={"uuid": pkce["uuid"], "verifier": pkce["verifier"]},
                timeout=TIMEOUT_SECONDS,
            )
        except requests.RequestException:
            response = None
        if response is not None and response.status_code == 200:
            body = response.json()
            if body.get("accessToken") and body.get("refreshToken"):
                return {"accessToken": body["accessToken"], "refreshToken": body["refreshToken"]}
            raise CursorUnavailable("auth/poll の応答にトークンがありません")
        if response is not None and response.status_code != 404:
            odd += 1
            if odd >= 3:
                raise CursorUnavailable(f"auth/poll が HTTP {response.status_code} を続けて返しました")
        else:
            odd = 0
        sleep(2)
    return None


# --- 更新・RPC -----------------------------------------------------------------

def refresh_access_token(refresh_token, session=None):
    """新しい access_token を返す。拒否されたら None。通信・サーバーの失敗は CursorUnavailable。"""
    session = session or requests
    try:
        response = session.post(
            f"{API}/oauth/token",
            json={"grant_type": "refresh_token", "refresh_token": refresh_token},
            timeout=TIMEOUT_SECONDS,
        )
    except requests.RequestException as e:
        raise CursorUnavailable(f"oauth/token への接続に失敗しました: {type(e).__name__}") from None
    if response.status_code in (400, 401, 403):
        return None
    if response.status_code != 200:
        raise CursorUnavailable(f"oauth/token が HTTP {response.status_code} を返しました")
    body = response.json()
    if body.get("shouldLogout") or not body.get("access_token"):
        return None
    return body["access_token"]


def call_dashboard(method, access_token, session=None):
    """DashboardService の RPC。(HTTP ステータス, JSON か None)を返す。"""
    session = session or requests
    try:
        response = session.post(
            f"{API}/aiserver.v1.DashboardService/{method}",
            headers={"Authorization": f"Bearer {access_token}", "Connect-Protocol-Version": "1"},
            json={},
            timeout=TIMEOUT_SECONDS,
        )
    except requests.RequestException as e:
        raise CursorUnavailable(f"{method} への接続に失敗しました: {type(e).__name__}") from None
    try:
        body = response.json()
    except ValueError:
        body = None
    return response.status_code, body


def _stamp(tokens):
    return {**tokens, "savedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}


def fetch_usage(token_file, session=None):
    """(GetCurrentPeriodUsage の JSON, GetPlanInfo の JSON か None)。

    401 のときだけ1回更新して取り直す。更新が拒否されたら CursorAuthError('auth_expired')。
    """
    tokens = token_file.load()
    if tokens is None:
        raise CursorAuthError("auth_missing")
    status, usage = call_dashboard("GetCurrentPeriodUsage", tokens["accessToken"], session)
    if status == 401:
        new_access = refresh_access_token(tokens["refreshToken"], session)
        if new_access is None:
            raise CursorAuthError("auth_expired")
        tokens = {**tokens, "accessToken": new_access}
        if tokens.get("rolling"):
            tokens["refreshToken"] = new_access
        token_file.save(_stamp(tokens))
        status, usage = call_dashboard("GetCurrentPeriodUsage", tokens["accessToken"], session)
        if status == 401:
            raise CursorAuthError("auth_expired")
    if status != 200 or not isinstance(usage, dict):
        raise CursorUnavailable(f"GetCurrentPeriodUsage が HTTP {status} を返しました")
    try:
        plan_status, plan = call_dashboard("GetPlanInfo", tokens["accessToken"], session)
    except CursorUnavailable:
        plan_status, plan = 0, None
    return usage, plan if plan_status == 200 else None


# --- 更新の連鎖の実測(cursor-login --probe) ------------------------------------

def probe_refresh_chain(tokens, session=None):
    """更新の連鎖を実測して (結果 dict, 保存するトークン dict) を返す。結果は真偽値だけ(トークンは入れない)。

    1. 最初の refreshToken(R)で更新 → access_token A2。
    2. A2 を refresh_token として渡して更新できるか(rolling)。できれば以後は更新で得た access_token を
       次の refresh_token にする。
    3. できなければ、R をもう一度使えるか(R が使い回せるか)を見る。
    再利用の検知で連鎖ごと失効する実装もありうるので、2 が通ったときは 3 を試さない。
    """
    result = {"access_equals_refresh": tokens["accessToken"] == tokens["refreshToken"]}
    status, _ = call_dashboard("GetCurrentPeriodUsage", tokens["accessToken"], session)
    result["rpc_with_issued_access"] = status == 200

    a2 = refresh_access_token(tokens["refreshToken"], session)
    result["refresh_with_issued_refresh"] = a2 is not None
    if a2 is None:
        return result, tokens
    result["rpc_with_refreshed_access"] = call_dashboard("GetCurrentPeriodUsage", a2, session)[0] == 200
    result["rpc_with_issued_access_after_refresh"] = (
        call_dashboard("GetCurrentPeriodUsage", tokens["accessToken"], session)[0] == 200
    )

    a3 = refresh_access_token(a2, session)
    result["refresh_with_refreshed_access"] = a3 is not None
    if a3 is not None:
        result["rpc_after_chain"] = call_dashboard("GetCurrentPeriodUsage", a3, session)[0] == 200
        return result, {"accessToken": a3, "refreshToken": a3, "rolling": True}

    a2b = refresh_access_token(tokens["refreshToken"], session)
    result["refresh_with_issued_refresh_again"] = a2b is not None
    latest = a2b or a2
    return result, {"accessToken": latest, "refreshToken": tokens["refreshToken"], "rolling": False}
