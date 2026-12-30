"""
usage_parsers のテスト。入力は 2026-12-10 にこの PC で取った実際の出力(docs/usage-monitor-research.md)。
外部の出力の形が変わったとき、静かに 0% にならず ParseError になることを守る。
"""

from datetime import datetime, timedelta, timezone

import pytest

from usage_parsers import ParseError, parse_agy_usage, parse_claude_usage, parse_cursor_usage, parse_resets

JST = timezone(timedelta(hours=9))
NOW = datetime(2026, 12, 10, 7, 9, tzinfo=timezone.utc)  # 16:09 JST

CLAUDE_TEXT = """You are currently using your subscription to power your Claude Code usage

Current session: 0% used
Current week (all models): 93% used · resets Dec 10, 6pm (Asia/Tokyo)
Current week (Fable): 42% used · resets Dec 10, 6pm (Asia/Tokyo)

What's contributing to your usage?
Approximate · sessions on this machine only · shares overlap
"""

AGY_PAYLOAD = {
    "status": "SUCCESS",
    "command": {
        "name": "usage",
        "data": {
            "groups": [
                {
                    "name": "Gemini Models",
                    "buckets": [
                        {
                            "id": "gemini-weekly",
                            "window": "weekly",
                            "remaining_fraction": 0.9190201759338379,
                            "reset_time": "2026-12-14T23:59:03Z",
                        },
                        {
                            "id": "gemini-5h",
                            "window": "5h",
                            "remaining_fraction": 1,
                            "reset_time": "2026-12-10T12:07:07Z",
                        },
                    ],
                },
                {
                    "name": "Claude and GPT models",
                    "buckets": [
                        {
                            "id": "3p-weekly",
                            "window": "weekly",
                            "remaining_fraction": 0.14556951820850372,
                            "reset_time": "2026-12-15T09:43:38Z",
                        },
                        {"id": "3p-5h", "window": "5h", "remaining_fraction": 1},
                    ],
                },
            ]
        },
    },
}

CURSOR_PAYLOAD = {
    "billingCycleStart": "1795094095000",
    "billingCycleEnd": "1797686095000",
    "planUsage": {
        "totalSpend": 37415,
        "includedSpend": 2000,
        "bonusSpend": 35415,
        "limit": 2000,
        "remainingBonus": False,
        "autoPercentUsed": 81.52888888888889,
        "apiPercentUsed": 16.155555555555555,
        "totalPercentUsed": 75.58585858585859,
    },
    "spendLimitUsage": {"limitType": "user"},
    "displayMessage": "You've hit your usage limit",
}
CURSOR_PLAN = {"planInfo": {"planName": "Pro", "price": "$20/mo"}}


def by_key(rows):
    return {r["window_key"]: r for r in rows}


class TestClaude:
    def test_week_rows_have_reset_and_session_at_zero_has_none(self):
        rows = by_key(parse_claude_usage(CLAUDE_TEXT, NOW, local_tz=JST))
        assert rows["session_5h"]["used_percent"] == 0.0
        assert rows["session_5h"]["resets_at"] is None  # 0% のときは出ない。嘘の時刻を入れない
        assert rows["week_all"]["used_percent"] == 93.0
        assert rows["week_all"]["resets_at"] == "2026-12-10T09:00:00Z"  # 18:00 JST
        assert rows["week_fable"]["used_percent"] == 42.0
        assert all(r["service"] == "claude" for r in rows.values())

    def test_session_line_in_use_has_the_same_reset_form_as_the_week(self):
        # 実測 2026-12-10 17:05 JST。0% 以外のときは「resets Dec 10, 9pm (Asia/Tokyo)」と週次と同じ形で出る。
        text = CLAUDE_TEXT.replace(
            "Current session: 0% used", "Current session: 11% used · resets Dec 10, 9pm (Asia/Tokyo)"
        )
        row = by_key(parse_claude_usage(text, NOW, local_tz=JST))["session_5h"]
        assert (row["used_percent"], row["resets_at"]) == (11.0, "2026-12-10T12:00:00Z")  # 21:00 JST

    def test_unknown_model_week_line_is_ignored(self):
        text = CLAUDE_TEXT + "Current week (Sonnet): 10% used · resets Dec 10, 6pm (Asia/Tokyo)\n"
        assert set(by_key(parse_claude_usage(text, NOW, local_tz=JST))) == {"session_5h", "week_all", "week_fable"}

    def test_garbage_raises_instead_of_zero(self):
        with pytest.raises(ParseError):
            parse_claude_usage("Error: not logged in", NOW, local_tz=JST)

    def test_year_is_chosen_nearest_to_now_across_new_year(self):
        now = datetime(2026, 12, 31, 14, 0, tzinfo=timezone.utc)  # 23:00 JST
        resets = parse_resets("· resets Jan 2, 6pm (Asia/Tokyo)", now, JST)
        assert resets == datetime(2027, 1, 2, 9, 0, tzinfo=timezone.utc)

    def test_time_only_means_the_next_such_time(self):
        assert parse_resets("resets 8pm", NOW, JST) == datetime(2026, 12, 10, 11, 0, tzinfo=timezone.utc)
        assert parse_resets("resets 3:30pm", NOW, JST) == datetime(2026, 12, 11, 6, 30, tzinfo=timezone.utc)

    def test_noon_and_midnight(self):
        assert parse_resets("resets Dec 11, 12am", NOW, JST) == datetime(2026, 12, 10, 15, 0, tzinfo=timezone.utc)
        assert parse_resets("resets Dec 10, 12pm", NOW, JST) == datetime(2026, 12, 10, 3, 0, tzinfo=timezone.utc)

    def test_unresolvable_timezone_name_falls_back_to_local(self):
        resets = parse_resets("resets Dec 10, 6pm (Nowhere/Land)", NOW, JST)
        assert resets == datetime(2026, 12, 10, 9, 0, tzinfo=timezone.utc)

    def test_unreadable_reset_is_none(self):
        assert parse_resets("soon", NOW, JST) is None


