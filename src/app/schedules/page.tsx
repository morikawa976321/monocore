'use client';

import { useMemo, useState } from 'react';
import { createClient } from '@/src/lib/supabase/client';
import { InboxPanel } from '@/src/components/inbox/InboxPanel';
import { UsagePanel } from '@/src/components/usage/UsagePanel';
import { DaySection } from '@/src/components/schedules/DaySection';
import { Button } from '@/src/components/ui/Button';
import { useInbox } from '@/src/hooks/useInbox';
import { useDayNotes } from '@/src/hooks/useDayNotes';
import { useNow } from '@/src/hooks/useNow';
import { useReloadOnLostPageFocus } from '@/src/hooks/useReloadOnLostPageFocus';
import { useSchedules } from '@/src/hooks/useSchedules';
import { useUndoHistory } from '@/src/hooks/useUndoHistory';
import { analyzeDays } from '@/src/lib/schedules/free-time';
import { dateLabelToDateStr } from '@/src/lib/schedules/text-format';
import type { RevisionTarget } from '@/src/lib/supabase/queries/content-revisions';
import { Gauge, Inbox } from 'lucide-react';
import { LoadingIndicator } from '@/src/components/ui/LoadingIndicator';
import { PageHeader } from '@/src/components/layout/PageHeader';

