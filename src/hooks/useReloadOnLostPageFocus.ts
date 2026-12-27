import { useEffect } from 'react';
import { canAutoReload, isTypingWithoutPageFocus } from '@/src/lib/lost-page-focus';

const LAST_RELOAD_KEY = 'monocore:lost-page-focus-reload-at';

/**
 * 打った文字が捨てられる状態(src/lib/lost-page-focus.ts)でキーを打ったら、ページを再読み込みして直す。
 * 未保存の編集があるときは、各画面の beforeunload が保存し、ブラウザが離れてよいか尋ねる。書きかけを
 * 保存しない画面(/chat)では使わない。
 */
export function useReloadOnLostPageFocus(): void {
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            const isTextField = e.target instanceof HTMLTextAreaElement && !e.target.readOnly;
            if (!isTypingWithoutPageFocus({ isTrusted: e.isTrusted, isTextField, pageHasFocus: document.hasFocus() })) return;
            const now = Date.now();
            if (!canAutoReload(sessionStorage.getItem(LAST_RELOAD_KEY), now)) return;
            sessionStorage.setItem(LAST_RELOAD_KEY, String(now));
            // 改行だけは入ってしまうので止める(未保存の変更になり、再読み込みの前に確認が出る)。
            e.preventDefault();
            window.location.reload();
        };
        document.addEventListener('keydown', handleKeyDown, true);
        return () => document.removeEventListener('keydown', handleKeyDown, true);
    }, []);
}
