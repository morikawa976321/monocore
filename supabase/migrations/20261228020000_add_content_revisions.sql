-- =======================================================
-- 予定・日次メモ・inbox の過去の内容を残し、画面の「1つ戻す」で何段でも戻れるようにする(2026-12-28)
-- =======================================================
-- 本人の要望: 「日次メモもアプリUIから上書きを戻せるようにする。スケジュール、日次メモ、インボックスの
-- 履歴を複数保持し巻き戻せるようにする」。決定と理由は docs/decisions.md「1つ戻す・進む」。
--
-- inbox_revisions(2026-08-30)は自動保存(500ms)のたびに1件使い、直近50件が 8分半〜約4日分にしか
-- ならなかった(2026-12-13〜27 の定期バックアップで実測)。ここでは「ひと続きに打った分」を1件にまとめる。
-- 上書きされる前の内容は、次のどれかのときだけ残す:
--   - 前の保存から10秒以上たっている(手を止めた区切り)
--   - 10文字以上が一度に消える・置き換わる(全選択して消した、など。打っている途中でも直前が残る)
--   - 画面以外が書く(service_role。AI のスキルなど。auth.uid() が NULL)、または行を消す
-- 同じ規則を画面側(src/lib/undo/history.ts)も持つ。片方だけ変えると、再読み込みの前と後で1回に戻る量が変わる。
--
-- target は 'inbox' / 'note:YYYY-MM-DD' / 'schedule:YYYY-MM-DD'。予定は1日分を画面と同じ文字列(日本時間)で持つ。
-- 件数は inbox 200、予定とメモは1日につき各50。inbox の実測の保存間隔に当てはめると1日約6件 = 約1か月分。
-- =======================================================

CREATE TABLE public.content_revisions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    target TEXT NOT NULL CHECK (target ~ '^(inbox|(note|schedule):\d{4,}-\d{2}-\d{2})$'),
    content TEXT NOT NULL CHECK (content <> ''),
    -- その内容を保存した時刻(上書きされた時刻ではない)。
    saved_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX idx_content_revisions_user_id_target_id
    ON public.content_revisions (user_id, target, id DESC);

ALTER TABLE public.content_revisions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can select their own content revisions"
ON public.content_revisions
FOR SELECT
USING (auth.uid() = user_id);

-- 書くのは下の関数だけ。画面も AI も読むだけ。
REVOKE ALL ON public.content_revisions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.content_revisions TO authenticated, service_role;

