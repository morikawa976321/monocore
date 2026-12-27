import React, { useMemo } from 'react';
import { FreeTimeStrip } from '@/src/components/schedules/FreeTimeStrip';
import { AutoHeightTextarea } from '@/src/components/schedules/AutoHeightTextarea';
import { SaveConflictNotice } from '@/src/components/ui/SaveConflictNotice';
import { UndoButtons, type UndoControls } from '@/src/components/undo/UndoButtons';
import type { DayAnalysis } from '@/src/lib/schedules/free-time';
import { findDayContentIssues, type DayContentIssue, type DayEntry } from '@/src/lib/schedules/text-format';
import { isComposingChange } from '@/src/lib/undo/composing';

const ISSUE_TEXT: Record<DayContentIssue['kind'], string> = {
    orphan: '時刻の無い行',
    'missing-end': '終了時刻が無い',
    reversed: '終了が開始より前',
    overlap: '前の予定と時間が重なっている',
};

type DaySectionProps = {
    // 1日分の表示データ（見出し日付 + 本文）。
    entry: DayEntry;
    // 今日かどうかで見た目を変える。
    isToday: boolean;
    // 今日の位置へスクロールするための参照。
    todayRef?: React.Ref<HTMLElement>;
    // テキスト変更時の通知。
    onContentChange: (value: string, isComposing: boolean) => void;
    // 自由記述メモと変更時の通知。
    note: string;
    onNoteChange: (value: string, isComposing: boolean) => void;
    onNoteFocus: () => void;
    // 1つ戻す・進む。このカードの欄を最後に触ったときだけ渡す。label は対象の欄の名前。
    undo?: UndoControls & { label: string };
    // メモが別の場所で更新されていて、保存を止めているか。
    hasNoteConflict: boolean;
    onOverwriteNote: () => void;
    onLoadLatestNote: () => Promise<boolean>;
    // フォーカス開始/終了時の通知（保存制御に使う）。
    onFocus: () => void;
    onBlur: () => void;
    // DB同期中は編集を無効化する。
    isReadOnly?: boolean;
    // 今日だけ渡す。3色の帯に今の時刻の線を引く。
    nowMinutes?: number;
    // 3色の帯の解析。睡眠は日をまたぐので、読み込んだ日をまとめて解析した結果を親から受け取る。
    analysis: DayAnalysis;
};

