-- =======================================================
-- chat_messages: 発言への返事ではない、PC の側から始める1通を許す(2026-12-28)
-- =======================================================
-- 本人(2026-12-28)が「毎晩21:00に1通」の案に「作り始めて」と答えた。家の PC の Claude が、聞かれなくても
-- チャット欄へ1通書く。それまでの制約は「返事の行は必ず相手の発言を指す」で、この1通を入れられなかった。
--
-- 変えるのは、reply_to の無い assistant の行を通すことだけ。本人の発言に reply_to が無いことはそのまま守る。
-- assistant の行を作れるのは service_role だけ(画面の GRANT は INSERT (body) のまま)なので、
-- 「PC の側が書いた」という前提は変わらない。
-- =======================================================

ALTER TABLE public.chat_messages DROP CONSTRAINT chat_messages_reply_shape;

ALTER TABLE public.chat_messages ADD CONSTRAINT chat_messages_reply_shape CHECK (role = 'assistant' OR reply_to IS NULL);
