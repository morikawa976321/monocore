import { useState } from 'react';
import { Button } from '@/src/components/ui/Button';

type SaveConflictNoticeProps = {
    onOverwrite: () => void;
    /** 読めなかったら false。 */
    onLoadLatest: () => Promise<boolean>;
    className?: string;
};

/** 別の場所で更新されていて保存を止めた欄(src/lib/text-draft.ts の競合)に添え、どちらを残すかを選ばせる。 */
export function SaveConflictNotice({ onOverwrite, onLoadLatest, className }: SaveConflictNoticeProps) {
    const [loadFailed, setLoadFailed] = useState(false);

    const handleLoadLatest = async () => {
        setLoadFailed(false);
        setLoadFailed(!(await onLoadLatest()));
    };

    return (
        <div role="alert" className={['flex flex-wrap items-center gap-2 text-sm', className].filter(Boolean).join(' ')}>
            <p className="text-amber-600 dark:text-amber-400">
                別の場所(別のデバイスや AI)で更新されたため、保存を止めています。
                {loadFailed && '最新の内容を読み込めませんでした。'}
            </p>
            <Button onClick={onOverwrite}>この内容で上書き</Button>
            <Button onClick={() => void handleLoadLatest()}>入力を捨てて最新を読む</Button>
        </div>
    );
}
