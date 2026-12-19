"""
収集ジョブ(ニュース・利用枠3ソース)の生存記録と、その古さの検査。

収集は毎時・30分ごとのワンショットで、失敗は次の枠で回復する前提(run_once.py)。その代わり、
**直らない失敗(cursor のログイン失効・claude CLI の変化・DB の接続設定・タスクの停止)は、ログファイルに
残るだけで誰にも届かなかった**(2026-12-19)。画面は「何分前」しか出さず、失敗の理由は DB を直接読む人にしか見えない。

そこで各ジョブは、回の終わりに「最後に成功した時刻」を scraper/state/health-<job>.json へ書く。
定時ジョブ ops-daily(mf/ops。毎日04:00。失敗は monocore の inbox へ1行で通知する)が、この検査を1日1回呼び、
24時間以上成功していないジョブがあれば通知する。失敗した回を数えるのではなく「最後の成功からの経過」を
見るので、一瞬の通信エラーでは何も出ず、止まったタスク・壊れた venv・失効したログインは同じ形で拾える。

    python -X utf8 -I health.py            # 検査。問題があれば JSON を出して終了コード 1
    python -X utf8 -I health.py --state-dir <dir>

■ ファイルをジョブごとに分けた理由
  ニュース(毎時)と利用枠(30分ごと)は 00 分と 30 分に同時に起動する(タスクスケジューラの実測: 両方とも
  02:00:01)。1本の JSON を読んで書き戻すと、同時に書いた片方の更新が消える。ジョブごとのファイルなら、
  書くのは自分のファイルだけで競合しない(ニュースは1本、利用枠は3本)。

■ 24時間は暫定
  scraper.log の実測では、ニュースの実行の空白は最大 19.0 時間(2026-08-20。PC が止まっていた間)。24 時間は
  それを超える値として置いた。実測した「失敗の許容」ではない。通知が遅い・誤報が出るなら STALE_HOURS を動かす。

■ 記録は収集を壊さない
  記録の書き込みに失敗しても(ディスク満杯・権限)例外は外へ出さず、ログに警告するだけ。見張りのために
  収集を止めない。記録が書けなければ検査は「古い」と判定して通知するので、黙って壊れることはない。

■ フィード(サイト)単位の記録
  巡回の1回は、6サイトのうち5つが読めなくても「成功」になる(fetch_rss.py は失敗したサイトを飛ばして次へ進む)。
  そこでニュースの巡回は、サイトごとに「最後に記事を取れた時刻」を health-feeds.json へ書く(1回の巡回の終わりに
  1回だけ。書くのはニュースの巡回だけなので競合しない)。取れた = フィードに記事が1件以上あった(新着かどうかは
  問わない。RSS は最新の数十件を常に載せるので、更新の少ないサイトでも「取れた」は毎回立つ)。
  feedparser は通信失敗・404・HTML の返却でも例外を投げず、記事0件で返す(2026-12-19 に実測: DNS 失敗は URLError、
  HTML は SAXParseException。記事が0件のサイトも「取れていない」に数える)。このため、これまでは失敗がログにも残らなかった。
  古さの判定はジョブと同じ(STALE_HOURS)。ニュースのジョブ自体が止まっているときは、全サイトが同じ理由で古く
  なるので、サイト別の行は出さない(ジョブの行だけ出す)。

■ この検査が見ないもの(残る穴)
  - サイトが「記事を返すが中身が壊れている」(古い記事を返し続ける・別のページへ転送される)壊れ方。
  - PC が止まっている間。ops-daily も走らないので何も出ない(止まっている間は正常と区別できない)。
  - ops-daily 自体が止まったままのとき。
"""

import argparse
import json
import logging
import os
import sys
import tempfile
from datetime import datetime, timezone

logger = logging.getLogger(__name__)

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
STATE_DIR = os.path.join(SCRIPT_DIR, "state")

# (ジョブ名, 通知に出す呼び名)。利用枠のジョブ名は "usage-" + run_usage.SOURCES の名前。
JOBS = (
    ("news", "ニュース収集"),
    ("usage-claude", "利用枠(claude)"),
    ("usage-agy", "利用枠(agy)"),
    ("usage-cursor", "利用枠(cursor)"),
)
FEEDS_JOB = "feeds"  # フィード別の記録(health-feeds.json)。ジョブではなく、ニュースの巡回の内訳
STALE_HOURS = 24
ERROR_MAX_CHARS = 160
_TIME_FORMAT = "%Y-%m-%dT%H:%M:%SZ"


def _path(job, state_dir=None):
    return os.path.join(state_dir or STATE_DIR, f"health-{job}.json")


def _now(now):
    return now if now is not None else datetime.now(timezone.utc)


def _stamp(moment):
    return moment.astimezone(timezone.utc).strftime(_TIME_FORMAT)


def _parse(text):
    if not isinstance(text, str):
        return None
    try:
        return datetime.strptime(text, _TIME_FORMAT).replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _short(message):
    flat = " ".join(str(message).split())
    return flat if len(flat) <= ERROR_MAX_CHARS else flat[:ERROR_MAX_CHARS] + "…"


def _read(job, state_dir=None):
    """ファイルの中身(dict)。無ければ None。読めなければ ValueError。"""
    try:
        with open(_path(job, state_dir), encoding="utf-8") as f:
            data = json.load(f)
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as e:
        raise ValueError(type(e).__name__) from None
    if not isinstance(data, dict):
        raise ValueError("not an object")
    return data


