import json
from datetime import datetime, timedelta, timezone

import pytest

import health
from health import JOBS, find_problems, main, record_failure, record_success

NOW = datetime(2026, 12, 19, 4, 0, tzinfo=timezone.utc)


def fresh_all(state_dir, at=None):
    for job, _ in JOBS:
        record_success(job, at or NOW - timedelta(minutes=30), state_dir)


def test_nothing_to_report_when_every_job_succeeded_recently(tmp_path):
    fresh_all(tmp_path)
    assert find_problems(NOW, tmp_path) == []


def test_a_job_is_reported_from_the_stale_threshold_not_before(tmp_path):
    fresh_all(tmp_path)
    record_success("news", NOW - timedelta(hours=23, minutes=59), tmp_path)
    assert find_problems(NOW, tmp_path) == []
    record_success("news", NOW - timedelta(hours=24), tmp_path)
    problems = find_problems(NOW, tmp_path)
    assert len(problems) == 1
    assert problems[0].startswith("ニュース収集: 24 時間成功していない")


def test_a_failure_keeps_the_last_success_and_names_the_reason_once_stale(tmp_path):
    fresh_all(tmp_path)
    record_success("usage-cursor", NOW - timedelta(hours=30), tmp_path)
    # 失敗が続いても最後の成功の時刻は動かない(これで古さが測れる)。
    record_failure("usage-cursor", "auth_expired: cursor のログインが失効", NOW - timedelta(hours=1), tmp_path)
    (problem,) = find_problems(NOW, tmp_path)
    assert "利用枠(cursor): 30 時間成功していない" in problem
    assert "直近の失敗: auth_expired: cursor のログインが失効" in problem


def test_a_failure_alone_does_not_report_while_the_last_success_is_recent(tmp_path):
    fresh_all(tmp_path)
    record_failure("news", "SSLError", NOW - timedelta(minutes=5), tmp_path)
    assert find_problems(NOW, tmp_path) == []


def test_failure_without_any_success_is_reported_with_its_reason(tmp_path):
    fresh_all(tmp_path)
    (tmp_path / "health-usage-agy.json").unlink()
    record_failure("usage-agy", "unavailable: agy が見つかりません", NOW, tmp_path)
    (problem,) = find_problems(NOW, tmp_path)
    assert problem == "利用枠(agy): 成功の記録が無い。直近の失敗: unavailable: agy が見つかりません"


def test_a_job_that_never_wrote_anything_is_reported(tmp_path):
    fresh_all(tmp_path)
    (tmp_path / "health-news.json").unlink()
    (problem,) = find_problems(NOW, tmp_path)
    assert problem.startswith("ニュース収集: 生存記録が無い")


def test_an_unreadable_record_is_reported_not_skipped(tmp_path):
    fresh_all(tmp_path)
    (tmp_path / "health-news.json").write_text("{not json", encoding="utf-8")
    (problem,) = find_problems(NOW, tmp_path)
    assert problem.startswith("ニュース収集: 生存記録が読めない")


def test_a_success_after_failures_leaves_no_failure_behind(tmp_path):
    record_failure("news", "SSLError", NOW - timedelta(hours=2), tmp_path)
    record_success("news", NOW - timedelta(hours=1), tmp_path)
    data = json.loads((tmp_path / "health-news.json").read_text(encoding="utf-8"))
    assert list(data) == ["last_success"]


def test_a_success_time_in_the_future_is_not_stale(tmp_path):
    fresh_all(tmp_path, at=NOW + timedelta(hours=3))
    assert find_problems(NOW, tmp_path) == []


def test_long_errors_are_flattened_and_cut(tmp_path):
    record_failure("news", "line1\nline2 " + "x" * 500, NOW, tmp_path)
    data = json.loads((tmp_path / "health-news.json").read_text(encoding="utf-8"))
    assert "\n" not in data["last_error"]
    assert len(data["last_error"]) <= health.ERROR_MAX_CHARS + 1


def test_recording_never_raises_even_when_the_state_dir_cannot_be_made(tmp_path):
    blocker = tmp_path / "file"
    blocker.write_text("x", encoding="utf-8")
    # ディレクトリの場所にファイルがある。収集を止めないため、例外にしない。
    record_success("news", NOW, blocker / "sub")
    record_failure("news", "x", NOW, blocker / "sub")


def test_main_prints_ascii_json_and_exits_1_only_when_there_are_problems(tmp_path, capsys):
    assert main(["--state-dir", str(tmp_path)]) == 1  # 何も書かれていない = 4件とも「記録が無い」
    out = capsys.readouterr().out
    assert out.isascii()
    assert len(json.loads(out)["problems"]) == len(JOBS)

    fresh_all(tmp_path, at=datetime.now(timezone.utc))
    assert main(["--state-dir", str(tmp_path)]) == 0
    assert json.loads(capsys.readouterr().out) == {"problems": []}


def test_the_job_names_match_the_usage_sources():
    import run_usage

    usage_jobs = {job for job, _ in JOBS if job.startswith("usage-")}
    assert usage_jobs == {f"usage-{service}" for service, _ in run_usage.SOURCES}


@pytest.mark.parametrize("job", [job for job, _ in JOBS])
def test_each_job_has_its_own_file(job, tmp_path):
    record_success(job, NOW, tmp_path)
    assert (tmp_path / f"health-{job}.json").exists()