export function DaySection({
    entry,
    isToday,
    todayRef,
    onContentChange,
    note,
    onNoteChange,
    onNoteFocus,
    undo,
    hasNoteConflict,
    onOverwriteNote,
    onLoadLatestNote,
    onFocus,
    onBlur,
    isReadOnly = false,
    nowMinutes,
    analysis,
}: DaySectionProps) {
    // 不正な行がある日は保存されない(useSchedules.saveDay)。何を直せばよいかはバッジのツールチップに出す。
    const issues = useMemo(() => findDayContentIssues(entry.content), [entry.content]);

    return (
        <section
            // 今日のセクションだけ親から渡されたrefを当て、初期スクロール先に使う。
            ref={isToday ? todayRef : null}
            className={`group rounded bg-neutral-200 dark:bg-neutral-800 overflow-hidden ${isToday
                    ? 'border-2 border-amber-500 dark:border-amber-500'
                    : 'border border-neutral-400 dark:border-neutral-600'
                }`}
        >
            {/* 日付行。本文の解析結果に応じて警告ラベルも表示する。 */}
            {/* スマホは帯が2段目に回り見出し行の下端を兼ねるので、下線は PC だけに引く。 */}
            <header className="px-2 sm:px-4 py-2 sm:border-b border-neutral-300 dark:border-neutral-700 bg-neutral-200 dark:bg-neutral-700/30 text-sm leading-6 flex flex-wrap sm:flex-nowrap items-center justify-between">
                <div className="flex items-center text-neutral-700 dark:text-neutral-300">
                    <span>{entry.dateLabel}</span>
                    {/* 不正な行がある日だけ警告表示する。その日は保存されない。PC では帯の左端が日ごとに
                        ずれないよう、バッジの無い日も同じ幅を見えない形で空けておく(スマホは帯が別の段なので空けない)。 */}
                    <span
                        title={
                            issues.length > 0
                                ? issues.map((issue) => `${issue.line.trim()}（${ISSUE_TEXT[issue.kind]}）`).join(' / ')
                                : undefined
                        }
                        aria-hidden={issues.length > 0 ? undefined : true}
                        className={`ml-2 px-1 py-0.5 rounded-sm border border-amber-500 dark:border-amber-400 text-amber-600 dark:text-amber-400 text-sm font-medium leading-none ${issues.length > 0 ? '' : 'hidden sm:inline sm:invisible'}`}
                    >
                        Invalid format
                    </span>
                </div>
                {/* 3色の帯。PC は見出し行の中に置き、カードの高さを増やさない(下の最低高のコメントと同じ理由で、
                    60日分のスクロール長が伸びるのを避ける)。スマホは日付の横だと短すぎるので、見出し行の下端に
                    全幅の細い帯で出す(1日あたり +5px。本人選択 2026-12-13)。order-last と basis-full で2段目に
                    回し、負の余白で見出し行の左右と下の端まで伸ばす。
                    空き時間の数値は出さない(本人指定 2026-10-13。計画の機能はこの帯だけ)。 */}
                <div className="order-last basis-full grow min-w-0 -mx-2 mt-2 -mb-2 sm:order-none sm:basis-0 sm:m-0 sm:px-4">
                    <FreeTimeStrip analysis={analysis} nowMinutes={isToday ? nowMinutes : undefined} />
                </div>
                {/* 1つ戻す・進む。最後に触った欄のカードにだけ出す(60日分のカードに並べると目障りなため)。
                    PC はボタンの分の幅をどの日も空けておき、帯の右端をずらさない。スマホは上下を負の余白で
                    詰め、出ても見出し行の高さを変えない。 */}
                <div className="flex h-8 shrink-0 items-center justify-end -my-1 -mr-2 sm:my-0 sm:w-24">
                    {undo && (
                        <UndoButtons {...undo} undoTitle={`${undo.label}を1つ戻す`} disabled={isReadOnly} />
                    )}
                </div>
            </header>
            {/* 予定と自由記述メモ。高さはそれぞれ入力量に合わせて自動調整。
                PC は横並びで予定:メモ = 3:2(2026-08-05 本人指定)、スマホは縦積み(375px で横2分割は両方使えない)。 */}
            {/* 仕切り線はセクションの外枠より一段濃くする。プレースホルダを置かないぶん、
                予定欄とメモ欄の境目はこの線だけが示すため。 */}
            {/* 最低高 min-h-6 + py-2 = 40px(1行 + 余白)。旧 64px(3行相当)のままメモ欄を縦に足すと、
                ほぼ空の未来2か月(約60日。今は初回が14日で、端まで進むと広がる)で約3,900px 余計にスクロールする。24px(余白なし)だと
                スマホで予定欄とメモ欄が隣接してタップし分けられず(推奨 44px 前後)、記法警告も出ない
                メモ欄へ予定を書く無言の失敗になる。40px はその妥協。 */}
            <div className="flex flex-col sm:flex-row divide-y sm:divide-y-0 sm:divide-x divide-neutral-300 dark:divide-neutral-700 px-1 sm:px-4 py-0 sm:py-2">
                {/* 列を flex-col にして欄を grow させる。行数の違う隣の欄に高さを合わせて列が伸びたとき、
                    最後の行より下の余白も欄の中になり、クリックでキャレットが置ける
                    (grow が無いと余白は欄の外で、クリックしてもどこにもフォーカスが入らなかった)。 */}
                <div className="flex flex-col sm:basis-3/5 sm:min-w-0 sm:pr-4">
                    <AutoHeightTextarea
                        value={entry.content}
                        onChange={(e) => onContentChange(e.target.value, isComposingChange(e))}
                        onFocus={onFocus}
                        onBlur={onBlur}
                        readOnly={isReadOnly}
                        className={[
                            'grow min-h-6 py-2 resize-none',
                            'leading-6 sm:text-base sm:leading-7',
                            isReadOnly ? 'cursor-not-allowed' : '',
                        ].join(' ')}
                        spellCheck={false}
                        autoComplete="off"
                        autoCorrect="off"
                        rows={1}
                    />
                </div>
                <div className="flex flex-col sm:basis-2/5 sm:min-w-0 sm:pl-4">
                    <AutoHeightTextarea
                        value={note}
                        onChange={(e) => onNoteChange(e.target.value, isComposingChange(e))}
                        onFocus={onNoteFocus}
                        readOnly={isReadOnly}
                        className={[
                            'grow min-h-6 py-2 resize-none',
                            'leading-6 sm:text-base sm:leading-7',
                            isReadOnly ? 'cursor-not-allowed' : '',
                        ].join(' ')}
                        spellCheck={false}
                        autoComplete="off"
                        autoCorrect="off"
                        rows={1}
                    />
                    {hasNoteConflict && (
                        <SaveConflictNotice
                            onOverwrite={onOverwriteNote}
                            onLoadLatest={onLoadLatestNote}
                            className="px-2 pb-2"
                        />
                    )}
                </div>
            </div>
        </section>
    );
}
