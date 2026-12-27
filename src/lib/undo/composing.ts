import type { ChangeEvent } from 'react';

/** 日本語入力の変換中の変更か。「1つ戻す」の区切り(recordEdit)に使う。 */
export function isComposingChange(event: ChangeEvent<HTMLTextAreaElement>): boolean {
    return event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing;
}
