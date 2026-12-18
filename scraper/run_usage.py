"""
claude / agy / cursor の利用枠を1回取って Supabase の usage_windows へ反映する。タスクスケジューラが定期起動する。

    pythonw.exe run_usage.py                      # 本番(remote)へ1回
    python run_usage.py --env local --dry-run     # 取って表示するだけ(書き込まない)
    python run_usage.py cursor-login              # cursor 用の専用ログインを作る(人の承認が1回要る)
    python run_usage.py cursor-login --probe      # 更新の連鎖を実測してからトークンを保存する

3つのソースは独立に扱う。1つが失敗しても他は書き、失敗したソースは値を触らず last_error だけを書く
(usage_store.py)。取り方と実測の根拠は docs/usage-monitor-research.md。

claude と agy は CLI を子プロセスで呼ぶ。pythonw(コンソール無し)から呼ぶので CREATE_NO_WINDOW を付け、
作業ディレクトリはプロジェクトの外(temp)にして、claude がリポジトリの設定やフックを拾わないようにする。
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import webbrowser
from datetime import datetime, timezone

import health
from log_config import get_logger
from store import StoreError, load_env_config
from usage_cursor import (
    CursorAuthError,
    CursorUnavailable,
    TokenFile,
    fetch_usage,
    login_url,
    new_pkce,
    probe_refresh_chain,
    wait_for_login,
)
from usage_parsers import ParseError, parse_agy_usage, parse_claude_usage, parse_cursor_usage
from usage_store import UsageStore

logger = get_logger(__name__)

CLI_TIMEOUT_SECONDS = 90
CREATE_NO_WINDOW = 0x08000000
# agy は前回の更新確認から15分以上空くと裏で自動更新のプロセスを起動し、その子が新しいコンソールを開く。
# 孫なので CREATE_NO_WINDOW では抑えられず、30分ごとの定期実行のたびに窓が一瞬出た(2026-12-12 実測)。
# この呼び出しだけ自動更新を止める(ほかで agy を使うときは従来どおり更新される)。
AGY_ENV = {"AGY_CLI_DISABLE_AUTO_UPDATE": "true"}


class SourceError(Exception):
    """1つのソースの失敗。code は usage_windows.last_error の分類コード。"""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def find_exe(name, fallbacks):
    found = shutil.which(name)
    if found:
        return found
    for path in fallbacks:
        if path and os.path.exists(path):
            return path
    return None


def run_cli(args, runner=subprocess.run, extra_env=None):
    """CLI を呼んで標準出力を返す。起動できない・時間切れ・非0終了は SourceError('unavailable')。"""
    try:
        completed = runner(
            args,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=CLI_TIMEOUT_SECONDS,
            stdin=subprocess.DEVNULL,
            cwd=tempfile.gettempdir(),
            env={**os.environ, **extra_env} if extra_env else None,
            creationflags=CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except (OSError, subprocess.TimeoutExpired) as e:
        raise SourceError("unavailable", f"{os.path.basename(args[0])} を実行できませんでした: {type(e).__name__}") from None
    if completed.returncode != 0:
        raise SourceError("unavailable", f"{os.path.basename(args[0])} が終了コード {completed.returncode} で終わりました")
    return completed.stdout


def collect_claude(now, runner=subprocess.run):
    exe = find_exe("claude", [os.path.join(os.path.expanduser("~"), ".local", "bin", "claude.exe")])
    if not exe:
        raise SourceError("unavailable", "claude が見つかりません")
    out = run_cli([exe, "-p", "/usage", "--no-session-persistence", "--output-format", "json"], runner)
    try:
        text = json.loads(out.strip().splitlines()[-1])["result"]
    except (ValueError, KeyError, IndexError, TypeError):
        raise SourceError("parse_failed", "claude の出力が JSON として読めません") from None
    try:
        return parse_claude_usage(text, now)
    except ParseError as e:
        raise SourceError("parse_failed", str(e)) from None


def collect_agy(now, runner=subprocess.run):
    exe = find_exe("agy", [os.path.join(os.environ.get("LOCALAPPDATA", ""), "agy", "bin", "agy.exe")])
    if not exe:
        raise SourceError("unavailable", "agy が見つかりません")
    out = run_cli([exe, "usage", "--json"], runner, AGY_ENV)
    try:
        return parse_agy_usage(json.loads(out))
    except ValueError:
        raise SourceError("parse_failed", "agy の出力が JSON として読めません") from None
    except ParseError as e:
        raise SourceError("parse_failed", str(e)) from None


def collect_cursor(now, token_file=None, session=None):
    try:
        usage, plan = fetch_usage(token_file or TokenFile(), session)
    except CursorAuthError as e:
        raise SourceError(e.code, "cursor のログインが無い、または失効しています(cursor-login で作り直す)") from None
    except CursorUnavailable as e:
        raise SourceError("unavailable", str(e)) from None
    try:
        return parse_cursor_usage(usage, plan)
    except ParseError as e:
        raise SourceError("parse_failed", str(e)) from None


SOURCES = (("claude", collect_claude), ("agy", collect_agy), ("cursor", collect_cursor))


def record_health(service, error=None):
    """ソース1つの回の結果を生存記録(health.py)へ書く。error が None なら成功。"""
    if error is None:
        health.record_success(f"usage-{service}")
    else:
        health.record_failure(f"usage-{service}", error)


def run_collect(store, now, sources=SOURCES, dry_run=False, record=None):
    """各ソースを独立に取って書く。失敗したソースの名前のリストを返す。

    record(service, error) は回の結果の通知先(health.py の生存記録)。error は失敗の短い理由で、成功なら None。
    dry_run では呼ばない(書き込みをしない回を成功とは数えない)。
    """
    now_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    failed = []
    for service, collect in sources:
        try:
            rows = collect(now)
        except SourceError as e:
            logger.warning("%s: 取得に失敗しました (%s): %s", service, e.code, e)
            failed.append(service)
            code = e.code
            reason = f"{e.code}: {e}"
        except Exception as e:  # 想定外でも他のソースは続ける。文面はログにだけ(トークンは持たない設計)。
            logger.error("%s: 想定外の失敗: %s", service, type(e).__name__)
            failed.append(service)
            code = "error"
            reason = f"想定外の失敗: {type(e).__name__}"
        else:
            if dry_run:
                for row in rows:
                    logger.info("[dry-run] %s %s %.1f%% resets=%s", service, row["window_key"], row["used_percent"], row["resets_at"])
                continue
            try:
                store.upsert_windows(rows, now_iso)
            except StoreError as e:
                # DB に書けなかった。他のソースは続ける(失敗の記録も同じ DB なので試みない)。
                logger.error("%s: 保存に失敗しました: %s", service, e)
                failed.append(service)
                if record:
                    record(service, f"保存に失敗: {e}")
                continue
            logger.info("%s: %d 窓を保存しました", service, len(rows))
            if record:
                record(service, None)
            continue
        if not dry_run:
            if record:
                record(service, reason)
            try:
                store.mark_failed(service, code, now_iso)
            except StoreError as e:
                logger.error("%s: 失敗の記録にも失敗しました: %s", service, e)
    return failed


def record_all_failed(reason, dry_run):
    """収集の外側(接続設定・想定外の例外)で落ちた回。全ソースに失敗を書く(最後の成功の時刻は health.py が残す)。"""
    if dry_run:
        return
    for service, _ in SOURCES:
        record_health(service, reason)


def cursor_login(minutes, probe, token_file=None, open_browser=True):
    token_file = token_file or TokenFile()
    pkce = new_pkce()
    url = login_url(pkce)
    print("次のページを開いて、Cursor にログインして承認してください(承認すると自動で続きます):")
    print(url)
    if open_browser:
        webbrowser.open(url)
    tokens = wait_for_login(pkce, minutes)
    if tokens is None:
        print(f"{minutes} 分以内に承認されませんでした。もう一度実行してください。")
        return 1
    if probe:
        result, tokens = probe_refresh_chain(tokens)
        print("更新の連鎖の実測(真偽値のみ。トークンは出していません):")
        print(json.dumps(result, ensure_ascii=False, indent=2))
        print("rolling =", tokens.get("rolling", False))
    tokens["savedAt"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    token_file.save(tokens)
    print("ログインを保存しました(DPAPI で暗号化。トークンは表示していません)。")
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description="claude / agy / cursor の利用枠を取って Supabase へ反映する")
    sub = parser.add_subparsers(dest="command")
    parser.add_argument("--env", choices=["local", "remote"], default="remote")
    parser.add_argument("--dry-run", action="store_true", help="取って表示するだけ。書き込まない")
    login = sub.add_parser("cursor-login", help="cursor 用の専用ログインを作る(人の承認が1回要る)")
    login.add_argument("--probe", action="store_true", help="更新の連鎖を実測してから保存する")
    login.add_argument("--minutes", type=int, default=30, help="承認を待つ分数(既定 30)")
    args = parser.parse_args(argv)

    if args.command == "cursor-login":
        return cursor_login(args.minutes, args.probe)

    try:
        store = None
        if not args.dry_run:
            url, service_key = load_env_config(args.env)
            store = UsageStore(url, service_key)
        failed = run_collect(store, datetime.now(timezone.utc), dry_run=args.dry_run, record=None if args.dry_run else record_health)
    except StoreError as e:
        logger.error("%s", e)
        record_all_failed(str(e), args.dry_run)
        return 1
    except Exception as e:
        logger.error("利用枠の収集に失敗しました: %s", type(e).__name__)
        record_all_failed(f"収集に失敗: {type(e).__name__}", args.dry_run)
        return 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
