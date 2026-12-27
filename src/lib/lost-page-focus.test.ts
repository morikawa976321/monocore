import { describe, expect, it } from 'vitest';
import { AUTO_RELOAD_INTERVAL_MS, canAutoReload, isTypingWithoutPageFocus } from './lost-page-focus';

describe('isTypingWithoutPageFocus', () => {
    const lost = { isTrusted: true, isTextField: true, pageHasFocus: false };

    it('フォーカスの無いページの欄に、本物のキー入力が届いたときだけ真', () => {
        expect(isTypingWithoutPageFocus(lost)).toBe(true);
        expect(isTypingWithoutPageFocus({ ...lost, pageHasFocus: true })).toBe(false);
        expect(isTypingWithoutPageFocus({ ...lost, isTextField: false })).toBe(false);
        expect(isTypingWithoutPageFocus({ ...lost, isTrusted: false })).toBe(false);
    });
});

// 再読み込みで直らないとき、打つたびに読み直し続けると画面が使えなくなる。
describe('canAutoReload', () => {
    const now = 1_800_000_000_000;

    it('前回から間隔が空くまでは再読み込みしない', () => {
        expect(canAutoReload(String(now - 1), now)).toBe(false);
        expect(canAutoReload(String(now - AUTO_RELOAD_INTERVAL_MS + 1), now)).toBe(false);
        expect(canAutoReload(String(now - AUTO_RELOAD_INTERVAL_MS), now)).toBe(true);
    });

    it('記録が無い・壊れている・未来の時刻なら再読み込みしてよい', () => {
        expect(canAutoReload(null, now)).toBe(true);
        expect(canAutoReload('x', now)).toBe(true);
        expect(canAutoReload(String(now + 1), now)).toBe(true);
    });
});
