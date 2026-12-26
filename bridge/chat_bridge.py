"""chat_bridge.py — monocore のチャット欄と、この PC の Claude Code をつなぐブリッジ(2026-12-24)。

    スマホ / 別の PC の画面 ──INSERT──▶ Supabase の chat_messages ◀──ポーリング── このスクリプト(この PC)
                                                                          └▶ claude -p --resume <決めたセッション>

構成と理由は docs/chat.md。守っている制約(docs/design.md §1):
- 薄く保つ(§1-3): ここでやるのは配送と写像だけ。考えるのは Claude Code(スキル・engine を持つ本物のセッション)。
- PC は受信ポートを開けない(§1-5): こちらから Supabase へ問い合わせるだけ。service key はこの PC の外に出さない。
- ポーリング(§1-6)・非同期が第一級(§1-7): PC が寝ている間の発言は表に溜まり、起きたときに古い順に答える。
- 自動で実行できる範囲は、LLM の外の決まり(下の TOOLS と ALLOWED)で定義する(§1-8)。チャットの文面や
  Claude の判断では広がらない。壊すおそれのある操作(予定の削除・置き換えなど)は入れていない。

標準ライブラリだけで動く(py -3.14)。メッセージの本文と鍵は、ログにも例外にも出さない。
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timedelta

TABLE = "chat_messages"
HTTP_TIMEOUT_SECONDS = 15

# --- Claude Code の呼び方 -------------------------------------------------------------------------

# 試作の間は、最上位の Fable より下げておく(本人 2026-12-27。理由は docs/chat.md「いまの形」)。
DEFAULT_MODEL = "claude-opus-5-6"
DEFAULT_EFFORT = "high"
# このフォルダを作業フォルダにして Claude Code を呼ぶ。その配下(engine と各リポジトリ)が読める範囲になる。
DEFAULT_CWD = os.path.join(os.path.expanduser("~"), "mf")
# 許可するコマンドに書くパス。区切りはスラッシュ(Claude に、この形のまま呼ばせる。CHAT_RULES)。
_HOME = os.path.expanduser("~").replace("\\", "/")
NOW_PY = f"{_HOME}/mf/now/now.py"
# 用事を聞かれたときの答え方の手順(もとは Claude Code のスキル。2026-12-26 に本人の指示でスキルを消し、文書にした)。
# 中身は本人の用事に関わるので、このリポジトリ(公開)ではなく now のリポジトリに置く。
NOW_PROCEDURE = f"{_HOME}/mf/now/procedure.md"
MONOCORE_PY = f"{_HOME}/.claude/skills/monocore/monocore.py"
# 会話の記録を読む道具(読み取り専用)。このファイルの隣。
HISTORY_PY = os.path.join(os.path.dirname(os.path.abspath(__file__)), "chat_history.py").replace("\\", "/")

# 使える道具の全部。ここに無い道具(Edit・Write・PowerShell・Agent・WebFetch・MCP の道具)は、存在しないものとして扱われる。
TOOLS = ["Read", "Grep", "Glob", "Bash", "Skill"]

# 確認なしで実行できるコマンド。--permission-mode default で呼ぶので、ここに無い Bash のコマンドは拒否される
# (-p では確認を出せないため)。Read・Grep・Glob は、作業フォルダの中なら規則なしで通る。
#   now.py: 集計(読むだけ)と、追記だけの台帳への書き込み。
#   monocore.py: 予定と日次メモの「読み取り」だけ。追加・変更・削除と inbox は入れていない。
#   chat_history.py: このチャット欄の会話の記録の「読み取り」だけ。
ALLOWED = [
    "Skill",
    f"Bash(py -3.14 -X utf8 {NOW_PY}:*)",
    f"Bash(py -3.14 -X utf8 {MONOCORE_PY} schedules list:*)",
    f"Bash(py -3.14 -X utf8 {MONOCORE_PY} day-notes get:*)",
    f"Bash(py -3.14 {MONOCORE_PY} schedules list:*)",
    f"Bash(py -3.14 {MONOCORE_PY} day-notes get:*)",
    f"Bash(py -3.14 -X utf8 {HISTORY_PY}:*)",
]

# 作業フォルダの中でも読ませないもの(鍵・バックアップ)。Bash は上の決まったコマンドしか通らないので、
# 読む経路は Read・Grep・Glob だけ。念のための柵で、本当の守りは「誰が chat_messages に書けるか」(docs/chat.md)。
DISALLOWED = [
    "Read(**/.env*)",
    "Read(**/backups/**)",
    "Read(**/data.sql)",
    "Read(**/signing_keys.json)",
    "Read(**/*.pem)",
    "Read(**/*.key)",
]

# この規則を書き換えても、続いているセッションには届かない。システムプロンプトは最初の要求で記録され、
# --resume のあとも、圧縮か新しいセッションまで使い回される(Claude Code の cli-reference
# 「System prompt flags in resumed conversations」)。50 分あくか日が変わると新しいセッションになり、そこから効く。
CHAT_RULES = f"""このセッションは、monocore(本人の個人用の画面)のチャット欄につながっている。本人はスマホか別の PC のブラウザから書いていて、チャット欄に出るのは、あなたの最後の返事だけ。途中の独り言や道具の出力は見えない。

