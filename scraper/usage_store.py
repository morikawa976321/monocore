"""
利用枠の保存先(Supabase の public.usage_windows)への書き込み。articles の ArticleStore と同じ作法
(PostgREST を requests で直接叩く。認証情報は store.load_env_config が `~/.monocore/config.json` から読む)。

成功した回は、値と observed_at・attempted_at を upsert し、last_error を空に戻す。
失敗した回は値を触らず、そのサービスの行の attempted_at と last_error だけを書く
(値を 0 にしない。画面が「不明」「古い」を出せるよう observed_at を動かさない)。
"""

import json

import requests

from store import TIMEOUT_SECONDS, StoreError

TABLE = "usage_windows"

# last_error に入れてよい分類コード(例外の文面は入れない。トークンや出力の断片が載りうる)。
ERROR_CODES = ("auth_missing", "auth_expired", "unavailable", "parse_failed", "error")


class UsageStore:
    def __init__(self, url, service_key, session=None, timeout=TIMEOUT_SECONDS):
        self._endpoint = f"{url.rstrip('/')}/rest/v1/{TABLE}"
        self._headers = {
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Content-Type": "application/json",
        }
        self._session = session or requests.Session()
        self._timeout = timeout

    def _check(self, response, what):
        if response.status_code >= 400:
            # response.text にキーは含まれない(キーはヘッダにしか無い)。
            raise StoreError(f"{what} に失敗しました: HTTP {response.status_code} {response.text}")

    def upsert_windows(self, rows, now_iso):
        """読めた窓を (service, window_key) 単位で upsert する。書いた行数を返す。

        PostgREST は一括 INSERT の全オブジェクトでキー集合が一致しないと 400(PGRST102)になるので、
        値が無い列も null で必ず埋める。
        """
        if not rows:
            return 0
        payload = [
            {
                "service": row["service"],
                "window_key": row["window_key"],
                "used_percent": row["used_percent"],
                "resets_at": row.get("resets_at"),
                "observed_at": now_iso,
                "attempted_at": now_iso,
                "last_error": None,
                "detail": row.get("detail") or {},
            }
            for row in rows
        ]
        response = self._session.post(
            self._endpoint,
            params={"on_conflict": "service,window_key"},
            headers={**self._headers, "Prefer": "resolution=merge-duplicates,return=minimal"},
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            timeout=self._timeout,
        )
        self._check(response, "利用枠の保存")
        return len(payload)

    def mark_failed(self, service, code, now_iso):
        """そのサービスの既存の行に、取れなかった事実だけを書く。"""
        if code not in ERROR_CODES:
            raise ValueError(f"未定義のエラーコード: {code}")
        response = self._session.patch(
            self._endpoint,
            params={"service": f"eq.{service}"},
            headers={**self._headers, "Prefer": "return=minimal"},
            data=json.dumps({"attempted_at": now_iso, "last_error": code}).encode("utf-8"),
            timeout=self._timeout,
        )
        self._check(response, "利用枠の失敗の記録")