def _write(job, data, state_dir=None):
    """一時ファイルに書いてから置き換える(書きかけを検査が読まない)。失敗しても例外は出さない。"""
    target = _path(job, state_dir)
    try:
        os.makedirs(os.path.dirname(target), exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(target), prefix=f"health-{job}.", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False)
            os.replace(tmp, target)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise
    except OSError as e:
        logger.warning("生存記録を書けませんでした (%s): %s", job, type(e).__name__)


def record_success(job, now=None, state_dir=None):
    """回が成功した。失敗の記録は消える(最後の成功だけが残る)。"""
    _write(job, {"last_success": _stamp(_now(now))}, state_dir)


def record_failure(job, message, now=None, state_dir=None):
    """回が失敗した。最後の成功の時刻は残す(古さの判定はそれで行う)。message は通知の文脈に出る短い理由。"""
    try:
        previous = _read(job, state_dir) or {}
    except ValueError:
        previous = {}
    data = {"last_failure": _stamp(_now(now)), "last_error": _short(message)}
    if _parse(previous.get("last_success")):
        data["last_success"] = previous["last_success"]
    _write(job, data, state_dir)


def record_feeds(results, now=None, state_dir=None):
    """ニュースの巡回1回ぶんの、サイトごとの結果。results は {サイト名: None(記事を取れた) か 短い理由}。

    失敗したサイトは最後の成功の時刻を残す。今回の巡回に出てこないサイト(設定から外した)の記録は消える。
    """
    try:
        previous = (_read(FEEDS_JOB, state_dir) or {}).get("feeds")
    except ValueError:
        previous = None
    if not isinstance(previous, dict):
        previous = {}
    stamp = _stamp(_now(now))
    feeds = {}
    for name, error in results.items():
        if error is None:
            feeds[name] = {"last_success": stamp}
            continue
        feeds[name] = {"last_failure": stamp, "last_error": _short(error)}
        old = previous.get(name)
        if isinstance(old, dict) and _parse(old.get("last_success")):
            feeds[name]["last_success"] = old["last_success"]
    _write(FEEDS_JOB, {"feeds": feeds}, state_dir)


def _stale_problem(label, data, now, stale_hours):
    """1件(ジョブか、1サイト)の記録 data が古ければ、その文。そうでなければ None。"""
    last_success = _parse(data.get("last_success"))
    last_failure = _parse(data.get("last_failure"))
    reason = ""
    if data.get("last_error") and last_failure and (last_success is None or last_failure >= last_success):
        reason = f"。直近の失敗: {data['last_error']}"
    if last_success is None:
        return f"{label}: 成功の記録が無い{reason}"
    hours = (now - last_success).total_seconds() / 3600
    if hours >= stale_hours:
        when = last_success.astimezone().strftime("%m-%d %H:%M")
        return f"{label}: {int(hours)} 時間成功していない(最後の成功 {when}){reason}"
    return None


def _feed_problems(now, state_dir, stale_hours):
    try:
        data = _read(FEEDS_JOB, state_dir)
    except ValueError:
        return [f"ニュースのサイト別の記録が読めない(scraper/state/health-{FEEDS_JOB}.json)"]
    if data is None:
        return ["ニュースのサイト別の記録が無い(巡回がサイトごとの結果を書けていない)"]
    feeds = data.get("feeds")
    if not isinstance(feeds, dict):
        return [f"ニュースのサイト別の記録が読めない(scraper/state/health-{FEEDS_JOB}.json)"]
    problems = []
    for name, entry in feeds.items():
        problem = _stale_problem(f"サイト「{name}」", entry if isinstance(entry, dict) else {}, now, stale_hours)
        if problem:
            problems.append(problem)
    return problems


def _job_problem(job, label, now, state_dir, stale_hours):
    try:
        data = _read(job, state_dir)
    except ValueError:
        return f"{label}: 生存記録が読めない(scraper/state/health-{job}.json)"
    if data is None:
        return f"{label}: 生存記録が無い(収集が一度も成功していない、または動いていない)"
    return _stale_problem(label, data, now, stale_hours)


def find_problems(now=None, state_dir=None, stale_hours=STALE_HOURS):
    """止まっているジョブ・サイトの文のリスト(問題が無ければ空)。"""
    now = _now(now)
    problems = []
    news_stopped = False
    for job, label in JOBS:
        problem = _job_problem(job, label, now, state_dir, stale_hours)
        if problem:
            problems.append(problem)
            news_stopped = news_stopped or job == "news"
    # ニュースのジョブ自体が止まっているなら、サイト別の記録も同じ理由で古い。重ねて出さない。
    if not news_stopped:
        problems.extend(_feed_problems(now, state_dir, stale_hours))
    return problems


def main(argv=None):
    parser = argparse.ArgumentParser(description="収集ジョブの生存記録を検査する")
    parser.add_argument("--state-dir", default=None, help="記録の置き場(既定は scraper/state)")
    args = parser.parse_args(argv)
    problems = find_problems(state_dir=args.state_dir)
    # ensure_ascii の既定のまま出す: 受け取る側(PowerShell)の文字コード設定に依らず読める。
    sys.stdout.write(json.dumps({"problems": problems}) + "\n")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
