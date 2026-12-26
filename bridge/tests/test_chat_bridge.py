"""chat_bridge の、壊れると実害が出るところだけを見る(Supabase にも Claude にもつながない)。

- 発言の受け取りの順(返事の行を先に作る・取れなかったら返事の行を消す・続けて送った発言は1つの返事)
- セッションの切り替え(前の返事からの間・日付・文脈の大きさ)と、切り替えたときだけ引き継ぎの控えを付けること
- Claude の出力の読み方(道具を使う前の独り言を、最後の返事に混ぜない)
- 失敗したときに、画面に「答えられなかった」が残ること
- 許可している道具に、任意のコマンド・書き込み・inbox が紛れ込んでいないこと
- 定時タスクの回から回への引き継ぎ(待って取るロック)と、問い合わせの間隔(起動のたびに短い間隔へ戻らない)
"""

import json
import os
import sys
from datetime import datetime, timedelta
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import chat_bridge as cb  # noqa: E402

import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def _no_real_log(monkeypatch):
    # 本物のログ(~/.monocore/chat-bridge/bridge.log)に、テストの行を書かない。
    monkeypatch.setattr(cb, "log", lambda message: None)


class FakeStore:
    def __init__(self, queued, claimable=None, history=None):
        self._queued = queued
        self._claimable = set(r["id"] for r in queued) if claimable is None else set(claimable)
        self._history = history or []
        self.calls = []
        self.replies = {}

    def queued(self):
        return list(self._queued)

    def start_reply(self, reply_to):
        self.calls.append(("start_reply", reply_to))
        self.replies["r1"] = {"body": "", "status": "working", "reply_to": reply_to}
        return "r1"

    def claim(self, message_id):
        self.calls.append(("claim", message_id))
        return message_id in self._claimable

    def write_reply(self, reply_id, body, status):
        self.calls.append(("write_reply", status))
        self.replies[reply_id].update(body=body, status=status)

    def delete(self, message_id):
        self.calls.append(("delete", message_id))
        self.replies.pop(message_id, None)

    def recent(self, limit, before):
        self.calls.append(("recent", before))
        return list(self._history)


def options():
    return SimpleNamespace(claude="claude", model="m", effort="low", cwd=".")


def reader_with(result=None, context_tokens=0):
    reader = cb.StreamReader()
    reader.result = result
    reader.context_tokens = context_tokens
    return reader


def msg(message_id, body, created_at="2026-12-24T09:00:00+00:00"):
    return {"id": message_id, "body": body, "created_at": created_at}


NOON = datetime(2026, 12, 24, 12, 0)


def test_no_queue_does_nothing(tmp_path):
    store = FakeStore([])
    assert cb.process_queue(store, str(tmp_path / "s.json"), options(), now=lambda: NOON, runner=None) is False
    assert store.calls == []


def test_reply_row_is_created_before_claiming_and_batches_into_one_reply(tmp_path):
    store = FakeStore([msg("a1", "今なにやる?"), msg("a2", "30分しかない")])
    seen = {}

    def runner(command, prompt, cwd, on_partial):
        seen["prompt"] = prompt
        seen["command"] = command
        return "今やること: ES", None, reader_with({"result": "今やること: ES"}, 1234)

    assert cb.process_queue(store, str(tmp_path / "s.json"), options(), now=lambda: NOON, runner=runner) is True
    # 返事の行(最後の発言への返事)を先に作り、そのあとで発言を取る。
    assert store.calls[:3] == [("start_reply", "a2"), ("claim", "a1"), ("claim", "a2")]
    assert seen["prompt"] == "今なにやる?\n\n30分しかない"
    assert store.replies["r1"] == {"body": "今やること: ES", "status": "done", "reply_to": "a2"}
    state = json.loads((tmp_path / "s.json").read_text(encoding="utf-8"))
    assert state["day"] == "2026-12-24" and state["context_tokens"] == 1234 and state["turns"] == 1
    assert "--session-id" in seen["command"] and state["session_id"] in seen["command"]


def test_reply_row_is_removed_when_nothing_could_be_claimed(tmp_path):
    store = FakeStore([msg("a1", "x")], claimable=[])
    called = []
    assert cb.process_queue(store, str(tmp_path / "s.json"), options(), now=lambda: NOON,
                            runner=lambda *a: called.append(a)) is False
    assert ("delete", "r1") in store.calls and called == []


def test_same_day_resumes_and_does_not_resend_history(tmp_path):
    path = tmp_path / "s.json"
    path.write_text(json.dumps({"session_id": "S1", "day": "2026-12-24", "replied_at": "2026-12-24T11:50:00",
                                "context_tokens": 10, "turns": 3}), encoding="utf-8")
    store = FakeStore([msg("a1", "続き")], history=[{"role": "user", "body": "前の話"}])
    seen = {}

    def runner(command, prompt, cwd, on_partial):
        seen.update(command=command, prompt=prompt)
        return "はい", None, reader_with({"result": "はい"}, 20)

    cb.process_queue(store, str(path), options(), now=lambda: NOON, runner=runner)
    assert seen["command"][-2:] == ["--resume", "S1"]
    assert seen["prompt"] == "続き"
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["turns"] == 4
    # 次に「前の返事からの間」を測れるよう、返事の時刻を残す。
    assert saved["replied_at"] == "2026-12-24T12:00:00"


