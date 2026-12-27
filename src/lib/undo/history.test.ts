import { describe, expect, it } from 'vitest';
import {
    canStepBack,
    PAUSE_MS,
    receiveOlder,
    recordEdit,
    replacedCharCount,
    startHistory,
    stepBack,
    stepForward,
    syncText,
    type UndoHistory,
} from './history';

/** 順に打つ。[本文, 前の編集からの経過 ms]。 */
function type(history: UndoHistory, ...edits: [string, number][]): UndoHistory {
    let now = history.lastEditAt ?? 1_000_000;
    return edits.reduce(
        (h, [text, wait]) => recordEdit(h, { before: h.text, after: text, now: (now += wait), compositionId: null }),
        history,
    );
}

describe('区切り', () => {
    it('ひと続きに打った分は1回で戻り、手を止めたところで区切る', () => {
        const h = type(startHistory('買い物'), ['買い物 牛', 0], ['買い物 牛乳', 500], ['買い物 牛乳 卵', PAUSE_MS]);
        const first = stepBack(h)!;
        expect(first.text).toBe('買い物 牛乳');
        expect(stepBack(first)!.text).toBe('買い物');
    });

    it('打っている途中で全部消しても、消す直前に1回で戻る', () => {
        const h = type(startHistory(''), ['帰省の切符を受け取る', 0], ['', 500]);
        expect(stepBack(h)!.text).toBe('帰省の切符を受け取る');
    });

    it('長い読みを変換しても、変換前の読みでは区切らない', () => {
        const compose = (h: UndoHistory, compositionId: number, after: string, now = 1_000_000) =>
            recordEdit(h, { before: h.text, after, now, compositionId });
        const typed = compose(startHistory(''), 1, '明日');
        const converted = compose(compose(typed, 2, '明日びょういんのよやくをする'), 2, '明日病院の予約をする');
        expect(stepBack(converted)!.text).toBe('');
        // 確定した後の次の変換は、ふつうに区切る(確定では本文が変わらず、変換中の編集が続いて見える)。
        expect(stepBack(compose(converted, 3, '明日病院の予約をするあ', 1_000_000 + PAUSE_MS))!.text).toBe('明日病院の予約をする');
        expect(stepBack(compose(converted, 3, 'あ'))!.text).toBe('明日病院の予約をする');
    });

    it('消えた文字数は、前後の一致を除いて数える', () => {
        expect(replacedCharCount('abcdef', 'abXef')).toBe(2);
        expect(replacedCharCount('aaa', 'aa')).toBe(1);
        expect(replacedCharCount('ab', 'aXb')).toBe(0);
    });
});

describe('戻す・進む', () => {
    it('戻しすぎたら同じ道を進んで帰れ、編集したら進む先は消える', () => {
        const h = type(startHistory('a'), ['b', 0], ['c', PAUSE_MS]);
        const back = stepBack(stepBack(h)!)!;
        expect(back.text).toBe('a');
        const forward = stepForward(stepForward(back)!)!;
        expect(forward.text).toBe('c');
        expect(stepForward(forward)).toBeNull();
        expect(stepForward(type(back, ['x', 0]))).toBeNull();
    });

    it('戻した直後の編集は、間を置かなくても戻した本文に帰れる', () => {
        const back = stepBack(type(startHistory('a'), ['b', 0]))!;
        expect(stepBack(type(back, ['ax', 0]))!.text).toBe('a');
    });

    it('打って自分で消しただけの段は飛ばす', () => {
        const h = type(startHistory('a'), ['b', 0], ['bc', PAUSE_MS], ['b', 100]);
        expect(stepBack(h)!.text).toBe('a');
    });
});

describe('DB の版へ続ける', () => {
    it('手元の分を使い切ったら DB の版へ戻り、次はその版より古いものを読む', () => {
        const h = receiveOlder(type(startHistory('今日'), ['今日も', 0]), { id: 7, content: '昨日' });
        const session = stepBack(h)!;
        expect(session.text).toBe('今日');
        const older = stepBack(session)!;
        expect(older).toMatchObject({ text: '昨日', older: 'unread', olderBefore: 7 });
        expect(stepBack(older)).toBeNull();
        expect(canStepBack(receiveOlder(older, null))).toBe(false);
        expect(stepForward(stepForward(older)!)!.text).toBe('今日も');
    });

    // 開いた後の保存も DB の版になる。飛ばさないと、戻している途中で新しい方へ逆戻りする。
    it('手元で行き来できる本文と同じ版は飛ばして、次を読む', () => {
        const h = stepBack(type(startHistory('a'), ['b', 0], ['c', PAUSE_MS]))!;
        for (const content of ['a', 'b', 'c']) {
            expect(receiveOlder(h, { id: 9, content })).toMatchObject({ older: 'unread', olderBefore: 9 });
        }
        expect(receiveOlder(h, { id: 8, content: 'z' }).older).toEqual({ id: 8, content: 'z' });
    });

    it('編集以外で本文が置き換わったら、手元の分を捨てて DB の最新の版から読む', () => {
        const h = receiveOlder(type(startHistory('a'), ['b', 0]), { id: 7, content: 'z' });
        expect(syncText(h, 'b')).toBe(h);
        expect(syncText(h, '別の端末の内容')).toEqual(startHistory('別の端末の内容'));
    });
});
