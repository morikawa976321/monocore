-- -------------------------------------------------------
-- usage_windows — AI サービス(claude / agy / cursor)の利用枠の最新値。(サービス, 窓) につき1行
--
-- 投入経路: monocore/scraper の run_usage.py(タスクスケジューラが定期起動)が upsert する。
-- 画面(利用枠モーダル)からは SELECT のみ。取り方の調査と実測は docs/usage-monitor-research.md。
--
-- 持つのは「最新値だけ」で、履歴は持たない。消費ペースを見る場面が具体的になったら、そのとき履歴の表を足す
-- (2026-12-10。使う場面が決まっていないうちに行が増え続ける設計を入れない)。値は何度でも取り直せる導出物で、
-- 消えても次の収集で戻るので、articles と違いバックアップは要らない。
--
-- 失敗の持ち方: 取れなかった回は値を上書きしない。attempted_at と last_error だけを、そのサービスの行に書く。
-- 画面は observed_at(最後に取れた時刻)と last_error で「不明」「古い」を出し、取れていない値を 0% に見せない。
-- 一度も成功していないサービス(cursor のログイン前など)には書き込み先の行が無いので、値が無い印の行を1つ置く:
-- window_key = 'no_data'、used_percent と observed_at が NULL、last_error に理由。NULL は「不明」で、0 とは別。
-- そのサービスが初めて成功したときに収集側がこの行を消す。
-- last_error は短い分類コードだけで、例外の文面は入れない(トークンや出力の断片が載るため)。
-- コードは scraper/usage_store.py の ERROR_CODES が正: auth_missing(cursor のログインが無い) /
-- auth_expired(cursor のログインが失効) / unavailable(CLI や通信の失敗) / parse_failed(出力の形が想定と違う) / error(想定外)。
--
-- window_key の語彙(サービスごと。画面が名前に直す):
--   claude: session_5h / week_all / week_fable
--   agy:    gemini_5h / gemini_week / 3p_5h / 3p_week   (3p = Claude and GPT models の群)
--   cursor: month_total / month_auto / month_api
--   (全サービス共通) no_data: 一度も成功していないサービスの印の行(上記)
-- used_percent は「使った割合」(0〜100)に直して持つ。agy は元が残量率なので 100 から引いた値。
-- 上限は CHECK しない(cursor の総合は、サービス側の定義次第で 100 を超えうる)。
-- resets_at が NULL なのは、リセット時刻が出ない窓(claude の 5時間枠が 0% のとき等)。嘘の時刻を入れない。
-- detail は窓ごとの生の値(cursor の totalSpend / includedSpend / bonusSpend / limit など)。
-- 意味が分かったときに再計算できるよう、写した率とは別に残す。
-- -------------------------------------------------------
CREATE TABLE public.usage_windows (
    service      TEXT NOT NULL,
    window_key   TEXT NOT NULL,
    used_percent DOUBLE PRECISION,
    resets_at    TIMESTAMPTZ,
    observed_at  TIMESTAMPTZ,
    attempted_at TIMESTAMPTZ NOT NULL,
    last_error   TEXT,
    detail       JSONB NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (service, window_key),
    CONSTRAINT usage_windows_service_known CHECK (service IN ('claude', 'agy', 'cursor')),
    CONSTRAINT usage_windows_window_key_not_blank CHECK (btrim(window_key) <> ''),
    -- NaN・Infinity は >= を通らないので、まとめて弾かれる。
    CONSTRAINT usage_windows_used_percent_non_negative CHECK (used_percent >= 0),
    CONSTRAINT usage_windows_last_error_not_blank CHECK (last_error IS NULL OR btrim(last_error) <> ''),
    -- 値と観測時刻は一組: 値があれば「いつ取れたか」があり、値が無ければ(印の行)どちらも無い。
    CONSTRAINT usage_windows_value_and_observed_together CHECK ((used_percent IS NULL) = (observed_at IS NULL)),
    -- 値の無い行は、取れなかった理由を必ず持つ(理由の無い「不明」は画面が説明できない)。
    CONSTRAINT usage_windows_unknown_has_reason CHECK (used_percent IS NOT NULL OR last_error IS NOT NULL)
);

ALTER TABLE public.usage_windows ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users can select usage_windows"
ON public.usage_windows
FOR SELECT
TO authenticated
USING (true);

-- Supabase の既定の権限は anon と authenticated に ALL を付ける。書き込みのポリシーが無い RLS だけに頼ると、
-- authenticated の UPDATE / DELETE は権限エラーではなく黙って 0 行になる(実測 2026-12-10)。権限の層でも拒否するため、
-- authenticated からも外して SELECT だけ付け直す。
REVOKE ALL ON public.usage_windows FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.usage_windows TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.usage_windows TO service_role;