def test_session_rotates_by_day_boundary_and_context_size():
    state = {"session_id": "S1", "day": "2026-12-24", "replied_at": "2026-12-25T03:30:00", "context_tokens": 10}
    new_id = lambda: "NEW"  # noqa: E731
    # 深夜 3 時は、まだ前の日のセッション。朝 4 時で切り替わる。
    assert cb.pick_session(state, datetime(2026, 12, 25, 3, 59), new_id) == ("S1", False)
    assert cb.pick_session(state, datetime(2026, 12, 25, 4, 0), new_id) == ("NEW", True)
    big = {**state, "day": "2026-12-24", "replied_at": "2026-12-24T11:50:00", "context_tokens": cb.CONTEXT_TOKEN_LIMIT}
    assert cb.pick_session(big, NOON, new_id) == ("NEW", True)
    assert cb.pick_session({}, NOON, new_id) == ("NEW", True)


def test_session_rotates_when_the_last_reply_is_old():
    # キャッシュは最後に使ってから 1 時間で切れる。切れたセッションを続けると文脈の全部を書き直すので、新しくする。
    # 境目は 50 分(1 時間ちょうどでは、切れた直後に当たりうる)。
    state = {"session_id": "S1", "day": "2026-12-24", "replied_at": "2026-12-24T11:10:01", "context_tokens": 10}
    new_id = lambda: "NEW"  # noqa: E731
    assert cb.pick_session(state, NOON, new_id) == ("S1", False)
    assert cb.pick_session({**state, "replied_at": "2026-12-24T11:10:00"}, NOON, new_id) == ("NEW", True)
    # 返事の時刻が無い(古い状態ファイル)・読めない・未来になっているときも、続けない。
    for replied_at in (None, "壊れた値", "2026-12-24T12:00:01"):
        assert cb.pick_session({**state, "replied_at": replied_at}, NOON, new_id) == ("NEW", True)


def test_new_session_gets_recent_exchange_marked_as_not_a_new_message(tmp_path):
    store = FakeStore([msg("a1", "次は?")], history=[{"role": "user", "body": "ESは出した"},
                                                    {"role": "assistant", "body": "了解"}])
    seen = {}

    def runner(command, prompt, cwd, on_partial):
        seen["prompt"] = prompt
        return "x", None, reader_with({"result": "x"})

    cb.process_queue(store, str(tmp_path / "s.json"), options(), now=lambda: NOON, runner=runner)
    prompt = seen["prompt"]
    assert "本人の新しい発言ではない" in prompt and "本人: ESは出した" in prompt and "あなた: 了解" in prompt
    assert prompt.endswith("(ここから、本人の新しい発言)\n次は?")


def test_failure_leaves_an_error_reply_and_keeps_partial_text(tmp_path):
    store = FakeStore([msg("a1", "x")])
    cb.process_queue(store, str(tmp_path / "s.json"), options(), now=lambda: NOON,
                     runner=lambda *a: ("途中まで", "5分たっても終わらなかったので止めた", reader_with(None)))
    assert store.replies["r1"]["status"] == "error"
    assert "途中まで" in store.replies["r1"]["body"] and "止めた" in store.replies["r1"]["body"]
    assert not (tmp_path / "s.json").exists()  # 結果が無いので、セッションの状態は進めない


def test_missing_session_is_retried_once_as_a_new_session(tmp_path):
    path = tmp_path / "s.json"
    path.write_text(json.dumps({"session_id": "GONE", "day": "2026-12-24", "replied_at": "2026-12-24T11:50:00",
                                "context_tokens": 10}), encoding="utf-8")
    store = FakeStore([msg("a1", "x")])
    commands = []

    def runner(command, prompt, cwd, on_partial):
        commands.append(command)
        if "--resume" in command:
            return "", "Claude Code が途中で終わった(終了コード 1)", reader_with(None)
        return "答え", None, reader_with({"result": "答え"})

    cb.process_queue(store, str(path), options(), now=lambda: NOON, runner=runner)
    assert len(commands) == 2 and "--session-id" in commands[1]
    assert store.replies["r1"] == {"body": "答え", "status": "done", "reply_to": "a1"}


def stream(*events):
    reader = cb.StreamReader()
    changed = [reader.feed(json.dumps(e)) for e in events]
    return reader, changed


def delta(text):
    return {"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": text}}}


START = {"type": "stream_event", "event": {"type": "message_start"}}


def test_stream_reader_drops_narration_before_tool_use():
    reader, _ = stream(START, delta("集計を"), delta("見ます"), START, delta("今やること"), delta(": ES"))
    assert reader.text == "今やること: ES"


def test_stream_reader_reads_context_size_and_ignores_subagent_and_broken_lines():
    reader, changed = stream(
        {"type": "assistant", "message": {"usage": {"input_tokens": 5, "cache_read_input_tokens": 100, "cache_creation_input_tokens": 20}}},
        {**delta("子の出力"), "parent_tool_use_id": "t1"},
        {"type": "result", "result": "終わり", "is_error": False},
    )
    assert reader.context_tokens == 125 and reader.text == "" and changed == [False, False, False]
    assert reader.result["result"] == "終わり"
    assert reader.feed("{ not json") is False


