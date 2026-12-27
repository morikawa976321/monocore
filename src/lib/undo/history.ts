/**
 * 予定・日次メモ・inbox の「1つ戻す・進む」の履歴(docs/decisions.md「1つ戻す・進む」)。
 *
 * 画面を開いてからの変更は past / future に持ち、それより前は DB(content_revisions)の版を1つずつ older に読む。
 * 1回で戻る量は「ひと続きに打った分」。区切りの規則は DB 側の record_content_revision
 * (supabase/migrations/20261228020000_add_content_revisions.sql)と同じにしてあり、変えるときは両方を変える。
 */

/** これ以上手を止めたら、次の編集は別の一段にする。 */
export const PAUSE_MS = 10_000;
/** 一度にこれ以上の文字が消える・置き換わる編集は、打っている途中でも直前で区切る。 */
export const REPLACED_CHARS = 10;

export type OlderRevision = { id: number; content: string };

export type UndoHistory = {
    /** 最後に見た本文。画面の本文と違えば、読み直しなど編集以外で置き換わったということ。 */
    text: string;
    /** 戻り先。古い順。 */
    past: readonly string[];
    /** 戻したことで通り過ぎた本文。末尾が次に進む先。 */
    future: readonly string[];
    /** 最後に編集した時刻(ms)。戻す・進むの直後と、まだ編集していない間は null(次の編集で必ず区切る)。 */
    lastEditAt: number | null;
    /** 最後の編集をした日本語入力の変換の番号。変換中でなければ null。 */
    compositionId: number | null;
    /** past を使い切った後の戻り先。DB から1つ先に読んでおく。none はもう無い。 */
    older: OlderRevision | 'unread' | 'loading' | 'none';
    /** この id より古い版を次に読む。null なら最新から。 */
    olderBefore: number | null;
};

export function startHistory(text: string): UndoHistory {
    return { text, past: [], future: [], lastEditAt: null, compositionId: null, older: 'unread', olderBefore: null };
}

/**
 * 画面の本文が、編集以外(ほかの端末や AI の変更の読み直し)で置き換わっていたら、履歴を最初からにする。
 * 置き換わる前の本文は DB の版にあるので、そちらから戻れる。
 */
export function syncText(history: UndoHistory, text: string): UndoHistory {
    return history.text === text ? history : startHistory(text);
}

/** 前の本文のうち、消えた・置き換わった部分の文字数(先頭と末尾の一致を除いた残り)。 */
export function replacedCharCount(before: string, after: string): number {
    const limit = Math.min(before.length, after.length);
    let prefix = 0;
    while (prefix < limit && before[prefix] === after[prefix]) prefix += 1;
    let suffix = 0;
    while (suffix < limit - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
    return before.length - prefix - suffix;
}

/** compositionId は変換1つごとに違う番号。確定した後の次の変換は別の番号になり、ふつうに区切られる。 */
type Edit = { before: string; after: string; now: number; compositionId: number | null };

export function recordEdit(history: UndoHistory, { before, after, now, compositionId }: Edit): UndoHistory {
    const base = syncText(history, before);
    if (before === after) return base;
    // 1つの変換の途中では区切らない。長い読みを漢字にすると読みが丸ごと置き換わるので、区切ると変換前の読みに戻ってしまう。
    const isSameComposition = compositionId !== null && base.compositionId === compositionId;
    const isNewStep =
        base.lastEditAt === null
        || (!isSameComposition
            && (now - base.lastEditAt >= PAUSE_MS || replacedCharCount(before, after) >= REPLACED_CHARS));
    return {
        ...base,
        text: after,
        past: isNewStep ? [...base.past, before] : base.past,
        future: [],
        lastEditAt: now,
        compositionId,
    };
}

/** 今と同じ本文の段(打って自分で消した跡)は、押しても何も変わらないので飛ばす。 */
function usablePast(history: UndoHistory): readonly string[] {
    let end = history.past.length;
    while (end > 0 && history.past[end - 1] === history.text) end -= 1;
    return history.past.slice(0, end);
}

export function canStepBack(history: UndoHistory): boolean {
    if (usablePast(history).length > 0) return true;
    // 読んでいる間は、続けて戻している途中なら押せるままにする(押すたびに一瞬消えないように)。
    if (history.older === 'loading') return history.future.length > 0;
    // unread は「あるかどうかまだ分からない」。押せるようにしておき、押されたら読みに行く。
    return history.older !== 'none';
}

/** 1つ戻す。手元に戻り先が無ければ null(older を読み終えてからもう一度呼ぶ)。 */
export function stepBack(history: UndoHistory): UndoHistory | null {
    const past = usablePast(history);
    const future = [...history.future, history.text];
    if (past.length > 0) {
        return { ...history, text: past[past.length - 1], past: past.slice(0, -1), future, lastEditAt: null };
    }
    if (typeof history.older === 'string') return null;
    return {
        text: history.older.content,
        past: [],
        future,
        lastEditAt: null,
        compositionId: null,
        older: 'unread',
        olderBefore: history.older.id,
    };
}

/** 1つ進む(戻しすぎたとき用)。戻していなければ null。 */
export function stepForward(history: UndoHistory): UndoHistory | null {
    if (history.future.length === 0) return null;
    return {
        ...history,
        text: history.future[history.future.length - 1],
        past: [...history.past, history.text],
        future: history.future.slice(0, -1),
        lastEditAt: null,
    };
}

/**
 * DB から読んだ1つ前の版を受け取る。手元で行き来できる本文と同じ版は飛ばす(unread に戻るので、続けて次を読む)。
 * 画面を開いてからの保存や、戻したことの保存も版になるので、飛ばさないと戻している途中で新しい方へ逆戻りする。
 */
export function receiveOlder(history: UndoHistory, revision: OlderRevision | null): UndoHistory {
    if (!revision) return { ...history, older: 'none' };
    const isReachable = [history.text, ...history.past, ...history.future].includes(revision.content);
    if (isReachable) return { ...history, older: 'unread', olderBefore: revision.id };
    return { ...history, older: revision };
}
