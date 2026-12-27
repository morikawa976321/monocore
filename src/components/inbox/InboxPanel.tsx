'use client';

import { OverlayPanel } from '@/src/components/layout/OverlayPanel';
import { SaveConflictNotice } from '@/src/components/ui/SaveConflictNotice';
import { Textarea } from '@/src/components/ui/Textarea';
import { UndoButtons, type UndoControls } from '@/src/components/undo/UndoButtons';
import { isComposingChange } from '@/src/lib/undo/composing';

type InboxPanelProps = {
    content: string;
    onContentChange: (value: string, isComposing: boolean) => void;
    onClose: () => void;
    undo: UndoControls;
    isReadOnly?: boolean;
    /** 別の場所で更新されていて保存を止めているか。 */
    hasConflict: boolean;
    onOverwrite: () => void;
    onLoadLatest: () => Promise<boolean>;
};

export function InboxPanel({
    content,
    onContentChange,
    onClose,
    undo,
    isReadOnly = false,
    hasConflict,
    onOverwrite,
    onLoadLatest,
}: InboxPanelProps) {
    return (
        <OverlayPanel
            label="Inbox"
            onClose={onClose}
            footerStart={<UndoButtons label="戻す" undoTitle="1つ戻す" {...undo} disabled={isReadOnly} />}
        >
            <div className="flex min-h-0 flex-1 flex-col p-4">
                {hasConflict && (
                    <SaveConflictNotice onOverwrite={onOverwrite} onLoadLatest={onLoadLatest} className="shrink-0 pb-4" />
                )}
                <Textarea
                    variant="plain"
                    value={content}
                    onChange={(e) => onContentChange(e.target.value, isComposingChange(e))}
                    readOnly={isReadOnly}
                    className="min-h-0 flex-1 resize-none overflow-y-auto leading-6 sm:text-base sm:leading-7"
                    spellCheck={false}
                    autoComplete="off"
                    autoCorrect="off"
                />
            </div>
        </OverlayPanel>
    );
}
