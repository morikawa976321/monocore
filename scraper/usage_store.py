"""
利用枠の保存先(Supabase の public.usage_windows)への書き込み。articles の ArticleStore と同じ作法
(PostgREST を requests で直接叩く。認証情報は store.load_env_config が `~/.monocore/config.json` から読む)。

成功した回は、値と observed_at・attempted_at を upsert し、last_error を空に戻す。
失敗した回は値を触らず、そのサービスの行の attempted_at と last_error だけを書く
(値を 0 にしない。画面が「不明」「古い」を出せるよう observed_at を動かさない)。
一度も成功していないサービスは書き込み先の行が無いので、値が NULL の印の行(no_data)に理由を置き、
初めて成功したときに消す。
"""

import json

import requests

from store import TIMEOUT_SECONDS, StoreError

TABLE = "usage_windows"

# 一度も成功していないサービスに置く、値が無い印の行の window_key(migration のコメントと対)。
NO_DATA_KEY = "no_data"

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
        # 初めて成功したサービスの「値が無い」印の行(mark_failed が置く)は、もう要らない。
        for service in sorted({row["service"] for row in rows}):
            response = self._session.delete(
                self._endpoint,
                params={"service": f"eq.{service}", "used_percent": "is.null"},
                headers={**self._headers, "Prefer": "return=minimal"},
                timeout=self._timeout,
            )
            self._check(response, "利用枠の印の行の削除")
        return len(payload)

    def mark_failed(self, service, code, now_iso):
        """取れなかった事実だけを書く。既存の行があればその attempted_at と last_error だけを更新する。

        そのサービスが一度も成功していない(行が無い)ときは、値が NULL の印の行(window_key=no_data)を置く。
        置かないと、ログイン前の cursor の auth_missing が DB のどこにも残らない。
        """
        if code not in ERROR_CODES:
            raise ValueError(f"未定義のエラーコード: {code}")
        response = self._session.patch(
            self._endpoint,
            params={"service": f"eq.{service}", "select": "window_key"},
            headers={**self._headers, "Prefer": "return=representation"},
            data=json.dumps({"attempted_at": now_iso, "last_error": code}).encode("utf-8"),
            timeout=self._timeout,
        )
        self._check(response, "利用枠の失敗の記録")
        if response.json():
            return
        marker = {
            "service": service,
            "window_key": NO_DATA_KEY,
            "used_percent": None,
            "resets_at": None,
            "observed_at": None,
            "attempted_at": now_iso,
            "last_error": code,
            "detail": {},
        }
        # PATCH と POST の間に別の実行が成功の行を書いても、on_conflict で壊れない(同じ印の行にだけ当たる)。
        response = self._session.post(
            self._endpoint,
            params={"on_conflict": "service,window_key"},
            headers={**self._headers, "Prefer": "resolution=merge-duplicates,return=minimal"},
            data=json.dumps(marker).encode("utf-8"),
            timeout=self._timeout,
        )
        self._check(response, "利用枠の印の行の保存")
