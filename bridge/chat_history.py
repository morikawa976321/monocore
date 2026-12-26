"""チャット欄の会話の記録(chat_messages)を読む。読み取り専用。

チャット欄の裏の Claude Code のセッションは、毎朝新しくなり、日中は自動で要約される(docs/chat.md)。
そこで落ちた細部を、会話の記録そのものから読み直すための道具。チャット欄の Claude が Bash で呼ぶ。

    py -3.14 -X utf8 chat_history.py search <語> [--limit 20]    本文にその語を含むやりとり(新しいものから拾い、古い順に出す)
    py -3.14 -X utf8 chat_history.py day 2026-12-24              その日のやりとり
    py -3.14 -X utf8 chat_history.py recent [--limit 20]         直近のやりとり

どの DB を読むかは、ブリッジが環境変数で渡す(MONOCORE_CHAT_ENV ほか。無ければ本番)。鍵は表示しない。
"""
import argparse
import os
import sys
import urllib.parse
from datetime import datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import chat_bridge as cb  # noqa: E402

# 1通あたりに出す長さ。全文は要らないことが多く、長い返事で文脈を埋めない。
BODY_CHARS = 600
MAX_LIMIT = 100
_FIELDS = "role,body,created_at"


def _base(user_id):
    return f"user_id=eq.{urllib.parse.quote(user_id, safe='')}&status=in.(done,error)&select={_FIELDS}"


def search_query(user_id, word, limit):
    # PostgREST の ilike は * がワイルドカード。語は全部エンコードする(& や + が条件の区切りに化けないように)。
    pattern = "*" + urllib.parse.quote(word, safe="") + "*"
    return f"{_base(user_id)}&body=ilike.{pattern}&order=created_at.desc&limit={int(limit)}"


def day_query(user_id, day):
    start = datetime.strptime(day, "%Y-%m-%d").astimezone()  # この PC の時計での 0 時
    end = start + timedelta(days=1)

    def stamp(d):
        # 時刻の + は、エンコードしないと空白と読まれて条件が壊れる。
        return urllib.parse.quote(d.isoformat(), safe="")

    return f"{_base(user_id)}&created_at=gte.{stamp(start)}&created_at=lt.{stamp(end)}&order=created_at.asc&limit={MAX_LIMIT}"


def recent_query(user_id, limit):
    return f"{_base(user_id)}&order=created_at.desc&limit={int(limit)}"


def format_rows(rows):
    lines = []
    for row in rows:
        when = datetime.fromisoformat(row["created_at"]).astimezone().strftime("%Y-%m-%d %H:%M")
        who = "本人" if row["role"] == "user" else "Claude"
        lines.append(f"{when} {who}: {cb._clip(row['body'], BODY_CHARS)}")
    return "\n".join(lines)


def load_config():
    if os.environ.get("MONOCORE_CHAT_ENV") == "local":
        return cb.load_local_config(os.environ["MONOCORE_CHAT_REPO"], os.environ.get("MONOCORE_CHAT_LOCAL_EMAIL", "dev@localhost"))
    return cb.load_remote_config()


def main(argv=None, http=cb._http):
    parser = argparse.ArgumentParser(description="チャット欄の会話の記録を読む(読み取り専用)")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("search")
    p.add_argument("word")
    p.add_argument("--limit", type=int, default=20)
    p = sub.add_parser("day")
    p.add_argument("day", help="YYYY-MM-DD")
    p = sub.add_parser("recent")
    p.add_argument("--limit", type=int, default=20)
    args = parser.parse_args(sys.argv[1:] if argv is None else argv)

    try:
        url, key, user_id = load_config()
        limit = max(1, min(getattr(args, "limit", MAX_LIMIT), MAX_LIMIT))
        if args.command == "search":
            query, newest_first = search_query(user_id, args.word, limit), True
        elif args.command == "day":
            query, newest_first = day_query(user_id, args.day), False
        else:
            query, newest_first = recent_query(user_id, limit), True
        rows = http("GET", f"{url.rstrip('/')}/rest/v1/{cb.TABLE}?{query}", key, what="会話の記録の取得") or []
    except (cb.ConfigError, cb.StoreError, ValueError, KeyError) as e:
        print(f"読めなかった: {e}", file=sys.stderr)
        return 1
    if newest_first:
        rows = list(reversed(rows))
    print(format_rows(rows) if rows else "見つからなかった")
    return 0


if __name__ == "__main__":
    sys.exit(main())
