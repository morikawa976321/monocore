/**
 * 「欄はフォーカスされキーボードも出るのに、カーソルが出ず、打った文字が消え、改行だけ入る」状態の判定。
 *
 * ブラウザがページにフォーカスが無い扱いのまま残ると(Android の Chromium。きっかけは特定できていない)、
 * キー入力は届くが、変換文字の入力はページに届く前に捨てられる。ページの側からフォーカスを取り戻す手段は無く、
 * 再読み込みすると直る。調べた経緯は docs/STATUS.md。
 */

/** 自動の再読み込みの間隔の下限。再読み込みで直らなかったときに、タップや入力のたびに読み直し続けないため。 */
export const AUTO_RELOAD_INTERVAL_MS = 60_000;

/** フォーカスの無いページに、欄へのキー入力が届いたか。正常なら、フォーカスの無いページにキー入力は届かない。 */
export function isTypingWithoutPageFocus(input: {
    isTrusted: boolean;
    isTextField: boolean;
    pageHasFocus: boolean;
}): boolean {
    return input.isTrusted && input.isTextField && !input.pageHasFocus;
}

/** 前回の自動の再読み込み(記録が無い・壊れているなら無いものとして扱う)から、間隔が空いているか。 */
export function canAutoReload(lastReloadAt: string | null, now: number): boolean {
    const last = Number(lastReloadAt ?? NaN);
    return !Number.isFinite(last) || last > now || now - last >= AUTO_RELOAD_INTERVAL_MS;
}
