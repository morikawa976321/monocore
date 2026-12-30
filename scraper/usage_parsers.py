"""
利用枠の出力(claude / agy / cursor)を usage_windows の行へ直す。副作用なし。

取り方と実測の根拠は docs/usage-monitor-research.md。ここは**外部の出力の形が変わると静かに壊れる境界**なので、
読めない形は黙って 0 にせず ParseError にして、呼び出し側が last_error に記録できるようにする。

行の形(dict): service, window_key, used_percent(0〜100 の「使った割合」), resets_at(UTC の ISO 文字列か None), detail。
observed_at / attempted_at / last_error は書き込む側(run_usage.py)が足す。
"""

import re
from datetime import datetime, timedelta, timezone

try:
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
except ImportError:  # pragma: no cover - 3.9 未満は対象外
    ZoneInfo = None
    ZoneInfoNotFoundError = Exception


class ParseError(Exception):
    """出力から1行も読めなかった、または形が想定と違う。"""


def to_utc_iso(moment):
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# --- claude ---------------------------------------------------------------

MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
_RESETS = re.compile(
    r"resets\s+(?:(?P<mon>[A-Z][a-z]{2})\s+(?P<day>\d{1,2}),?\s*(?:at\s+)?)?"
    r"(?P<hour>\d{1,2})(?::(?P<min>\d{2}))?\s*(?P<ampm>am|pm)"
    r"(?:\s*\((?P<tz>[^)]+)\))?",
    re.IGNORECASE,
)
_CLAUDE_LINES = (
    ("session_5h", re.compile(r"Current session:\s*(?P<pct>[\d.]+)%\s*used(?P<rest>[^\n]*)")),
    ("week_all", re.compile(r"Current week \(all models\):\s*(?P<pct>[\d.]+)%\s*used(?P<rest>[^\n]*)")),
    ("week_fable", re.compile(r"Current week \(Fable\):\s*(?P<pct>[\d.]+)%\s*used(?P<rest>[^\n]*)")),
)


def _resolve_tz(name, local_tz):
    if name and ZoneInfo is not None:
        try:
            return ZoneInfo(name.strip())
        except (ZoneInfoNotFoundError, ValueError, OSError):
            pass
    # Windows の Python は tz データを持たない(実測 2026-12-10)。claude は PC のローカル時刻で出すので、
    # 名前を引けないときはマシンのローカル時刻とみなす。
    return local_tz or datetime.now().astimezone().tzinfo


def parse_resets(text, now, local_tz=None):
    """`resets Dec 10, 6pm (Asia/Tokyo)` を UTC の datetime にする。読めなければ None。

    実測した形は週次の「月 日, 時(am/pm) (タイムゾーン)」だけ(年なし)。5時間枠のリセットは
    0% のとき出ないため形を観測できていないので、「日付なし(時刻だけ)」も受ける。
    日付なしは now より後の最も近いその時刻、日付ありは年を now に最も近くなるよう補う。
    """
    m = _RESETS.search(text)
    if not m:
        return None
    hour = int(m["hour"]) % 12 + (12 if m["ampm"].lower() == "pm" else 0)
    minute = int(m["min"] or 0)
    tz = _resolve_tz(m["tz"], local_tz)
    now_local = now.astimezone(tz)
    if m["mon"]:
        if m["mon"] not in MONTHS:
            return None
        month = MONTHS.index(m["mon"]) + 1
        candidates = []
        for year in (now_local.year - 1, now_local.year, now_local.year + 1):
            try:
                candidates.append(datetime(year, month, int(m["day"]), hour, minute, tzinfo=tz))
            except ValueError:
                continue
        if not candidates:
            return None
        return min(candidates, key=lambda c: abs(c - now_local)).astimezone(timezone.utc)
    candidate = now_local.replace(hour=hour, minute=minute, second=0, microsecond=0)
    if candidate <= now_local:
        candidate += timedelta(days=1)
    return candidate.astimezone(timezone.utc)


def parse_claude_usage(text, now, local_tz=None):
    """`claude -p "/usage"` の result 文面を行にする。1行も読めなければ ParseError。"""
    rows = []
    for key, pattern in _CLAUDE_LINES:
        m = pattern.search(text)
        if not m:
            continue
        resets = parse_resets(m["rest"], now, local_tz)
        rows.append(
            {
                "service": "claude",
                "window_key": key,
                "used_percent": float(m["pct"]),
                "resets_at": to_utc_iso(resets) if resets else None,
                "detail": {},
            }
        )
    if not rows:
        raise ParseError("claude の /usage から使用率の行を読めませんでした")
    return rows


