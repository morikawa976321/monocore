-- =======================================================
-- チャット欄のメッセージ（chat_messages）（2026-12-24・試作）
-- =======================================================
-- 本人の発言（2026-12-24）: 「最初からmonocoreにチャット欄を置きたい」。秘書役の AI は自宅の PC で動き、
-- 会話はスマホや別の PC からできる形にする（構成と理由は docs/chat.md）。
--
-- この表は、画面とブリッジ（PC で動く bridge/chat_bridge.py）の間の受け渡し場所。1行が1通。
--   画面（ログインした本人）: 自分の行を読む。本文だけを指定して1行足す（= 本人の発言）。
--   ブリッジ（service_role）: 待ちの行を取り、この PC の Claude Code に渡し、返事の行を足して書き進める。
-- 結線はポーリング（docs/design.md §1-6）。PC が寝ている間も画面からの INSERT は成立し、起きたときに
-- 古い順に答える（同 §1-7）。
--
-- status の意味:
--   本人の行（role='user'）:      queued（PC がまだ取っていない）→ done（PC が取った）
--   返事の行（role='assistant'）: working（書いている途中。body は途中まで）→ done / error
--
-- 画面に許すのは SELECT と「body だけの INSERT」。role・status・reply_to・user_id・時刻は既定値で決まり、
-- 画面からは指定できない（列ごとの GRANT）。画面が返事の行を作ったり、取り済みの印を付けたりできると、
-- 「返事はこの PC の Claude が書いた」という前提が崩れる。UPDATE / DELETE は service_role だけ
-- （RLS だけに頼ると、権限エラーではなく黙って 0 行になる。docs/database.md §2）。
-- =======================================================

CREATE TABLE public.chat_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'user',
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'queued',
    -- 返事の行が、どの発言への返事か。続けて送った発言はまとめて1つの返事になるので、最後の発言を指す。
    reply_to UUID REFERENCES public.chat_messages(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chat_messages_role CHECK (role IN ('user', 'assistant')),
    CONSTRAINT chat_messages_status CHECK (
        (role = 'user' AND status IN ('queued', 'done'))
        OR (role = 'assistant' AND status IN ('working', 'done', 'error'))
    ),
    CONSTRAINT chat_messages_reply_shape CHECK (
        (role = 'user' AND reply_to IS NULL) OR (role = 'assistant' AND reply_to IS NOT NULL)
    ),
    -- 本人の発言は空にできない。長さの上限は、1通がそのまま Claude への入力になるため。
    CONSTRAINT chat_messages_user_body_not_blank CHECK (role <> 'user' OR btrim(body) <> ''),
    CONSTRAINT chat_messages_body_length CHECK (char_length(body) <= 20000)
);

ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can select their own chat messages" ON public.chat_messages FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert their own chat messages" ON public.chat_messages FOR INSERT WITH CHECK (auth.uid() = user_id);

-- 画面: 開いたときの直近の一覧（created_at の新しい順）と、変わった行だけの問い合わせ（updated_at）。
CREATE INDEX idx_chat_messages_user_id_created_at ON public.chat_messages (user_id, created_at);
CREATE INDEX idx_chat_messages_user_id_updated_at ON public.chat_messages (user_id, updated_at);
-- ブリッジ: 数秒おきに待ちの行を問い合わせる。待ちはほぼ常に0行なので、部分索引で読む量を一定に保つ。
CREATE INDEX idx_chat_messages_queued ON public.chat_messages (user_id, created_at) WHERE role = 'user' AND status = 'queued';

CREATE TRIGGER update_chat_messages_updated_at
    BEFORE UPDATE ON public.chat_messages
    FOR EACH ROW
    EXECUTE FUNCTION public.update_updated_at_column();

REVOKE ALL ON public.chat_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.chat_messages TO authenticated;
GRANT INSERT (body) ON public.chat_messages TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.chat_messages TO service_role;