class TestAgy:
    def test_remaining_becomes_used_percent(self):
        rows = by_key(parse_agy_usage(AGY_PAYLOAD))
        assert rows["gemini_week"]["used_percent"] == pytest.approx(8.0979824, abs=1e-6)
        assert rows["3p_week"]["used_percent"] == pytest.approx(85.4430482, abs=1e-6)
        assert rows["gemini_5h"]["used_percent"] == 0.0
        assert all(r["service"] == "agy" for r in rows.values())

    def test_weekly_reset_kept_and_full_5h_reset_dropped(self):
        rows = by_key(parse_agy_usage(AGY_PAYLOAD))
        assert rows["gemini_week"]["resets_at"] == "2026-12-14T23:59:03Z"
        assert rows["3p_week"]["resets_at"] == "2026-12-15T09:43:38Z"
        # 100% 残の5時間枠の reset_time は「呼んだ時刻+5時間」で意味が無い。
        assert rows["gemini_5h"]["resets_at"] is None
        assert rows["3p_5h"]["resets_at"] is None

    def test_used_5h_keeps_its_reset(self):
        payload = {
            "command": {
                "data": {
                    "groups": [
                        {
                            "name": "g",
                            "buckets": [
                                {
                                    "id": "gemini-5h",
                                    "window": "5h",
                                    "remaining_fraction": 0.4,
                                    "reset_time": "2026-12-10T10:00:00Z",
                                }
                            ],
                        }
                    ]
                }
            }
        }
        row = parse_agy_usage(payload)[0]
        assert row["used_percent"] == pytest.approx(60.0)
        assert row["resets_at"] == "2026-12-10T10:00:00Z"

    def test_disabled_5h_is_not_reported_as_unused(self):
        # 週の枠を使い切ったときの実測(2026-12-30)。5時間枠は無効なのに残量率 1 で返る。
        payload = {
            "command": {
                "data": {
                    "groups": [
                        {
                            "name": "Claude and GPT models",
                            "buckets": [
                                {
                                    "id": "3p-weekly",
                                    "window": "weekly",
                                    "remaining_fraction": 0,
                                    "reset_time": "2026-12-30T12:35:40Z",
                                },
                                {"id": "3p-5h", "window": "5h", "disabled": True, "remaining_fraction": 1},
                            ],
                        }
                    ]
                }
            }
        }
        rows = parse_agy_usage(payload)
        assert [(r["window_key"], r["used_percent"]) for r in rows] == [("3p_week", 100.0)]

    def test_out_of_range_fraction_is_clamped_and_unknown_ids_ignored(self):
        payload = {
            "command": {
                "data": {
                    "groups": [
                        {
                            "buckets": [
                                {"id": "gemini-weekly", "window": "weekly", "remaining_fraction": 1.2},
                                {"id": "new-bucket", "window": "weekly", "remaining_fraction": 0.5},
                            ]
                        }
                    ]
                }
            }
        }
        rows = parse_agy_usage(payload)
        assert [(r["window_key"], r["used_percent"]) for r in rows] == [("gemini_week", 0.0)]

    @pytest.mark.parametrize("payload", [{}, {"command": {"data": {}}}, {"command": {"data": {"groups": []}}}])
    def test_missing_structure_raises(self, payload):
        with pytest.raises(ParseError):
            parse_agy_usage(payload)


class TestCursor:
    def test_rows_use_total_percent_used_not_spend_ratio(self):
        rows = by_key(parse_cursor_usage(CURSOR_PAYLOAD, CURSOR_PLAN))
        assert rows["month_total"]["used_percent"] == pytest.approx(75.58585858585859)
        assert rows["month_auto"]["used_percent"] == pytest.approx(81.52888888888889)
        assert rows["month_api"]["used_percent"] == pytest.approx(16.155555555555555)
        assert rows["month_total"]["resets_at"] == "2026-12-19T13:14:55Z"  # 22:14:55 JST

    def test_raw_spend_is_kept_in_detail_of_total(self):
        detail = by_key(parse_cursor_usage(CURSOR_PAYLOAD, CURSOR_PLAN))["month_total"]["detail"]
        assert detail == {
            "totalSpend": 37415,
            "includedSpend": 2000,
            "bonusSpend": 35415,
            "limit": 2000,
            "remainingBonus": False,
            "planName": "Pro",
        }

    def test_missing_total_percent_falls_back_to_included_over_limit_like_the_cli(self):
        payload = {"planUsage": {**CURSOR_PAYLOAD["planUsage"]}, "billingCycleEnd": "1797686095000"}
        del payload["planUsage"]["totalPercentUsed"]
        # totalSpend / limit なら 1871%。CLI は includedSpend / limit を使う。
        assert by_key(parse_cursor_usage(payload))["month_total"]["used_percent"] == 100.0

    def test_missing_auto_or_api_is_not_invented_as_zero(self):
        plan = {k: v for k, v in CURSOR_PAYLOAD["planUsage"].items() if k not in ("autoPercentUsed", "apiPercentUsed")}
        rows = by_key(parse_cursor_usage({"planUsage": plan}))
        assert set(rows) == {"month_total"}
        assert rows["month_total"]["resets_at"] is None

    @pytest.mark.parametrize("payload", [{}, {"planUsage": {}}, {"planUsage": {"limit": 0}}, []])
    def test_unreadable_raises(self, payload):
        with pytest.raises(ParseError):
            parse_cursor_usage(payload)