/** スケジュール一覧・編集ページ。双方向無限スクロール対応。 */
export default function SchedulesPage() {
    const supabase = useMemo(() => createClient(), []);
    useReloadOnLostPageFocus();
    const {
        inboxOpen,
        setInboxOpen,
        inboxContent,
        updateInboxContent,
        saveInboxNow,
        hasPendingChanges,
        hasInboxConflict,
        overwriteInbox,
        loadLatestInbox,
    } = useInbox(supabase);
    const {
        notes,
        loadNotes,
        updateNote,
        flushPendingNoteSaves,
        hasPendingNoteChanges,
        noteError,
        noteConflictDays,
        overwriteNote,
        loadLatestNote,
    } = useDayNotes(supabase);
    const {
        todayStr,
        entries,
        loadingTop,
        loadingBottom,
        isInitialSyncing,
        isResumeSyncing,
        isEditLocked,
        syncError,
        unappliedDays,
        appliedDaysError,
        scrollContainerRef,
        topSentinelRef,
        bottomSentinelRef,
        todaySectionRef,
        reloadSchedules,
        updateDayContent,
        focusDay,
        blurDay,
    } = useSchedules(supabase, {
        loadNotes,
        flushPendingNoteSaves,
        hasPendingNoteChanges,
        hasPendingInboxChanges: hasPendingChanges,
        saveInboxNow,
    });

    const undoHistory = useUndoHistory(supabase, (target) => {
        // 編集できない条件は、下の InboxPanel と DaySection の isReadOnly と同じにする。閉じた inbox は、見えないまま
        // 書き換えないように戻さない。
        if (target === 'inbox') return inboxOpen && !isInitialSyncing ? inboxContent : null;
        if (isEditLocked) return null;
        const day = target.slice(target.indexOf(':') + 1);
        if (target.startsWith('note:')) return notes.get(day) ?? '';
        return entries.find((entry) => dateLabelToDateStr(entry.dateLabel) === day)?.content ?? null;
    });
    // 最後に触った日カードの欄。「1つ戻す」はこの欄に効き、このカードにだけ出す。
    const [touchedTarget, setTouchedTarget] = useState<RevisionTarget | null>(null);
    const touchField = (target: RevisionTarget, text: string) => {
        setTouchedTarget(target);
        undoHistory.touch(target, text);
    };
    /** 1つ戻す・進むボタン1組。apply は本文の書き換えと保存(打ったときと同じ経路)。 */
    const undoControls = (target: RevisionTarget, text: string, apply: (value: string) => void) => ({
        ...undoHistory.available(target, text),
        onUndo: () => {
            void undoHistory.undo(target, text).then((value) => {
                if (value !== null) apply(value);
            });
        },
        onRedo: () => {
            const value = undoHistory.redo(target, text);
            if (value !== null) apply(value);
        },
    });

    const now = useNow();
    // 3色の帯。睡眠は日をまたぐので、読み込んだ日をまとめて解析する（打つたびに再計算する）。画面に出す日は
    // 既定予定を書き込んでから読んでいるので、起床・消灯の行が無ければ本人が消したものとして補わない。ただし
    // 既定予定を書き込んだ記録の無い日（既定予定の effective_from より前の過去の日など）は、
    // 未読込として既定の起床・消灯で補う（本人選択 2026-10-18、docs/free-time-model.md カード4）。
    const analyses = useMemo(
        () =>
            analyzeDays(
                entries.map((e) => {
                    const date = dateLabelToDateStr(e.dateLabel);
                    return { date, content: e.content, loaded: !unappliedDays.has(date) };
                }),
            ),
        [entries, unappliedDays],
    );

    // 利用枠(claude・agy・cursor の使用率)のモーダル。Inbox と同時には開かない(背面の暗転が二重になるため)。
    const [usageOpen, setUsageOpen] = useState(false);

    const handleInboxToggle = () => {
        if (inboxOpen) saveInboxNow();
        else undoHistory.touch('inbox', inboxContent);
        setUsageOpen(false);
        setInboxOpen((prev) => !prev);
    };

    const handleUsageToggle = () => {
        if (inboxOpen) {
            saveInboxNow();
            setInboxOpen(false);
        }
        setUsageOpen((prev) => !prev);
    };

    return (
        <div className="flex flex-col h-screen bg-neutral-250 dark:bg-neutral-900">
            <PageHeader
                title="Schedules"
                onRefresh={() => void reloadSchedules()}
                isRefreshing={isResumeSyncing}
            >
                {isInitialSyncing && (
                    <div className="inline-flex items-center gap-2">
                        <LoadingIndicator />
                        <span className="text-sm text-neutral-700 dark:text-neutral-300">同期中…</span>
                    </div>
                )}
                {syncError && (
                    <span className="text-sm text-amber-600 dark:text-amber-400">{syncError}</span>
                )}
                {appliedDaysError && (
                    <span className="text-sm text-amber-600 dark:text-amber-400">{appliedDaysError}</span>
                )}
                {noteError && (
                    <span className="text-sm text-amber-600 dark:text-amber-400">{noteError}</span>
                )}
                {/* 閉じたときの保存で競合が分かることがあるので、パネルの外にも出す。 */}
                {hasInboxConflict && !inboxOpen && (
                    <span className="text-sm text-amber-600 dark:text-amber-400">
                        Inbox の保存を止めています(別の場所で更新)
                    </span>
                )}
                {undoHistory.undoError && (
                    <span className="text-sm text-amber-600 dark:text-amber-400">{undoHistory.undoError}</span>
                )}
                <div className="hidden sm:inline-flex">
                    <Button
                        onClick={handleUsageToggle}
                        color="secondary"
                        size="md"
                        aria-label={usageOpen ? '利用枠を閉じる' : '利用枠を開く'}
                        className="h-9 w-28"
                    >
                        <Gauge className="w-4 h-4" />
                        利用枠
                    </Button>
                </div>
                <div className="hidden sm:inline-flex">
                    <Button
                        onClick={handleInboxToggle}
                        color="secondary"
                        size="md"
                        disabled={isEditLocked}
                        aria-label={inboxOpen ? 'Inboxを閉じる' : 'Inboxを開く'}
                        className="h-9 w-24"
                    >
                        <Inbox className="w-4 h-4" />
                        Inbox
                    </Button>
                </div>
            </PageHeader>

            {/* 一覧の上の余白はスクロールの外に置く。中に置くとスクロールで消え、日カードが上のヘッダーに直接接して
                境目が分からなくなる(2026-10-07 本人指摘)。 */}
            <div className="h-1 sm:h-4 shrink-0" aria-hidden="true" />

            <div className="flex-1 overflow-hidden relative">
                <div className="sm:hidden fixed right-4 bottom-4 z-10 flex gap-2">
                    <Button
                        onClick={handleUsageToggle}
                        color="secondary"
                        size="md"
                        className="p-0 rounded h-12 w-24"
                        aria-label={usageOpen ? '利用枠を閉じる' : '利用枠を開く'}
                    >
                        <Gauge className="w-4 h-4" />
                        <span>利用枠</span>
                    </Button>
                    <Button
                        onClick={handleInboxToggle}
                        color="secondary"
                        size="md"
                        disabled={isEditLocked}
                        className="p-0 rounded h-12 w-24"
                        aria-label={inboxOpen ? 'Inboxを閉じる' : 'Inboxを開く'}
                    >
                        <Inbox className="w-4 h-4" />
                        <span>Inbox</span>
                    </Button>
                </div>
                <div
                    ref={scrollContainerRef}
                    className="h-full overflow-y-auto px-2 sm:px-6 pb-1 sm:pb-4 space-y-2 sm:space-y-4"
                    style={{ overflowAnchor: 'none' }}
                >
                    <div ref={topSentinelRef} />

                    {loadingTop && (
                        <div className="flex justify-center py-2">
                            <LoadingIndicator />
                        </div>
                    )}

                    {entries.map((entry) => {
                        const dateStr = dateLabelToDateStr(entry.dateLabel);
                        const note = notes.get(dateStr) ?? '';
                        const scheduleTarget: RevisionTarget = `schedule:${dateStr}`;
                        const noteTarget: RevisionTarget = `note:${dateStr}`;
                        const applyContent = (value: string) => updateDayContent(entry.dateLabel, value);
                        const applyNote = (value: string) => updateNote(dateStr, value);
                        return (
                            <DaySection
                                key={entry.dateLabel}
                                entry={entry}
                                isToday={dateStr === todayStr}
                                todayRef={todaySectionRef}
                                isReadOnly={isEditLocked}
                                onContentChange={(value) => {
                                    if (isEditLocked) return;
                                    undoHistory.recordEdit(scheduleTarget, entry.content, value);
                                    applyContent(value);
                                }}
                                note={note}
                                onNoteChange={(value) => {
                                    if (isEditLocked) return;
                                    undoHistory.recordEdit(noteTarget, note, value);
                                    applyNote(value);
                                }}
                                onNoteFocus={() => touchField(noteTarget, note)}
                                hasNoteConflict={noteConflictDays.has(dateStr)}
                                onOverwriteNote={() => overwriteNote(dateStr)}
                                onLoadLatestNote={() => loadLatestNote(dateStr)}
                                undo={
                                    touchedTarget === scheduleTarget
                                        ? { label: '予定', ...undoControls(scheduleTarget, entry.content, applyContent) }
                                        : touchedTarget === noteTarget
                                          ? { label: 'メモ', ...undoControls(noteTarget, note, applyNote) }
                                          : undefined
                                }
                                onFocus={() => {
                                    touchField(scheduleTarget, entry.content);
                                    focusDay(entry.dateLabel);
                                }}
                                onBlur={() => blurDay(entry.dateLabel)}
                                nowMinutes={now?.nowMinutes}
                                analysis={analyses.get(dateStr)!}
                            />
                        );
                    })}

                    {loadingBottom && (
                        <div className="flex justify-center py-2">
                            <LoadingIndicator />
                        </div>
                    )}

                    <div ref={bottomSentinelRef} />
                </div>

                {isInitialSyncing && (
                    <div className="absolute inset-0 z-10 flex items-center justify-center bg-neutral-250/80 dark:bg-neutral-900/80">
                        <div className="flex items-center gap-2 bg-neutral-200 border border-neutral-300 dark:bg-neutral-800 dark:border-neutral-700 rounded p-4">
                            <LoadingIndicator />
                            <span className="text-sm text-neutral-700 dark:text-neutral-300">同期中…</span>
                        </div>
                    </div>
                )}

                {usageOpen && <UsagePanel supabase={supabase} onClose={() => setUsageOpen(false)} />}

                {inboxOpen && (
                    <InboxPanel
                        content={inboxContent}
                        onContentChange={(value) => {
                            undoHistory.recordEdit('inbox', inboxContent, value);
                            updateInboxContent(value);
                        }}
                        undo={undoControls('inbox', inboxContent, updateInboxContent)}
                        isReadOnly={isInitialSyncing}
                        hasConflict={hasInboxConflict}
                        onOverwrite={overwriteInbox}
                        onLoadLatest={loadLatestInbox}
                        onClose={() => {
                            saveInboxNow();
                            setInboxOpen(false);
                        }}
                    />
                )}
            </div>
        </div>
    );
}