# --- agy ------------------------------------------------------------------

_AGY_KEYS = {
    "gemini-weekly": "gemini_week",
    "gemini-5h": "gemini_5h",
    "3p-weekly": "3p_week",
    "3p-5h": "3p_5h",
}


def parse_agy_usage(payload):
    """`agy usage --json` の JSON(dict)を行にする。

    元は残量率(0〜1)なので 100 − 残量×100 の「使った割合」に直す。
    5時間枠が 100% 残のとき reset_time は「呼んだ時刻の5時間後」で意味が無い(実測 2026-12-10。
    3p-5h はそもそも欠ける)ので、その窓の resets_at は None にする。

    `disabled: true` の窓は行にしない。週の枠を使い切ると agy は5時間枠を無効にし、残量率 1 を返す(実測 2026-12-30)。
    そのまま直すと「0% 使用」になり、使えない枠が空いて見える。行を書かなければ observed_at が古いまま残り、
    画面は最後の収集に無い窓として出さない(src/lib/usage/cards.ts の buildUsageCards)。agy の CLI もこの窓を出さない。
    """
    try:
        groups = payload["command"]["data"]["groups"]
    except (KeyError, TypeError):
        raise ParseError("agy usage の JSON に command.data.groups がありません") from None
    rows = []
    for group in groups or []:
        for bucket in group.get("buckets") or []:
            key = _AGY_KEYS.get(bucket.get("id"))
            fraction = bucket.get("remaining_fraction")
            if key is None or not isinstance(fraction, (int, float)) or isinstance(fraction, bool):
                continue
            if bucket.get("disabled") is True:
                continue
            used = min(100.0, max(0.0, (1.0 - float(fraction)) * 100.0))
            reset_time = bucket.get("reset_time") or None
            if bucket.get("window") == "5h" and fraction >= 1:
                reset_time = None
            rows.append(
                {
                    "service": "agy",
                    "window_key": key,
                    "used_percent": used,
                    "resets_at": reset_time,
                    "detail": {"remaining_fraction": float(fraction), "group": group.get("name")},
                }
            )
    if not rows:
        raise ParseError("agy usage の JSON から枠を1つも読めませんでした")
    return rows


# --- cursor ---------------------------------------------------------------

def _ms_to_iso(value):
    try:
        ms = int(value)
    except (TypeError, ValueError):
        return None
    if ms <= 0:
        return None
    return to_utc_iso(datetime.fromtimestamp(ms / 1000, tz=timezone.utc))


def _number(value):
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def parse_cursor_usage(payload, plan_info=None):
    """`GetCurrentPeriodUsage` の JSON(dict)を行にする。plan_info は `GetPlanInfo` の JSON(任意)。

    率は CLI の `/usage` と同じ planUsage.totalPercentUsed を使う。無いときだけ CLI と同じく
    includedSpend / limit × 100。**totalSpend / limit は使わない**(bonusSpend を含み、実測で
    1871% になって CLI の表示 76% と合わない)。auto・api の率は、サーバーが返したときだけ行にする
    (無いものを 0 とは書かない)。生の金額は total の行の detail に残す。
    """
    plan = payload.get("planUsage") if isinstance(payload, dict) else None
    if not isinstance(plan, dict):
        raise ParseError("cursor の応答に planUsage がありません(プランによっては取れない形)")
    total = _number(plan.get("totalPercentUsed"))
    if total is None:
        limit, included = _number(plan.get("limit")), _number(plan.get("includedSpend"))
        total = included / limit * 100 if limit and limit > 0 and included is not None else None
    if total is None:
        raise ParseError("cursor の応答から総合の使用率を出せませんでした")
    resets_at = _ms_to_iso(payload.get("billingCycleEnd"))
    detail = {
        key: plan[key]
        for key in ("totalSpend", "includedSpend", "bonusSpend", "limit", "remainingBonus")
        if key in plan
    }
    plan_name = ((plan_info or {}).get("planInfo") or {}).get("planName")
    if plan_name:
        detail["planName"] = plan_name
    rows = [
        {
            "service": "cursor",
            "window_key": "month_total",
            "used_percent": total,
            "resets_at": resets_at,
            "detail": detail,
        }
    ]
    for key, field in (("month_auto", "autoPercentUsed"), ("month_api", "apiPercentUsed")):
        value = _number(plan.get(field))
        if value is not None:
            rows.append(
                {"service": "cursor", "window_key": key, "used_percent": value, "resets_at": resets_at, "detail": {}}
            )
    return rows
