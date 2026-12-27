import { useEffect } from 'react';
import { canAutoReload, isTypingWithoutPageFocus } from '@/src/lib/lost-page-focus';

const LAST_RELOAD_KEY = 'monocore:lost-page-focus-reload-at';
const TRACE_KEY = 'monocore:lost-page-focus-trace';
const TRACE_LIMIT = 30;

/**
 * 打った文字が捨てられる状態(src/lib/lost-page-focus.ts)でキーを打ったら、ページを再読み込みして直す。
 * 未保存の編集があるときは、各画面の beforeunload が保存し、ブラウザが離れてよいか尋ねる。書きかけを
 * 保存しない画面(/chat)では使わない。
 *
 * きっかけがまだ分かっていないので、そこに至るまでのフォーカスと表示の切り替わりを localStorage(TRACE_KEY)に
 * 残す。読み方は docs/STATUS.md。きっかけが分かったら、記録は消す。
 */
export function useReloadOnLostPageFocus(): void {
    useEffect(() => {
        const trace: string[] = [];
        const record = (name: string) => {
            trace.push(`${new Date().toISOString()} ${name} ${document.visibilityState} focus=${document.hasFocus()}`);
            // 先頭(画面を開いたときの状態)は残し、古いものから捨てる。
            if (trace.length > TRACE_LIMIT) trace.splice(1, 1);
        };
        record('start');

        let reloadRequestedAt: number | null = null;
        const handleKeyDown = (e: KeyboardEvent) => {
            const isTextField = e.target instanceof HTMLTextAreaElement && !e.target.readOnly;
            if (!isTypingWithoutPageFocus({ isTrusted: e.isTrusted, isTextField, pageHasFocus: document.hasFocus() })) return;
            // 文字は捨てられ、改行だけが入って保存される。再読み込みしないときも止める。
            e.preventDefault();
            if (!canAutoReload(sessionStorage.getItem(LAST_RELOAD_KEY), Date.now())) return;
            record('keydown');
            localStorage.setItem(TRACE_KEY, JSON.stringify(trace));
            reloadRequestedAt = Date.now();
            window.location.reload();
        };
        // 時刻は、実際にページを離れるときに残す。確認で「このページに留まる」を選んだら再読み込みは起きないので、
        // 先に残すと、直っていないのに次の再読み込みまで待たされる。残すのは離れた時刻ではなく求めた時刻。
        // 留まったあと、だいぶ経ってから普通に離れたときに、いま自動で再読み込みしたことにしないため。
        const handlePageHide = () => {
            if (reloadRequestedAt !== null) sessionStorage.setItem(LAST_RELOAD_KEY, String(reloadRequestedAt));
        };
        const handleTraced = (e: Event) => {
            if (e.target === window || e.target === document) record(e.type);
        };

        document.addEventListener('keydown', handleKeyDown, true);
        window.addEventListener('pagehide', handlePageHide);
        window.addEventListener('focus', handleTraced);
        window.addEventListener('blur', handleTraced);
        document.addEventListener('visibilitychange', handleTraced);
        return () => {
            document.removeEventListener('keydown', handleKeyDown, true);
            window.removeEventListener('pagehide', handlePageHide);
            window.removeEventListener('focus', handleTraced);
            window.removeEventListener('blur', handleTraced);
            document.removeEventListener('visibilitychange', handleTraced);
        };
    }, []);
}