-- -------------------------------------------------------
-- 前の内容のうち、消えた・置き換わった部分の文字数(先頭と末尾の一致を除いた残り)。
-- inbox は約5千字あるので、1文字ずつではなく二分探索で一致の長さを求める。
-- -------------------------------------------------------
CREATE FUNCTION public.replaced_char_count(p_old TEXT, p_new TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
    v_limit INTEGER := least(length(p_old), length(p_new));
    v_prefix INTEGER := 0;
    v_suffix INTEGER := 0;
    v_high INTEGER;
    v_mid INTEGER;
BEGIN
    v_high := v_limit;
    WHILE v_prefix < v_high LOOP
        v_mid := (v_prefix + v_high + 1) / 2;
        IF left(p_old, v_mid) = left(p_new, v_mid) THEN v_prefix := v_mid; ELSE v_high := v_mid - 1; END IF;
    END LOOP;

    v_high := v_limit - v_prefix;
    WHILE v_suffix < v_high LOOP
        v_mid := (v_suffix + v_high + 1) / 2;
        IF right(p_old, v_mid) = right(p_new, v_mid) THEN v_suffix := v_mid; ELSE v_high := v_mid - 1; END IF;
    END LOOP;

    RETURN length(p_old) - v_prefix - v_suffix;
END;
$$;

-- -------------------------------------------------------
-- 上書きされる前の内容を、冒頭の規則に当たるときだけ残す。p_new が NULL なら行の削除。
-- -------------------------------------------------------
CREATE FUNCTION public.record_content_revision(
    p_user_id UUID,
    p_target TEXT,
    p_old TEXT,
    p_new TEXT,
    p_old_saved_at TIMESTAMPTZ
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_keep INTEGER := CASE WHEN p_target = 'inbox' THEN 200 ELSE 50 END;
BEGIN
    -- 空は残さない(空に戻すのは消すだけで済み、件数を使う価値が無い)。
    IF p_old IS NULL OR p_old = '' OR p_old IS NOT DISTINCT FROM p_new THEN
        RETURN;
    END IF;

    IF auth.uid() IS NOT NULL
        AND p_new IS NOT NULL
        AND now() - p_old_saved_at < INTERVAL '10 seconds'
        AND replaced_char_count(p_old, p_new) < 10
    THEN
        RETURN;
    END IF;

    INSERT INTO content_revisions (user_id, target, content, saved_at)
    VALUES (p_user_id, p_target, p_old, coalesce(p_old_saved_at, now()));

    DELETE FROM content_revisions
    WHERE user_id = p_user_id
      AND target = p_target
      AND id <= (
          SELECT id
          FROM content_revisions
          WHERE user_id = p_user_id
            AND target = p_target
          ORDER BY id DESC
          OFFSET v_keep
          LIMIT 1
      );
END;
$$;

-- -------------------------------------------------------
-- inbox と日次メモ: 表のトリガーで残す(どちらも行を直接 upsert する)。
-- -------------------------------------------------------
CREATE FUNCTION public.record_text_revision()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_new TEXT := NULL;
BEGIN
    -- ユーザーごと消すときの連鎖削除では残さない(もう居ないユーザーの行は外部キーで入れられず、削除が失敗する)。
    IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = OLD.user_id) THEN
        RETURN NULL;
    END IF;

    IF TG_TABLE_NAME = 'inboxes' THEN
        IF TG_OP = 'UPDATE' THEN v_new := NEW.content; END IF;
        PERFORM record_content_revision(OLD.user_id, 'inbox', OLD.content, v_new, OLD.updated_at);
    ELSE
        IF TG_OP = 'UPDATE' THEN v_new := NEW.body; END IF;
        PERFORM record_content_revision(
            OLD.user_id, 'note:' || to_char(OLD.day_key, 'YYYY-MM-DD'), OLD.body, v_new, OLD.updated_at
        );
    END IF;
    RETURN NULL;
END;
$$;

-- 本文が変わらない保存(inbox を見て閉じただけ、など)では updated_at を進めない。進めると、直後の編集が
-- 「前の保存から10秒以内」に見えて、ずっと前からあった本文が残らない。
DROP TRIGGER update_inboxes_updated_at ON public.inboxes;
CREATE TRIGGER update_inboxes_updated_at
    BEFORE UPDATE ON public.inboxes
    FOR EACH ROW
    WHEN (OLD.content IS DISTINCT FROM NEW.content)
    EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER update_schedule_day_notes_updated_at ON public.schedule_day_notes;
CREATE TRIGGER update_schedule_day_notes_updated_at
    BEFORE UPDATE ON public.schedule_day_notes
    FOR EACH ROW
    WHEN (OLD.body IS DISTINCT FROM NEW.body)
    EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER schedule_day_notes_record_revision
    AFTER UPDATE OR DELETE ON public.schedule_day_notes
    FOR EACH ROW
    EXECUTE FUNCTION public.record_text_revision();

-- inbox_revisions は中身を移して、この表に一本化する。
DROP TRIGGER inboxes_record_revision ON public.inboxes;
DROP FUNCTION public.record_inbox_revision();

INSERT INTO public.content_revisions (user_id, target, content, saved_at)
SELECT user_id, 'inbox', content, revised_at
FROM public.inbox_revisions
WHERE content <> ''
ORDER BY revised_at, id;

DO $$
BEGIN
    IF (SELECT count(*) FROM public.content_revisions)
        <> (SELECT count(*) FROM public.inbox_revisions WHERE content <> '')
    THEN
        RAISE EXCEPTION 'inbox_revisions の移行件数が合わない';
    END IF;
END;
$$;

DROP TABLE public.inbox_revisions;

CREATE TRIGGER inboxes_record_revision
    AFTER UPDATE OR DELETE ON public.inboxes
    FOR EACH ROW
    EXECUTE FUNCTION public.record_text_revision();

-- -------------------------------------------------------
-- 予定: その日の行を消して入れ直すので、表のトリガーでは1日分の前後が見えない。書き込みの RPC の中で残す。
-- -------------------------------------------------------

-- その日の予定を、画面の scheduleRowsToDayContent(src/lib/schedules/text-format.ts)と同じ文字列にする。
-- 時刻は日本時間に固定する(replace_schedules_for_day_as と同じ前提。migration 20261023240000)。
-- 開始が同じ行(起床と朝食など)の並びに id を使わない。id は保存のたびに振り直されるので、変えていない予定が
-- 変わったように見える。並びは画面の読み込み(src/lib/supabase/queries/schedules.ts の getSchedules)と同じにする。
CREATE FUNCTION public.schedule_day_text(p_user_id UUID, p_start TIMESTAMPTZ, p_end TIMESTAMPTZ)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT string_agg(
        to_char(start_at AT TIME ZONE 'Asia/Tokyo', 'HH24MI')
            || coalesce('-' || to_char(end_at AT TIME ZONE 'Asia/Tokyo', 'HH24MI'), '')
            || ' ' || activity,
        E'\n' ORDER BY start_at, end_at NULLS FIRST, activity
    )
    FROM schedules
    WHERE user_id = p_user_id
      AND start_at >= p_start
      AND start_at < p_end;
$$;

-- その日の予定が最後に変わった時刻。空行を足しただけの保存でも行は入れ直されて schedules.updated_at が進むので、
-- それで「前の保存から10秒以上」を測ると、直後の編集で前からあった予定が残らない。NULL なら updated_at で測る。
ALTER TABLE public.schedule_day_revisions ADD COLUMN content_changed_at TIMESTAMPTZ;

-- 以下の2つは、前後の文字列を取って record_content_revision を呼び、変わった時刻を持つ行を足しただけで、ほかは
-- 20260902001000(画面用)・20261023240000(AI 用)のまま。既定予定の書き込み(apply_default_schedules)は、
-- 行を足すだけで消さないので残さない。
CREATE OR REPLACE FUNCTION public.replace_schedules_for_day(
    p_day_key DATE,
    p_day_start_utc TIMESTAMPTZ,
    p_day_end_utc TIMESTAMPTZ,
    p_expected_revision BIGINT,
    p_items JSONB
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_user_id UUID;
    v_current_revision BIGINT;
    v_next_revision BIGINT;
    v_item JSONB;
    v_activity TEXT;
    v_start_at TIMESTAMPTZ;
    v_end_at TIMESTAMPTZ;
    v_old_text TEXT;
    v_new_text TEXT;
    v_content_changed_at TIMESTAMPTZ;
    v_old_saved_at TIMESTAMPTZ;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    IF p_day_key IS NULL OR p_day_start_utc IS NULL OR p_day_end_utc IS NULL THEN
        RAISE EXCEPTION 'Day key and UTC range are required';
    END IF;

    IF p_day_start_utc >= p_day_end_utc THEN
        RAISE EXCEPTION 'Invalid UTC day range';
    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtextextended(v_user_id::TEXT || ':' || p_day_key::TEXT, 0)
    );

    INSERT INTO schedule_day_revisions (user_id, day_key)
    VALUES (v_user_id, p_day_key)
    ON CONFLICT (user_id, day_key) DO NOTHING;

    SELECT revision, content_changed_at
    INTO v_current_revision, v_content_changed_at
    FROM schedule_day_revisions
    WHERE user_id = v_user_id
      AND day_key = p_day_key
    FOR UPDATE;

    -- 競合。例外を投げない（エラーログを書かせない）。書き込みも一切しない。
    -- 戻り値は必ず -1 以下になり、成功時（1 以上）と重ならない。
    IF p_expected_revision IS DISTINCT FROM v_current_revision THEN
        RETURN -1 - v_current_revision;
    END IF;

    v_old_text := coalesce(schedule_day_text(v_user_id, p_day_start_utc, p_day_end_utc), '');

    SELECT coalesce(v_content_changed_at, max(updated_at))
    INTO v_old_saved_at
    FROM schedules
    WHERE user_id = v_user_id
      AND start_at >= p_day_start_utc
      AND start_at < p_day_end_utc;

    DELETE FROM schedules
    WHERE user_id = v_user_id
      AND start_at >= p_day_start_utc
      AND start_at < p_day_end_utc;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
        v_activity := v_item->>'activity';
        IF v_activity IS NULL OR v_activity = '' THEN
            CONTINUE;
        END IF;

        v_start_at := (v_item->>'start_at')::TIMESTAMPTZ;
        IF v_start_at < p_day_start_utc OR v_start_at >= p_day_end_utc THEN
            RAISE EXCEPTION 'Schedule item is outside the requested day';
        END IF;

        IF v_item->>'end_at' IS NOT NULL AND v_item->>'end_at' != '' THEN
            v_end_at := (v_item->>'end_at')::TIMESTAMPTZ;
        ELSE
            v_end_at := NULL;
        END IF;

        INSERT INTO schedules (user_id, activity, start_at, end_at)
        VALUES (v_user_id, v_activity, v_start_at, v_end_at);
    END LOOP;

    v_new_text := coalesce(schedule_day_text(v_user_id, p_day_start_utc, p_day_end_utc), '');
    PERFORM record_content_revision(
        v_user_id, 'schedule:' || to_char(p_day_key, 'YYYY-MM-DD'), v_old_text, v_new_text, v_old_saved_at
    );

    UPDATE schedule_day_revisions
    SET revision = revision + 1,
        updated_at = now(),
        content_changed_at = CASE WHEN v_new_text = v_old_text THEN v_old_saved_at ELSE now() END
    WHERE user_id = v_user_id
      AND day_key = p_day_key
    RETURNING revision INTO v_next_revision;

    RETURN v_next_revision;
END;
$$;

CREATE OR REPLACE FUNCTION public.replace_schedules_for_day_as(
    p_user_id UUID,
    p_day_key DATE,
    p_items JSONB,
    p_expected_revision BIGINT DEFAULT NULL
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_day_start_utc TIMESTAMPTZ;
    v_day_end_utc TIMESTAMPTZ;
    v_current_revision BIGINT;
    v_next_revision BIGINT;
    v_item JSONB;
    v_activity TEXT;
    v_start_at TIMESTAMPTZ;
    v_end_at TIMESTAMPTZ;
    v_old_text TEXT;
    v_new_text TEXT;
    v_content_changed_at TIMESTAMPTZ;
    v_old_saved_at TIMESTAMPTZ;
BEGIN
    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'p_user_id is required';
    END IF;

    IF p_day_key IS NULL THEN
        RAISE EXCEPTION 'Day key is required';
    END IF;

    -- 日本時間の 0:00 から翌日の 0:00 まで(画面の localTimeToUtc と同じ区切り)。
    v_day_start_utc := p_day_key::TIMESTAMP AT TIME ZONE 'Asia/Tokyo';
    v_day_end_utc := (p_day_key + 1)::TIMESTAMP AT TIME ZONE 'Asia/Tokyo';
    -- 日本にも夏時間の時期(1948〜1951)があった。境目の0時が無い(夏時間の始まりで飛ばされる)日や2回ある(終わりで
    -- 繰り返す)日は、解釈が呼び出し側(Python は先の時刻)と Postgres(後の時刻)で食い違い、読んでいない予定を
    -- 消したり、消したつもりの予定を残したりする(sol のレビューの指摘)。日の長さだけでは、繰り返す0時から始まる
    -- 日(24 時間ある)を見落とす。始まりと終わりの0時がそれぞれちょうど1回だけあることを確かめ、そうでない日は
    -- 書かない: UTC から日本時間に戻すと元の0時になる(無い時刻を弾く)、その1時間前が前日の 23:00 になる
    -- (2回ある時刻を弾く。日本の夏時間のずれは1時間)。
    IF (v_day_start_utc AT TIME ZONE 'Asia/Tokyo') <> p_day_key::TIMESTAMP
        OR ((v_day_start_utc - INTERVAL '1 hour') AT TIME ZONE 'Asia/Tokyo') <> p_day_key::TIMESTAMP - INTERVAL '1 hour'
        OR (v_day_end_utc AT TIME ZONE 'Asia/Tokyo') <> (p_day_key + 1)::TIMESTAMP
        OR ((v_day_end_utc - INTERVAL '1 hour') AT TIME ZONE 'Asia/Tokyo') <> (p_day_key + 1)::TIMESTAMP - INTERVAL '1 hour'
    THEN
        RAISE EXCEPTION 'The boundaries of % are ambiguous in Asia/Tokyo (daylight saving time)', p_day_key;
    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtextextended(p_user_id::TEXT || ':' || p_day_key::TEXT, 0)
    );

    INSERT INTO schedule_day_revisions (user_id, day_key)
    VALUES (p_user_id, p_day_key)
    ON CONFLICT (user_id, day_key) DO NOTHING;

    SELECT revision, content_changed_at
    INTO v_current_revision, v_content_changed_at
    FROM schedule_day_revisions
    WHERE user_id = p_user_id
      AND day_key = p_day_key
    FOR UPDATE;

    IF p_expected_revision IS NOT NULL AND p_expected_revision IS DISTINCT FROM v_current_revision THEN
        RETURN -1 - v_current_revision;
    END IF;

    v_old_text := coalesce(schedule_day_text(p_user_id, v_day_start_utc, v_day_end_utc), '');

    SELECT coalesce(v_content_changed_at, max(updated_at))
    INTO v_old_saved_at
    FROM schedules
    WHERE user_id = p_user_id
      AND start_at >= v_day_start_utc
      AND start_at < v_day_end_utc;

    DELETE FROM schedules
    WHERE user_id = p_user_id
      AND start_at >= v_day_start_utc
      AND start_at < v_day_end_utc;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
        v_activity := v_item->>'activity';
        IF v_activity IS NULL OR v_activity = '' THEN
            CONTINUE;
        END IF;

        v_start_at := (v_item->>'start_at')::TIMESTAMPTZ;
        IF v_start_at < v_day_start_utc OR v_start_at >= v_day_end_utc THEN
            RAISE EXCEPTION 'Schedule item is outside the requested day';
        END IF;

        IF v_item->>'end_at' IS NOT NULL AND v_item->>'end_at' != '' THEN
            v_end_at := (v_item->>'end_at')::TIMESTAMPTZ;
        ELSE
            v_end_at := NULL;
        END IF;

        INSERT INTO schedules (user_id, activity, start_at, end_at, updated_by)
        VALUES (p_user_id, v_activity, v_start_at, v_end_at, 'agent');
    END LOOP;

    v_new_text := coalesce(schedule_day_text(p_user_id, v_day_start_utc, v_day_end_utc), '');
    PERFORM record_content_revision(
        p_user_id, 'schedule:' || to_char(p_day_key, 'YYYY-MM-DD'), v_old_text, v_new_text, v_old_saved_at
    );

    UPDATE schedule_day_revisions
    SET revision = revision + 1,
        updated_at = now(),
        content_changed_at = CASE WHEN v_new_text = v_old_text THEN v_old_saved_at ELSE now() END
    WHERE user_id = p_user_id
      AND day_key = p_day_key
    RETURNING revision INTO v_next_revision;

    RETURN v_next_revision;
END;
$$;

-- -------------------------------------------------------
-- 内部の関数は API から呼べないようにする。record_content_revision と schedule_day_text は p_user_id を
-- 引数で受けて認証を確かめないので、公開すると他人の履歴に書けて予定を読めてしまう(docs/database.md §1)。
-- 呼ぶのは上の SECURITY DEFINER の関数だけで、それらは所有者の権限で動く。
-- -------------------------------------------------------
REVOKE ALL ON FUNCTION public.replaced_char_count(TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_content_revision(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_text_revision() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.schedule_day_text(UUID, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;