def test_allowed_commands_are_fixed_scripts_only():
    bash_rules = [rule for rule in cb.ALLOWED if rule.startswith("Bash(")]
    assert bash_rules, "Bash の許可が空だと now を呼べない"
    for rule in bash_rules:
        # どの許可も、決まったスクリプトのパスまでを含む(py だけ・python だけの許可は任意のコードの実行になる)。
        assert cb.NOW_PY in rule or cb.MONOCORE_PY in rule or cb.HISTORY_PY in rule
        if cb.MONOCORE_PY in rule:
            assert " schedules list:*)" in rule or " day-notes get:*)" in rule
    assert not any("inbox" in rule for rule in cb.ALLOWED)
    assert not ({"Edit", "Write", "PowerShell", "Agent", "WebFetch", "NotebookEdit"} & set(cb.TOOLS))
    command = cb.build_command("claude", "S", True)
    assert command[command.index("--permission-mode") + 1] == "default"
    assert "--strict-mcp-config" in command


# --- 会話の記録を読む道具 -------------------------------------------------------------------------

def test_history_queries_encode_the_word_and_the_timezone_plus():
    """語や時刻の記号(& + 空白)が、PostgREST の条件の区切りに化けない。"""
    import chat_history as ch

    q = ch.search_query("u-1", "A&role=eq.x +1", 20)
    assert "body=ilike.*A%26role%3Deq.x%20%2B1*" in q
    assert q.count("role=") == 0 and "user_id=eq.u-1" in q and "status=in.(done,error)" in q

    d = ch.day_query("u-1", "2026-12-24")
    assert "+" not in d and d.count("created_at=") == 2  # +09:00 は %2B09%3A00 になる


def test_history_prints_oldest_first_and_clips_long_bodies(monkeypatch, capsys):
    import chat_history as ch

    monkeypatch.delenv("MONOCORE_CHAT_ENV", raising=False)
    monkeypatch.setattr(cb, "load_remote_config", lambda: ("http://x", "KEY", "u-1"))
    rows = [  # search は新しい順に取る
        {"role": "assistant", "body": "あ" * 2000, "created_at": "2026-12-24T03:20:00+00:00"},
        {"role": "user", "body": "明日の予定は?", "created_at": "2026-12-24T03:19:00+00:00"},
    ]
    assert ch.main(["search", "予定"], http=lambda *a, **k: rows) == 0
    out = capsys.readouterr().out.splitlines()
    assert "本人: 明日の予定は?" in out[0] and "Claude: " in out[1]
    assert len(out[1]) < 700 and "KEY" not in "".join(out)


def test_a_waiting_run_takes_over_the_lock_when_the_previous_run_ends(tmp_path):
    path = str(tmp_path / "remote.lock")
    first = cb.acquire_lock(path)
    assert first is not None
    # 待たない呼び方(--once・常駐)は、すぐ諦める。
    assert cb.acquire_lock(path) is None
    # 待つ呼び方(--for)でも、持ち時間が過ぎたら諦める。
    ticks = iter([0.0, 0.4, 0.8, 1.2])
    assert cb.acquire_lock(path, wait_until=1.0, sleep=lambda _s: None, clock=lambda: next(ticks)) is None
    # 待っている間に前の回が終わったら、引き継ぐ(返事が分の境目をまたいだあとに、空白を作らない)。
    second = cb.acquire_lock(path, wait_until=10.0, sleep=lambda _s: first.close(), clock=lambda: 0.0)
    assert second is not None
    second.close()


def test_polling_is_fast_only_right_after_an_exchange(tmp_path):
    state_path = str(tmp_path / "remote.json")
    now = datetime(2026, 12, 27, 9, 0, 0)
    at = lambda seconds_ago: (now - timedelta(seconds=seconds_ago)).isoformat(timespec="seconds")  # noqa: E731
    # 起動した直後で、前の返事の記録が無い: 長い間隔(起動のたびに短い間隔へ戻らない)。
    assert cb.poll_interval(state_path, None, now=lambda: now) == cb.IDLE_INTERVAL_SECONDS
    # 前の回が 30 秒前に返事を書いた: 短い間隔を引き継ぐ。
    cb.save_state(state_path, {"replied_at": at(30)})
    assert cb.poll_interval(state_path, None, now=lambda: now) == cb.ACTIVE_INTERVAL_SECONDS
    # 3 分前の返事: 長い間隔。
    cb.save_state(state_path, {"replied_at": at(180)})
    assert cb.poll_interval(state_path, None, now=lambda: now) == cb.IDLE_INTERVAL_SECONDS
    # この実行の中で発言を処理した直後(返事が失敗して、状態に残らなかったときも短くする)。
    assert cb.poll_interval(state_path, 100.0, now=lambda: now, clock=lambda: 110.0) == cb.ACTIVE_INTERVAL_SECONDS