- 返事は平文で書く。チャット欄はマークダウンを描画しないので、見出し・表・太字・コードブロックの記号は、そのまま文字として見えてしまう。箇条書きが要るときは行頭を「・」にする。URL はそのまま書く。
- スマホの画面で読むので、短く書く。最初の1〜2行に答えを置く。
- このセッションで使える道具は決まっている: 作業フォルダの中のファイルを読む・探す、スキル、now の集計スクリプト、monocore の予定と日次メモの読み取り。ファイルの変更、予定の追加や変更、メール、ブラウザ、Web 検索は使えず、試すと拒否される。頼まれたことがこの範囲の外なら、できないことを一言で伝え、PC の前の Claude に頼む言い方を添える。
- 今やること・次にやること・締切や用事の全体を聞かれたら、まず {NOW_PROCEDURE} を読み、その手順どおりに答える(手順を読まずに、集計スクリプトの出力だけで答えない)。
- now の集計スクリプトは、必ずこの形で呼ぶ(引用符で囲まず、区切りはスラッシュ。形が違うと拒否される): py -3.14 -X utf8 {NOW_PY} <サブコマンドと引数>
- monocore の予定と日次メモを読むときは、必ずこの形で呼ぶ: py -3.14 -X utf8 {MONOCORE_PY} schedules list --date YYYY-MM-DD / py -3.14 -X utf8 {MONOCORE_PY} day-notes get --date YYYY-MM-DD
- monocore の inbox は読まない。話題にもしない(本人の指定)。
- この会話は、1 時間ほど間があくか日付が変わると新しいセッションに引き継がれ、長くなると途中で要約される。発言の前に「直近のやりとり」が付いていたら、それは引き継ぎの控えで、本人の新しい発言ではない。
- 控えや要約に無い前のやりとりを聞かれたら、覚えていないと答える前に、会話の記録を読む(必ずこの形で呼ぶ): py -3.14 -X utf8 {HISTORY_PY} search <語> / py -3.14 -X utf8 {HISTORY_PY} day YYYY-MM-DD / py -3.14 -X utf8 {HISTORY_PY} recent"""

# 1回の返事にかけてよい時間。超えたら止めて、そう伝える。
REPLY_TIMEOUT_SECONDS = 300
# 書いている途中の本文を表へ書く間隔(書き込みの回数を抑える)。
PARTIAL_WRITE_INTERVAL_SECONDS = 1.5
# セッションを切り替える境目: 前の返事からの間、日付(朝 4 時で区切る)、文脈の大きさ。長い1本のセッションは、
# 発言のたびに全文を読み直すので遅く高くつく。画面の上では1本の続いた会話のまま。
DAY_BOUNDARY_HOUR = 4
CONTEXT_TOKEN_LIMIT = 150_000
# 前の返事からこれだけあいたら、続けずに新しいセッションにする。読み直しを安くするキャッシュは最後に使ってから
# 1 時間で切れ(公式文書と 2026-12-26 の実測)、切れたあとに続けると文脈の全部を書き直す。新しいセッションなら、
# 書くのは最初の分だけで済む。50 分は本人が決めた値(2026-12-26: 「1hだとギリギリだから50分くらいでいいかも」)。
# 最後の API 呼び出しは返事の完了より前に始まっているので、ぎりぎりで続けると、切れた直後の大きい書き直しに当たる。
IDLE_NEW_SESSION_SECONDS = 50 * 60
# 文脈がこの大きさに近づいたら、Claude Code が会話を自分で要約して続ける(自動の圧縮)。値は指定できる最小。
# 2026-12-24 に -p で実測: 約 10 万トークンで起き、2 万まで縮み、11 秒かかった。早い段階で言われた事実は残り、
# 流し込んだ細かい資料は消えた。圧縮で足りずに CONTEXT_TOKEN_LIMIT を超えたときだけ、新しいセッションにする。
# 再開(--resume)のたびに指定が要る(セッションに保存されない)。
AUTOCOMPACT_WINDOW = "100k"
# 既定のモデルが混んでいる・使えないとき、その回だけ代わりに使うモデル。エフォートは既定と同じ値になる(別には指定できない)。
FALLBACK_MODEL = "claude-sonnet-5-6"
# 新しいセッションへ引き継ぐ、直近のやりとりの件数と、1通あたりの長さ。
HISTORY_MESSAGES = 12
HISTORY_CHARS = 500

# 問い合わせの間隔: やりとりの直後は短く、しばらく何も無ければ長く。
ACTIVE_INTERVAL_SECONDS = 2
IDLE_INTERVAL_SECONDS = 5
ACTIVE_WINDOW_SECONDS = 120
# 前の回がまだ動いているとき、終わるのを待ってロックを取り直す間隔(--for のとき。acquire_lock)。
LOCK_RETRY_SECONDS = 0.5


class StoreError(Exception):
    """Supabase とのやりとりの失敗。メッセージに鍵と本文を含めない。"""


class ConfigError(Exception):
    pass


# --- 設定 -----------------------------------------------------------------------------------------

def state_dir():
    return os.path.join(os.path.expanduser("~"), ".monocore", "chat-bridge")


def load_remote_config(config_path=None):
    """~/.monocore/config.json から本番の (url, service_key, user_id) を読む(scraper/store.py と同じ置き場)。"""
    if config_path is None:
        config_path = os.path.join(os.path.expanduser("~"), ".monocore", "config.json")
    try:
        with open(config_path, "r", encoding="utf-8-sig") as f:
            config = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        raise ConfigError(f"設定ファイルを読めません: {type(e).__name__}") from None
    env = (config.get("envs") or {}).get("remote") or {}
    if not env.get("url") or not env.get("service_key") or not config.get("user_id"):
        raise ConfigError("設定ファイルに envs.remote の url / service_key か user_id がありません")
    return env["url"], env["service_key"], config["user_id"]


def load_local_config(repo_dir, email):
    """手元の Supabase(npx supabase start)の (url, service_key, user_id) を得る。開発用。"""
    try:
        completed = subprocess.run(
            "npx supabase status -o json", shell=True, cwd=repo_dir, capture_output=True, text=True, encoding="utf-8",
            errors="replace", timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ConfigError(f"npx supabase status を実行できません: {type(e).__name__}") from None
    out = completed.stdout
    if completed.returncode != 0 or "{" not in out:
        raise ConfigError("手元の Supabase が動いていません(npx supabase start)")
    status = json.loads(out[out.index("{"):out.rindex("}") + 1])
    url, key = status.get("API_URL"), status.get("SECRET_KEY") or status.get("SERVICE_ROLE_KEY")
    if not url or not key:
        raise ConfigError("npx supabase status の出力に API_URL / SECRET_KEY がありません")
    users = _http("GET", f"{url.rstrip('/')}/auth/v1/admin/users?per_page=200", key, what="ユーザーの一覧")
    for user in (users or {}).get("users", []):
        if user.get("email") == email:
            return url, key, user["id"]
    raise ConfigError(f"手元の Supabase に {email} がいません(開発サーバで一度画面を開くと作られる)")


# --- Supabase(PostgREST) ------------------------------------------------------------------------

def _http(method, url, key, body=None, prefer=None, what="リクエスト"):
    headers = {"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    if prefer:
        headers["Prefer"] = prefer
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=HTTP_TIMEOUT_SECONDS) as response:
            raw = response.read()
    except urllib.error.HTTPError as e:
        # PostgREST のエラーは code だけを出す(message には送った値が載ることがある)。
        code = ""
        try:
            code = str(json.loads(e.read().decode("utf-8", "replace")).get("code") or "")
        except (ValueError, AttributeError):
            pass
        raise StoreError(f"{what}: HTTP {e.code} {code}".rstrip()) from None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise StoreError(f"{what}: {type(e).__name__}") from None
    return json.loads(raw) if raw else None


class ChatStore:
    """chat_messages の読み書き。1人ぶん(user_id)だけを扱う。"""

    def __init__(self, url, service_key, user_id, http=_http):
        self._endpoint = f"{url.rstrip('/')}/rest/v1/{TABLE}"
        self._key = service_key
        self._user = urllib.parse.quote(user_id, safe="")
        self._user_id = user_id
        self._http = http

    def queued(self):
        """PC がまだ取っていない発言を、古い順に返す。"""
        query = f"user_id=eq.{self._user}&role=eq.user&status=eq.queued&order=created_at.asc&limit=20&select=id,body,created_at"
        return self._http("GET", f"{self._endpoint}?{query}", self._key, what="待ちの取得") or []

    def start_reply(self, reply_to):
        """返事の行を「書いている途中」で作り、その id を返す。"""
        row = {"user_id": self._user_id, "role": "assistant", "status": "working", "body": "", "reply_to": reply_to}
        rows = self._http("POST", self._endpoint, self._key, body=row, prefer="return=representation", what="返事の行の作成")
        return rows[0]["id"]

    def claim(self, message_id):
        """発言を「取った」にする。待ちのままだった行だけが変わるので、二重に取らない。取れたら True。"""
        query = f"id=eq.{urllib.parse.quote(message_id, safe='')}&status=eq.queued"
        rows = self._http("PATCH", f"{self._endpoint}?{query}", self._key, body={"status": "done"},
                          prefer="return=representation", what="発言の受け取り")
        return bool(rows)

    def write_reply(self, reply_id, body, status):
        query = f"id=eq.{urllib.parse.quote(reply_id, safe='')}"
        self._http("PATCH", f"{self._endpoint}?{query}", self._key, body={"body": body, "status": status},
                   prefer="return=minimal", what="返事の書き込み")

    def delete(self, message_id):
        query = f"id=eq.{urllib.parse.quote(message_id, safe='')}"
        self._http("DELETE", f"{self._endpoint}?{query}", self._key, prefer="return=minimal", what="行の削除")

    def fail_working(self, text):
        """書いている途中のまま残った返事を、失敗にする(前回の実行が途中で止まった跡)。"""
        query = f"user_id=eq.{self._user}&role=eq.assistant&status=eq.working"
        self._http("PATCH", f"{self._endpoint}?{query}", self._key, body={"body": text, "status": "error"},
                   prefer="return=minimal", what="途中の返事の後始末")

    def recent(self, limit, before):
        """`before` より前の、終わったやりとりを古い順に返す(新しいセッションへの引き継ぎ用)。"""
        query = (f"user_id=eq.{self._user}&status=in.(done,error)&created_at=lt.{urllib.parse.quote(before, safe='')}"
                 f"&order=created_at.desc&limit={int(limit)}&select=role,body,created_at")
        rows = self._http("GET", f"{self._endpoint}?{query}", self._key, what="直近のやりとりの取得") or []
        return list(reversed(rows))


# --- セッションの写像(画面の1本の会話 ↔ Claude Code のセッション) ----------------------------------

def session_day(now):
    """朝 4 時で区切った日付。深夜のやりとりは前の日のセッションに続ける。"""
    return (now - timedelta(hours=DAY_BOUNDARY_HOUR)).strftime("%Y-%m-%d")


def _seconds_since_reply(state, now):
    """前の返事が終わってからの秒数。記録が無い・読めないときは None。"""
    try:
        return (now - datetime.fromisoformat(state["replied_at"])).total_seconds()
    except (KeyError, TypeError, ValueError):
        return None


def pick_session(state, now, new_id=lambda: str(uuid.uuid4())):
    """(session_id, 新しく始めるか) を返す。

    続けるのは、前の返事から間があいておらず、日付が同じで、文脈が小さいときだけ。前の返事の時刻が
    分からないとき(この項目を持たない古い状態ファイル)も、新しくする。
    """
    same_day = state.get("day") == session_day(now)
    small = int(state.get("context_tokens") or 0) < CONTEXT_TOKEN_LIMIT
    idle = _seconds_since_reply(state, now)
    recent = idle is not None and 0 <= idle < IDLE_NEW_SESSION_SECONDS
    if state.get("session_id") and same_day and small and recent:
        return state["session_id"], False
    return new_id(), True


def load_state(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            state = json.load(f)
        return state if isinstance(state, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def save_state(path, state):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False)
    os.replace(tmp, path)


def _clip(text, limit):
    text = " ".join(text.split())
    return text if len(text) <= limit else text[:limit] + "…"


def build_prompt(bodies, history, is_new):
    """Claude に渡す1回ぶんの入力。新しいセッションの最初だけ、直近のやりとりの控えを前に付ける。"""
    said = "\n\n".join(bodies)
    if not is_new or not history:
        return said
    lines = ["(このチャット欄の直近のやりとり。新しいセッションへの引き継ぎの控えで、本人の新しい発言ではない)"]
    for row in history:
        who = "本人" if row.get("role") == "user" else "あなた"
        lines.append(f"{who}: {_clip(row.get('body') or '', HISTORY_CHARS)}")
    lines += ["", "(ここから、本人の新しい発言)", said]
    return "\n".join(lines)


def find_claude():
    found = shutil.which("claude")
    if found:
        return found
    fallback = os.path.join(os.path.expanduser("~"), ".local", "bin", "claude.exe")
    return fallback if os.path.exists(fallback) else None


def build_command(claude, session_id, is_new, model=DEFAULT_MODEL, effort=DEFAULT_EFFORT):
    command = [
        claude, "-p",
        "--model", model, "--effort", effort,
        *(["--fallback-model", FALLBACK_MODEL] if model != FALLBACK_MODEL else []),
        "--autocompact", AUTOCOMPACT_WINDOW,
        "--output-format", "stream-json", "--verbose", "--include-partial-messages",
        "--permission-mode", "default",
        "--strict-mcp-config",
        "--tools", ",".join(TOOLS),
        "--allowedTools", *ALLOWED,
        "--disallowedTools", *DISALLOWED,
        "--append-system-prompt", CHAT_RULES,
    ]
    return command + (["--session-id", session_id] if is_new else ["--resume", session_id])


class StreamReader:
    """claude -p --output-format stream-json の行を読み、いま書いている本文と、最後の結果を持つ。"""

    def __init__(self):
        self.text = ""           # いま書いている返事(1つのメッセージぶん)。道具を使う前の独り言もここに入る
        self.result = None       # 最後の result の行
        self.context_tokens = 0  # 直近の API 呼び出しの入力の大きさ(セッションを切り替える目安)

    def feed(self, line):
        """1行読む。表示する本文が変わったら True。"""
        try:
            event = json.loads(line)
        except ValueError:
            return False
        if not isinstance(event, dict) or event.get("parent_tool_use_id"):
            return False
        kind = event.get("type")
        if kind == "stream_event":
            inner = event.get("event") or {}
            if inner.get("type") == "message_start":
                changed = self.text != ""
                self.text = ""
                return changed
            delta = inner.get("delta") or {}
            if inner.get("type") == "content_block_delta" and delta.get("type") == "text_delta":
                self.text += delta.get("text") or ""
                return True
        elif kind == "assistant":
            usage = (event.get("message") or {}).get("usage") or {}
            total = sum(int(usage.get(k) or 0) for k in
                        ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
            if total:
                self.context_tokens = total
        elif kind == "result":
            self.result = event
        return False


def _kill_tree(process):
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True)
    else:
        process.kill()


def run_claude(command, prompt, cwd, on_partial, timeout=REPLY_TIMEOUT_SECONDS, popen=subprocess.Popen):
    """Claude Code を1回呼ぶ。(本文, 失敗の理由 or None, StreamReader) を返す。"""
    try:
        process = popen(
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, cwd=cwd,
            text=True, encoding="utf-8", errors="replace",
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except OSError as e:
        return "", f"Claude Code を起動できなかった({type(e).__name__})", StreamReader()

    timed_out = threading.Event()

    def on_timeout():
        timed_out.set()
        _kill_tree(process)

    timer = threading.Timer(timeout, on_timeout)
    timer.start()
    reader = StreamReader()
    try:
        process.stdin.write(prompt)
        process.stdin.close()
        for line in process.stdout:
            if reader.feed(line):
                on_partial(reader.text)
        process.wait()
    finally:
        timer.cancel()

    if timed_out.is_set():
        return reader.text, f"{timeout // 60}分たっても終わらなかったので止めた", reader
    result = reader.result
    if result is None:
        return reader.text, f"Claude Code が途中で終わった(終了コード {process.returncode})", reader
    text = (result.get("result") or "").strip() or reader.text.strip()
    if result.get("is_error"):
        return text, "Claude Code がエラーを返した", reader
    return text, None, reader


# --- 1回ぶんの処理 --------------------------------------------------------------------------------

def log(message):
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"{stamp} {message}"
    print(line, file=sys.stderr, flush=True)
    try:
        os.makedirs(state_dir(), exist_ok=True)
        with open(os.path.join(state_dir(), "bridge.log"), "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def process_queue(store, state_path, options, now=datetime.now, runner=run_claude):
    """待ちの発言があれば、まとめて1つの返事を書く。処理したら True。"""
    rows = store.queued()
    if not rows:
        return False

    # 返事の行を先に作ってから発言を「取った」にする。逆の順だと、画面から見て「待ちが何も無い」瞬間ができ、
    # 画面が長い間隔の問い合わせに戻って、返事が出るのが遅れる。
    reply_id = store.start_reply(rows[-1]["id"])
    claimed = [row for row in rows if store.claim(row["id"])]
    if not claimed:
        store.delete(reply_id)
        return False

    state = load_state(state_path)
    session_id, is_new = pick_session(state, now())
    history = store.recent(HISTORY_MESSAGES, claimed[0]["created_at"]) if is_new else []
    prompt = build_prompt([row["body"] for row in claimed], history, is_new)

    last_write = [0.0]

    def on_partial(text):
        if time.monotonic() - last_write[0] < PARTIAL_WRITE_INTERVAL_SECONDS:
            return
        last_write[0] = time.monotonic()
        try:
            store.write_reply(reply_id, text, "working")
        except StoreError:
            pass  # 途中経過は落としてよい。最後の書き込みで全文が入る。

    started = time.monotonic()
    command = build_command(options.claude, session_id, is_new, options.model, options.effort)
    text, failure, reader = runner(command, prompt, options.cwd, on_partial)
    if failure and not is_new and reader.result is None and not text:
        # 続きのセッションを開けなかった(記録が消えた等)。新しいセッションで1回だけやり直す。
        session_id, is_new = str(uuid.uuid4()), True
        history = store.recent(HISTORY_MESSAGES, claimed[0]["created_at"])
        prompt = build_prompt([row["body"] for row in claimed], history, True)
        command = build_command(options.claude, session_id, True, options.model, options.effort)
        text, failure, reader = runner(command, prompt, options.cwd, on_partial)

    if failure:
        body = f"{text}\n\n(答えきれなかった: {failure})" if text else f"答えられなかった: {failure}"
        store.write_reply(reply_id, body.strip(), "error")
    else:
        store.write_reply(reply_id, text or "(返事が空だった)", "done")

    if reader.result is not None:
        save_state(state_path, {
            "session_id": session_id,
            "day": session_day(now()),
            "replied_at": now().isoformat(timespec="seconds"),
            "context_tokens": reader.context_tokens,
            "turns": (0 if is_new else int(state.get("turns") or 0)) + 1,
        })
    log(f"answered messages={len(claimed)} new_session={is_new} ok={failure is None} "
        f"seconds={time.monotonic() - started:.1f} context={reader.context_tokens}")
    return True


def _try_lock(path):
    handle = open(path, "a+")
    try:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        return None
    return handle


def acquire_lock(path, wait_until=None, sleep=time.sleep, clock=time.monotonic):
    """同じ環境のブリッジを2つ同時に働かせない(同じセッションを同時に続けると壊れる)。取れなければ None。

    wait_until(time.monotonic の時刻)を渡すと、その時刻まで、前の回が終わるのを待って引き継ぐ。
    待たずに諦める形だと、前の回が返事を書いている最中に起動した回が捨てられ、前の回が書き終えて終了したあと、
    次の起動まで誰も発言を見ていない時間ができる(2026-12-27 に手元で実測: 返事が分の境目をまたぎ、35 秒あいた)。
    """
    os.makedirs(os.path.dirname(path), exist_ok=True)
    while True:
        handle = _try_lock(path)
        if handle is not None:
            return handle
        if wait_until is None or clock() >= wait_until:
            return None
        sleep(LOCK_RETRY_SECONDS)


def poll_interval(state_path, last_activity, now=datetime.now, clock=time.monotonic):
    """次の問い合わせまでの秒数。直前にやりとりがあれば短く、無ければ長く。

    「直前」は、この実行の中で最後に発言を処理した時刻(last_activity。無ければ None)と、状態ファイルに残る
    前の返事の時刻の、どちらかで決める。定時タスクは 1 分ごとに新しいプロセスを起こすので、プロセスの中の時計だけで
    決めると、起動のたびに「直後」扱いになる(2026-12-27 まではそうなっていて、待ちが無い間も 2 秒おきに問い合わせていた)。
    """
    if last_activity is not None and clock() - last_activity < ACTIVE_WINDOW_SECONDS:
        return ACTIVE_INTERVAL_SECONDS
    idle = _seconds_since_reply(load_state(state_path), now())
    if idle is not None and 0 <= idle < ACTIVE_WINDOW_SECONDS:
        return ACTIVE_INTERVAL_SECONDS
    return IDLE_INTERVAL_SECONDS


def parse_args(argv):
    parser = argparse.ArgumentParser(description="monocore のチャット欄と、この PC の Claude Code をつなぐ")
    parser.add_argument("--env", choices=["remote", "local"], default="remote",
                        help="remote=本番(既定。スマホが見ているのはこちら)/ local=手元の Supabase(開発用)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--once", action="store_true", help="待ちを1回処理して終わる")
    mode.add_argument("--for", dest="for_seconds", type=int,
                      help="起動からこの秒数だけ見張って終わる(定時タスク用)。前の回が働いていたら、終わるのを待って引き継ぐ")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--effort", default=DEFAULT_EFFORT)
    parser.add_argument("--cwd", default=DEFAULT_CWD, help="Claude Code の作業フォルダ(読める範囲になる)")
    parser.add_argument("--repo", default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                        help="--env local のとき、npx supabase status を実行するフォルダ")
    parser.add_argument("--local-email", default="dev@localhost", help="--env local のときの相手(開発用のユーザー)")
    return parser.parse_args(argv)


def main(argv=None):
    started = time.monotonic()
    options = parse_args(sys.argv[1:] if argv is None else argv)
    options.claude = find_claude()
    if not options.claude:
        print("claude が見つかりません", file=sys.stderr)
        return 2
    try:
        if options.env == "local":
            url, key, user_id = load_local_config(options.repo, options.local_email)
        else:
            url, key, user_id = load_remote_config()
    except (ConfigError, StoreError) as e:
        print(str(e), file=sys.stderr)
        return 2

    # chat_history.py(Claude が Bash で呼ぶ)が、同じ DB を読むための指定。鍵は渡さない(あちらが自分で読む)。
    os.environ["MONOCORE_CHAT_ENV"] = options.env
    os.environ["MONOCORE_CHAT_REPO"] = options.repo
    os.environ["MONOCORE_CHAT_LOCAL_EMAIL"] = options.local_email

    # --for のとき: 前の回がまだ働いていたら、自分の持ち時間の終わりまで、終わるのを待って引き継ぐ。
    # 持ち時間は起動した時刻から数える(待った分だけ後ろへ延ばすと、次の回との重なりが無くなる)。
    deadline = None if options.for_seconds is None else started + options.for_seconds
    lock = acquire_lock(os.path.join(state_dir(), f"{options.env}.lock"), wait_until=deadline)
    if lock is None:
        return 0  # ほかの回が働き続けている(--for で待ちきれなかった / --once や常駐で、既に動いている)。

    store = ChatStore(url, key, user_id)
    state_path = os.path.join(state_dir(), f"{options.env}.json")
    try:
        store.fail_working("この PC の側が途中で止まった。もう一度送ってほしい")
    except StoreError as e:
        log(f"startup cleanup failed: {e}")

    last_activity = None
    log(f"start env={options.env} mode={'once' if options.once else ('for' if deadline else 'forever')}")
    while True:
        try:
            if process_queue(store, state_path, options):
                last_activity = time.monotonic()
                continue  # 返事を書いている間に届いた発言を、待たずに拾う。
        except StoreError as e:
            log(f"store error: {e}")
        if options.once or (deadline is not None and time.monotonic() >= deadline):
            return 0
        time.sleep(poll_interval(state_path, last_activity))


if __name__ == "__main__":
    sys.exit(main())
