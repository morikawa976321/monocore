import json
import subprocess
from datetime import datetime, timezone

import pytest

import run_usage
from run_usage import SourceError, collect_agy, collect_claude, run_cli, run_collect
from store import StoreError

NOW = datetime(2026, 12, 10, 7, 9, tzinfo=timezone.utc)
NOW_ISO = "2026-12-10T07:09:00Z"


class FakeStore:
    def __init__(self, fail_upsert_for=()):
        self.upserts, self.failures = [], []
        self.fail_upsert_for = fail_upsert_for

    def upsert_windows(self, rows, now_iso):
        if rows[0]["service"] in self.fail_upsert_for:
            raise StoreError("HTTP 500")
        self.upserts.append((rows[0]["service"], len(rows), now_iso))

    def mark_failed(self, service, code, now_iso):
        self.failures.append((service, code, now_iso))


def ok(service):
    return lambda now: [{"service": service, "window_key": "k", "used_percent": 1.0, "resets_at": None, "detail": {}}]


def raises(exc):
    def collect(now):
        raise exc

    return collect


def test_one_failing_source_does_not_stop_the_others_and_is_recorded_by_code():
    store = FakeStore()
    sources = (
        ("claude", ok("claude")),
        ("agy", raises(SourceError("parse_failed", "x"))),
        ("cursor", raises(RuntimeError("boom with Bearer eyJ-secret"))),
    )
    failed = run_collect(store, NOW, sources)
    assert failed == ["agy", "cursor"]
    assert store.upserts == [("claude", 1, NOW_ISO)]
    assert store.failures == [("agy", "parse_failed", NOW_ISO), ("cursor", "error", NOW_ISO)]


def test_store_failure_on_one_source_still_lets_the_next_run():
    store = FakeStore(fail_upsert_for=("claude",))
    failed = run_collect(store, NOW, (("claude", ok("claude")), ("agy", ok("agy"))))
    assert failed == ["claude"]
    assert store.upserts == [("agy", 1, NOW_ISO)]
    assert store.failures == []  # 保存できなかった回は、同じ DB への失敗の記録も試みない


def test_each_source_reports_its_result_for_the_health_record():
    store = FakeStore(fail_upsert_for=("agy",))
    results = []
    sources = (
        ("claude", ok("claude")),
        ("agy", ok("agy")),
        ("cursor", raises(SourceError("auth_expired", "ログインが失効"))),
    )
    run_collect(store, NOW, sources, record=lambda service, error: results.append((service, error)))
    assert results == [
        ("claude", None),
        ("agy", "保存に失敗: HTTP 500"),
        ("cursor", "auth_expired: ログインが失効"),
    ]


def test_unexpected_exception_reports_only_its_type_to_the_health_record():
    results = []
    run_collect(FakeStore(), NOW, (("claude", raises(RuntimeError("boom with Bearer eyJ-secret"))),), record=lambda s, e: results.append(e))
    assert results == ["想定外の失敗: RuntimeError"]


def test_a_failure_is_reported_even_when_the_failure_cannot_be_written_to_the_db():
    class DeadStore(FakeStore):
        def mark_failed(self, service, code, now_iso):
            raise StoreError("HTTP 503")

    results = []
    run_collect(DeadStore(), NOW, (("claude", raises(SourceError("unavailable", "x"))),), record=lambda s, e: results.append((s, e)))
    assert results == [("claude", "unavailable: x")]


def test_dry_run_does_not_report_to_the_health_record():
    results = []
    run_collect(None, NOW, (("claude", ok("claude")), ("agy", raises(SourceError("unavailable", "x")))), dry_run=True, record=lambda s, e: results.append(s))
    assert results == []


def test_dry_run_touches_nothing():
    store = FakeStore()
    failed = run_collect(store, NOW, (("claude", ok("claude")), ("agy", raises(SourceError("unavailable", "x")))), dry_run=True)
    assert failed == ["agy"]
    assert store.upserts == [] and store.failures == []


class FakeRunner:
    def __init__(self, stdout="", returncode=0, exc=None):
        self.stdout, self.returncode, self.exc = stdout, returncode, exc
        self.calls = []

    def __call__(self, args, **kwargs):
        self.calls.append((args, kwargs))
        if self.exc:
            raise self.exc
        return subprocess.CompletedProcess(args, self.returncode, self.stdout, "")


CLAUDE_JSON = json.dumps(
    {"result": "Current session: 3% used · resets 8pm (Asia/Tokyo)\nCurrent week (all models): 50% used · resets Dec 12, 6pm (Asia/Tokyo)\n"}
)


def test_collect_claude_calls_usage_without_a_window_and_outside_the_project(monkeypatch):
    monkeypatch.setattr(run_usage, "find_exe", lambda name, fallbacks: "C:/x/claude.exe")
    runner = FakeRunner(CLAUDE_JSON)
    rows = collect_claude(NOW, runner)
    args, kwargs = runner.calls[0]
    assert args == ["C:/x/claude.exe", "-p", "/usage", "--no-session-persistence", "--output-format", "json"]
    assert kwargs["stdin"] == subprocess.DEVNULL and kwargs["timeout"] == run_usage.CLI_TIMEOUT_SECONDS
    assert kwargs["cwd"] != ""  # プロジェクトの外(temp)で実行する
    assert {r["window_key"] for r in rows} == {"session_5h", "week_all"}


@pytest.mark.parametrize(
    "runner, code",
    [
        (FakeRunner(returncode=1), "unavailable"),
        (FakeRunner(exc=subprocess.TimeoutExpired("claude", 90)), "unavailable"),
        (FakeRunner(exc=FileNotFoundError()), "unavailable"),
        (FakeRunner("not json"), "parse_failed"),
        (FakeRunner(json.dumps({"result": "Error: not logged in"})), "parse_failed"),
    ],
)
def test_collect_claude_failure_codes(monkeypatch, runner, code):
    monkeypatch.setattr(run_usage, "find_exe", lambda name, fallbacks: "claude")
    with pytest.raises(SourceError) as info:
        collect_claude(NOW, runner)
    assert info.value.code == code


def test_collect_agy_reads_json_and_reports_bad_output(monkeypatch):
    monkeypatch.setattr(run_usage, "find_exe", lambda name, fallbacks: "agy")
    payload = {"command": {"data": {"groups": [{"buckets": [{"id": "gemini-weekly", "window": "weekly", "remaining_fraction": 0.5, "reset_time": "2026-12-14T23:59:03Z"}]}]}}}
    runner = FakeRunner(json.dumps(payload))
    rows = collect_agy(NOW, runner)
    assert rows[0]["window_key"] == "gemini_week" and rows[0]["used_percent"] == 50.0
    assert runner.calls[0][1]["env"]["AGY_CLI_DISABLE_AUTO_UPDATE"] == "true"  # 自動更新がコンソール窓を開く
    with pytest.raises(SourceError) as info:
        collect_agy(NOW, FakeRunner("Error"))
    assert info.value.code == "parse_failed"


def test_missing_executable_is_unavailable(monkeypatch):
    monkeypatch.setattr(run_usage, "find_exe", lambda name, fallbacks: None)
    with pytest.raises(SourceError) as info:
        collect_claude(NOW, FakeRunner())
    assert info.value.code == "unavailable"


def test_run_cli_message_names_the_exe_but_never_the_output():
    with pytest.raises(SourceError) as info:
        run_cli(["C:/bin/agy.exe", "usage"], FakeRunner("secret output", returncode=2))
    assert "agy.exe" in str(info.value) and "secret output" not in str(info.value)
