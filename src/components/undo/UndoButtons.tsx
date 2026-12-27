import { Redo2, Undo2 } from 'lucide-react';
import { Button } from '@/src/components/ui/Button';

export type UndoControls = {
    canUndo: boolean;
    canRedo: boolean;
    onUndo: () => void;
    onRedo: () => void;
};

type UndoButtonsProps = UndoControls & {
    label: string;
    undoTitle: string;
    /** 編集できない間（読み直し中など）は両方とも押せなくする。 */
    disabled?: boolean;
};

/**
 * 「1つ戻す」と「1つ進む」。進むは戻した後だけ見せるが、場所は最初から空けておく。戻すを続けて押している
 * 間に位置がずれないようにするため（本人指定 2026-12-28）。
 */
export function UndoButtons({ label, undoTitle, canUndo, canRedo, onUndo, onRedo, disabled = false }: UndoButtonsProps) {
    return (
        <div className="flex shrink-0 items-center">
            <Button color="ghost" size="compact" title={undoTitle} aria-label={undoTitle} onClick={onUndo} disabled={disabled || !canUndo}>
                <Undo2 className="w-4 h-4" />
                {label}
            </Button>
            <Button
                color="ghost"
                size="icon"
                title="1つ進む"
                aria-label="1つ進む"
                onClick={onRedo}
                disabled={disabled}
                className={canRedo ? undefined : 'invisible'}
            >
                <Redo2 className="w-4 h-4" />
            </Button>
        </div>
    );
}
