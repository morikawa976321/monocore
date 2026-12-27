'use client';

import {
    useState,
    useRef,
    useEffect,
    useLayoutEffect,
    useMemo,
    useCallback,
    type RefObject,
} from 'react';
import { addDays, addMonths, subMonths, parseISO, format } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/src/types/database.types';
import {
    applyDefaultSchedules,
    getDefaultAppliedDays,
    getScheduleDayRevisions,
    getSchedules,
    getScheduleDayRevisionsStamp,
    getSchedulesStamp,
    replaceSchedulesForDay,
} from '@/src/lib/supabase/queries/schedules';
import type { NotesLoadResult } from '@/src/hooks/useDayNotes';
import { combineStamps, schedulesPartOf } from '@/src/lib/schedules/stamp';
import { getScheduleDayNotesStamp } from '@/src/lib/supabase/queries/schedule-day-notes';
import { getDefaultTimezone, localTimeToUtc } from '@/src/lib/date';
import {
    dateLabelToDateStr,
    dayContentToScheduleItems,
    findDayContentIssues,
    generateDayEntries,
    mergeSchedulesIntoEntries,
    type DayEntry,
} from '@/src/lib/schedules/text-format';
import {
    applyScheduleRevisions,
    decideAfterSave,
    decodeScheduleSaveOutcome,
    MAX_CONSECUTIVE_SAVE_FAILURES,
    runResumeSyncOnce,
    ScheduleSaveQueue,
    SyncTimeoutError,
} from '@/src/lib/schedules/sync';

/**
 * 復帰時の同期の上限(docs/decisions.md「復帰同期のタイムアウト」)。1回の通信の上限は 15 秒で、GET は
 * 3回までやり直される(lib/supabase/client.ts。最悪 67 秒)。これは通信が全部止まったときの最後の砦で、
 * 超えたら編集ロックを必ず降ろす。
 */
const RESUME_CHECK_TIMEOUT_MS = 75_000;
const RESUME_RELOAD_TIMEOUT_MS = 75_000;

/** 既定予定を書き込んだ記録を読み損ねた日があるときの表示。その日は前の判定のまま描かれる。再読み込みで直る。 */
const APPLIED_DAYS_ERROR = '既定予定の記録の読み込みに失敗しました（睡眠の帯が正しくない日があります）。';

/** 初回に読む未来の日数(今日から数えて)。広げるのは端に着いたときに1か月ずつ。 */
const INITIAL_FUTURE_DAYS = 14;

type UseSchedulesCompanions = {
    loadNotes: (startDay: string, endDay: string, isCurrent?: () => boolean) => Promise<NotesLoadResult | null>;
    flushPendingNoteSaves: () => void;
    hasPendingNoteChanges: boolean;
    hasPendingInboxChanges: boolean;
    saveInboxNow: () => void;
};

type UseSchedulesReturn = {
    todayStr: string | null;
    entries: DayEntry[];
    loadingTop: boolean;
    loadingBottom: boolean;
    isInitialSyncing: boolean;
    isResumeSyncing: boolean;
    isEditLocked: boolean;
    syncError: string | null;
    /**
     * 読み込んだ範囲のうち、既定予定を書き込んだ記録（default_schedule_applications）の無い日。空き時間の
     * 計算ではこの日を未読込として既定の起床・消灯で補う（既定予定の effective_from より前の過去の日など）。
     * 記録をまだ読んでいない日は含めない。
     */
    unappliedDays: Set<string>;
    /** 既定予定を書き込んだ記録を最後に読みに行って失敗した日がある間の警告。読み直して成功すれば消える。 */
    appliedDaysError: string | null;
    scrollContainerRef: RefObject<HTMLDivElement | null>;
    topSentinelRef: RefObject<HTMLDivElement | null>;
    bottomSentinelRef: RefObject<HTMLDivElement | null>;
    todaySectionRef: RefObject<HTMLElement | null>;
    reloadSchedules: () => Promise<void>;
    updateDayContent: (dateLabel: string, value: string) => void;
    focusDay: (dateLabel: string) => void;
    blurDay: (dateLabel: string) => void;
};

/** スケジュール一覧の取得・保存・双方向無限スクロール・ライフサイクル同期。 */
export function useSchedules(
    supabase: SupabaseClient<Database>,
    companions: UseSchedulesCompanions
): UseSchedulesReturn {
    const {
        loadNotes,
        flushPendingNoteSaves,
        hasPendingNoteChanges,
        hasPendingInboxChanges,
        saveInboxNow,
    } = companions;

    const tz = useMemo(() => getDefaultTimezone(), []);

    const [todayStr, setTodayStr] = useState<string | null>(null);
    const [rangeStart, setRangeStart] = useState<Date | null>(null);
    const [rangeEnd, setRangeEnd] = useState<Date | null>(null);
    const [entries, setEntries] = useState<DayEntry[]>([]);
    const [focusedDateLabel, setFocusedDateLabel] = useState<string | null>(null);
    const [loadingTop, setLoadingTop] = useState(false);
    const [loadingBottom, setLoadingBottom] = useState(false);
    const [hasMorePast, setHasMorePast] = useState(true);
    const [isInitialSyncing, setIsInitialSyncing] = useState(true);
    const [isResumeSyncing, setIsResumeSyncing] = useState(false);
    const [syncError, setSyncError] = useState<string | null>(null);
    // 戻ったときの判定（checkResume）で、最新の警告の有無を読むため。
    const syncErrorRef = useRef<string | null>(null);
    useLayoutEffect(() => {
        syncErrorRef.current = syncError;
    });
    const [unappliedDays, setUnappliedDays] = useState<Set<string>>(() => new Set());
    // 記録を最後に読みに行った要求が失敗した日。syncError とは分けて持つ（編集・保存の成功や、別の読み込みの
    // 完了順で警告が消えたり戻ったりしないよう、日ごとの最新の要求の結果だけで決める）。
    const [appliedReadFailedDays, setAppliedReadFailedDays] = useState<Set<string>>(() => new Set());

    const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const focusedDateLabelRef = useRef<string | null>(null);
    const pendingSaveDateLabelRef = useRef<string | null>(null);
    const entriesRef = useRef<DayEntry[]>(entries);
    // 復帰同期が実行中か。編集ロック(isResumeSyncing)とは別に持つ。ロックは読み直しの間だけ掛け、
    // 目印の確認中は掛けない。
    const resumeRunningRef = useRef(false);
    // 見送った復帰同期をやり直したい。編集中・未保存のメモがなくなったときに実行する。
    const resyncWantedRef = useRef(false);
    // 復帰同期が決着しなかった・失敗した。次の復帰で目印によらず全読み直しする(syncError は編集で消えるので別に持つ)。
    const forceReloadRef = useRef(false);
    // reloadSchedules の世代。期限切れで見限った読み込みや、新しい読み込みに追い越された読み込みの結果は反映しない。
    const reloadEpochRef = useRef(0);
    // 復帰同期が始めた読み直しの世代。見限るとき、手動の再読み込みに追い越されていなければ読み込み中の表示を戻す。
    const resumeReloadEpochRef = useRef(0);
    const initialDoneRef = useRef(false);
    const dirtyDateLabelsRef = useRef(new Set<string>());
    const saveQueueRef = useRef(new ScheduleSaveQueue());
    // 画面が持っている予定とメモが DB のどの版か（読み込んだ範囲と、予定・メモの目印）。タブに戻ったときは
    // 目印だけを問い合わせ、同じなら読み直さない（2026-10-23。戻るたびに予定・版・既定予定の記録・メモを
    // 読み直していた）。目印は読む前に取る。読んだ後に取ると、その間の書き込みを読まずに目印だけ進めてしまう。
    const loadedStampRef = useRef<{ range: string; stamp: string } | null>(null);
    // 既定予定の書き込みが失敗したまま残っているか。残っていれば、戻ったときに目印によらず書き込みからやり直す。
    const defaultsFailedRef = useRef(false);
    /** 日ごとの連続保存失敗回数。保存成功・編集・再読み込みでリセットする。 */
    const saveFailureCountRef = useRef(new Map<string, number>());
    /** 自動保存を打ち切った日。ユーザーの編集か再読み込みでのみ解除する。 */
    const autoSaveSuspendedRef = useRef(new Set<string>());

    useLayoutEffect(() => {
        focusedDateLabelRef.current = focusedDateLabel;
        entriesRef.current = entries;
    });

    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const scrollHeightBeforePrependRef = useRef<number>(0);
    const pendingScrollFixRef = useRef(false);
    const scrollTodayAfterInitialMergeRef = useRef(false);

    const topSentinelRef = useRef<HTMLDivElement>(null);
    const bottomSentinelRef = useRef<HTMLDivElement>(null);
    const todaySectionRef = useRef<HTMLElement | null>(null);

    // イベントハンドラ内から最新値を読むためのref。依存配列に入れると、未保存状態が
    // 切り替わるたびにeffectが張り直され、その掃除でデバウンス待ちが即時保存されてしまう。
    const hasPendingNoteChangesRef = useRef(false);
    useLayoutEffect(() => {
        hasPendingNoteChangesRef.current = hasPendingNoteChanges;
    });
    const isEditLocked = isInitialSyncing || isResumeSyncing;

    /**
     * 読み込む日へ既定予定を書き込む。取得より前に待つこと（書き込み後の revision を読むため）。
     * 失敗しても予定の表示は止めない。既定予定が入らないだけで、次の読み込みで入る。
     */
    const applyDefaults = useCallback(
        async (startDay: string, endDay: string): Promise<boolean> => {
            const { error } = await applyDefaultSchedules(supabase, startDay, endDay, tz);
            if (error) {
                console.error('既定予定の書き込みに失敗しました', error);
                defaultsFailedRef.current = true;
                return false;
            }
            return true;
        },
        [supabase, tz]
    );

    /**
     * 範囲の予定・版・メモの目印（getSchedulesStamp / getScheduleDayRevisionsStamp / getScheduleDayNotesStamp）。
     * どれかが失敗したら null。
     */
    const readStamp = useCallback(
        async (startDay: string, endDay: string): Promise<string | null> => {
            const startUtc = localTimeToUtc(startDay, '0000', tz);
            const endUtc = localTimeToUtc(format(addDays(parseISO(endDay), 1), 'yyyy-MM-dd'), '0000', tz);
            const [schedules, revisions, notes] = await Promise.all([
                getSchedulesStamp(supabase, startUtc, endUtc),
                getScheduleDayRevisionsStamp(supabase, startDay, endDay),
                getScheduleDayNotesStamp(supabase, startDay, endDay),
            ]);
            if (schedules.data == null || revisions.data == null || notes.data == null) return null;
            return `${schedules.data}#${revisions.data}#${notes.data}`;
        },
        [supabase, tz]
    );

    /** readAppliedDays の要求の通し番号と、日ごとに最後にその日を読みに行った要求の番号。 */
    const appliedReadSeqRef = useRef(0);
    const appliedReadOfDayRef = useRef(new Map<string, number>());

    /**
     * 既定予定を書き込んだ記録を読み、記録の無い日を unappliedDays に入れる。applyDefaults の後に同じ範囲で
     * 呼ぶ（先に読むと、これから書き込む日まで記録が無いと判定する）。読み込みは範囲が重なって並ぶことがある
     * （初回の読み込み中の再読み込みなど）ので、日ごとに最後に読みに行った要求の応答だけを反映し、遅れて
     * 届いた古い応答で新しい結果を戻さない。読み損ねた日は appliedReadFailedDays に入れて警告を出し（その日は
     * 前の判定のまま）、読み直して成功したら外す。
     */
    const readAppliedDays = useCallback(
        async (startDay: string, endDay: string) => {
            const seq = ++appliedReadSeqRef.current;
            const days: string[] = [];
            for (let d = parseISO(startDay); d <= parseISO(endDay); d = addDays(d, 1)) days.push(format(d, 'yyyy-MM-dd'));
            for (const day of days) appliedReadOfDayRef.current.set(day, seq);
            const { data, error } = await getDefaultAppliedDays(supabase, startDay, endDay);
            const latest = days.filter((day) => appliedReadOfDayRef.current.get(day) === seq);
            if (latest.length === 0) return;
            if (error || !data) {
                console.error('既定予定の記録の読み込みに失敗しました', error);
                setAppliedReadFailedDays((prev) => new Set([...prev, ...latest]));
                return;
            }
            setUnappliedDays((prev) => {
                const next = new Set(prev);
                for (const day of latest) {
                    if (data.has(day)) next.delete(day);
                    else next.add(day);
                }
                return next;
            });
            setAppliedReadFailedDays((prev) => {
                if (!latest.some((day) => prev.has(day))) return prev;
                const next = new Set(prev);
                for (const day of latest) next.delete(day);
                return next;
            });
        },
        [supabase]
    );

    // --- 初回（クライアントのみ）: 日付確定 → entries 生成 → DB fetch → 今日へスクロール ---
    useEffect(() => {
        const str = format(toZonedTime(new Date(), tz), 'yyyy-MM-dd');
        const today = parseISO(str);
        const start = addDays(today, -7);
        // 初回は未来を 14 日先まで読む(2026-11-23 本人指定)。以前は 2 か月先まで。端に着くと1か月ずつ広がる。
        const end = addDays(today, INITIAL_FUTURE_DAYS);
        setTodayStr(str);
        setRangeStart(start);
        setRangeEnd(end);
        const initial = generateDayEntries(start, end);
        setEntries(initial);

        const startUtc = localTimeToUtc(format(start, 'yyyy-MM-dd'), '0000', tz);
        const endUtc = localTimeToUtc(format(addDays(end, 1), 'yyyy-MM-dd'), '0000', tz);
        const startDay = format(start, 'yyyy-MM-dd');
        const endDay = format(end, 'yyyy-MM-dd');
        // 既定予定の書き込みと目印の取得を同時に出し、両方が終わってから予定・版・既定予定の記録・メモを読む
        // (目印は読む前に取る。往復を1つ減らすため、書き込みを待たずに取る。2026-11-23)。目印は書き込みの後で
        // ある必要が無い: 書き込みが予定や版を足した日は、目印が読んだ内容より古い向きに食い違うが、それは次の
        // 復帰で余分に1回読み直すだけで、変更の見落としにはならない。目印が読んだ内容より新しくなることは無い
        // (読むのは両方が終わった後)。書き込みを待ってから読むことは変わらない(applyDefaultSchedules の注意)。
        void Promise.all([applyDefaults(startDay, endDay), readStamp(startDay, endDay)])
            .then(([applied, stamp]) => {
                if (applied) defaultsFailedRef.current = false;
                return Promise.all([
                    getSchedules(supabase, startUtc, endUtc),
                    getScheduleDayRevisions(supabase, startDay, endDay),
                    readAppliedDays(startDay, endDay),
                    loadNotes(startDay, endDay),
                    stamp,
                ]);
            })
            .then(([schedulesResult, revisionsResult, , notesResult, stamp]) => {
                if (schedulesResult.error || revisionsResult.error) {
                    setSyncError('スケジュールの読み込みに失敗しました。');
                    return;
                }
                if (stamp && notesResult?.applied) loadedStampRef.current = { range: `${startDay}..${endDay}`, stamp };
                const merged = mergeSchedulesIntoEntries(initial, schedulesResult.data ?? [], tz);
                setEntries(applyScheduleRevisions(merged, revisionsResult.data ?? []));
                scrollTodayAfterInitialMergeRef.current = true;
            })
            .finally(() => {
                setTodayStr(format(toZonedTime(new Date(), tz), 'yyyy-MM-dd'));
                initialDoneRef.current = true;
                setIsInitialSyncing(false);
            });
        // eslint-disable-next-line react-hooks/exhaustive-deps -- 初回の読み込みはマウント時の1回だけ行う
    }, []);

    /**
     * 読み込んだ範囲を全部読み直す（ヘッダーの再読み込みボタンと、タブに戻って目印が変わっていたとき）。
     * resumeStamp を渡されたら（戻ったときに取った目印）既定予定の書き込みを省き、その目印を記録する。範囲は
     * 戻る前と同じなので既定予定は書き込み済み。渡されなければ書き込んでから目印を取る。
     */
    const reloadSchedules = useCallback(async (resumeStamp?: string, isAbandoned?: () => boolean) => {
        if (!rangeStart || !rangeEnd) return;
        // 新しい読み込みに追い越された、または期限切れで見限られたら、この読み込みの結果は反映しない
        // (遅れて届いた古い内容で、その間に保存した予定を戻さない)。読み込み中の表示は追い越した側が持つ。
        const epoch = ++reloadEpochRef.current;
        if (isAbandoned) resumeReloadEpochRef.current = epoch;
        const isStale = () => epoch !== reloadEpochRef.current || (isAbandoned?.() ?? false);
        setLoadingTop(true);
        setLoadingBottom(true);
        const startDay = format(rangeStart, 'yyyy-MM-dd');
        const endDay = format(rangeEnd, 'yyyy-MM-dd');
        const startUtc = localTimeToUtc(startDay, '0000', tz);
        const endUtc = localTimeToUtc(format(addDays(rangeEnd, 1), 'yyyy-MM-dd'), '0000', tz);
        let stamp: string | null | undefined = resumeStamp;
        if (stamp === undefined) {
            if (await applyDefaults(startDay, endDay)) defaultsFailedRef.current = false;
            stamp = await readStamp(startDay, endDay);
            if (isStale()) return;
        }
        const [schedulesResult, revisionsResult, , notesResult] = await Promise.all([
            getSchedules(supabase, startUtc, endUtc),
            getScheduleDayRevisions(supabase, startDay, endDay),
            readAppliedDays(startDay, endDay),
            loadNotes(startDay, endDay, () => !isStale()),
        ]);
        if (isStale()) return;
        loadedStampRef.current =
            stamp && notesResult?.applied && !schedulesResult.error && !revisionsResult.error
                ? { range: `${startDay}..${endDay}`, stamp }
                : null;
        if (!schedulesResult.error && !revisionsResult.error) {
            setEntries((prev) => {
                const merged = applyScheduleRevisions(
                    mergeSchedulesIntoEntries(prev, schedulesResult.data ?? [], tz),
                    revisionsResult.data ?? []
                );
                return merged.map((entry, index) =>
                    dirtyDateLabelsRef.current.has(entry.dateLabel) ? prev[index] : entry
                );
            });
            // サーバの最新revisionを取り込めたので、打ち切っていた日の自動保存を再開してよい。
            autoSaveSuspendedRef.current.clear();
            saveFailureCountRef.current.clear();
            forceReloadRef.current = false;
            setSyncError(null);
        } else {
            setSyncError('スケジュールの同期に失敗しました。');
        }
        setTodayStr(format(toZonedTime(new Date(), tz), 'yyyy-MM-dd'));
        setLoadingTop(false);
        setLoadingBottom(false);
    }, [rangeStart, rangeEnd, tz, supabase, loadNotes, applyDefaults, readAppliedDays, readStamp]);

    /**
     * タブに戻ったとき: 目印だけを問い合わせ、読み込んだ範囲のまま変わっていなければ null(何も読まない)。
     * 読み直すなら { stamp } を返す(stamp が無いときは既定予定の書き込みも含めて読み直す)。
     * 次のときは目印によらず、既定予定の書き込みも含めて全部読み直す（読み直しが立て直しを兼ねるため）:
     * 既定予定の書き込みが失敗したまま、自動保存を止めた日や保存の失敗が残っている、同期の警告が出ている、
     * 前回の復帰同期が決着しなかった。読むだけなので編集ロックは掛けない(掛けるのは読み直しの間だけ)。
     */
    const checkResume = useCallback(async (): Promise<{ stamp?: string } | null> => {
        if (!rangeStart || !rangeEnd) return null;
        // 予定が変わっていなくても日付はまたぎうる（今日の強調と今日へのスクロールのため）。
        setTodayStr(format(toZonedTime(new Date(), tz), 'yyyy-MM-dd'));
        if (
            forceReloadRef.current
            || defaultsFailedRef.current
            || autoSaveSuspendedRef.current.size > 0
            || saveFailureCountRef.current.size > 0
            || syncErrorRef.current !== null
        ) {
            return {};
        }
        const startDay = format(rangeStart, 'yyyy-MM-dd');
        const endDay = format(rangeEnd, 'yyyy-MM-dd');
        const stamp = await readStamp(startDay, endDay);
        const loaded = loadedStampRef.current;
        if (stamp !== null && loaded?.range === `${startDay}..${endDay}` && loaded.stamp === stamp) return null;
        // 目印が取れなかったときは、既定予定の書き込みも含めて今までどおり読み直す。
        return { stamp: stamp ?? undefined };
    }, [rangeStart, rangeEnd, tz, readStamp]);

    /** 画面を置き換えてよい状態か。編集中・保存待ち・未保存のメモがあるときは置き換えない。 */
    const canSyncNow = useCallback(
        () =>
            pendingSaveDateLabelRef.current == null
            && focusedDateLabelRef.current == null
            && !hasPendingNoteChangesRef.current,
        []
    );

    /**
     * 復帰時の同期(visible と online から呼ぶ)。制御は runResumeSyncOnce(上限・ロックの保証はそちらのテストが持つ)。
     * 上限を超えた読み直しは見限り(reloadEpoch)、次の復帰で目印によらず全読み直しする。
     */
    const runResumeSync = useCallback(
        () =>
            runResumeSyncOnce(
                {
                    isReady: () => initialDoneRef.current,
                    canSyncNow,
                    waitForIdle: () => saveQueueRef.current.waitForIdle(),
                    check: checkResume,
                    reload: reloadSchedules,
                    setLocked: setIsResumeSyncing,
                    onDeferred: () => {
                        resyncWantedRef.current = true;
                    },
                    onFailed: (error) => {
                        // 見限った読み直しは isAbandoned で自分から終わる。読み込み中の表示は、手動の再読み込みに
                        // 追い越されていなければ(追い越した側が持つので)ここで戻す。
                        if (resumeReloadEpochRef.current === reloadEpochRef.current) {
                            setLoadingTop(false);
                            setLoadingBottom(false);
                        }
                        forceReloadRef.current = true;
                        setSyncError(
                            error instanceof SyncTimeoutError
                                ? '復帰時の同期が終わらなかったため中断しました。'
                                : '復帰時の同期に失敗しました。'
                        );
                    },
                    checkTimeoutMs: RESUME_CHECK_TIMEOUT_MS,
                    reloadTimeoutMs: RESUME_RELOAD_TIMEOUT_MS,
                },
                resumeRunningRef
            ),
        [canSyncNow, checkResume, reloadSchedules]
    );

    // 復帰同期の要求。見送られたときは runResumeSync が resyncWanted を立て直す。
    const requestResumeSync = useCallback(() => {
        resyncWantedRef.current = false;
        void runResumeSync();
    }, [runResumeSync]);

    // 見送った復帰同期は、編集が終わって未保存のメモもなくなったときにやり直す。
    useEffect(() => {
        if (focusedDateLabel != null || hasPendingNoteChanges) return;
        if (resyncWantedRef.current && document.visibilityState === 'visible') requestResumeSync();
    }, [focusedDateLabel, hasPendingNoteChanges, requestResumeSync]);

    // 今日の節へ飛ぶのは一覧のスクロール枠だけを動かす。scrollIntoView は祖先のスクロールを全部動かすので、
    // スマホで h-screen(100vh)がアドレスバーの分だけ見える高さより大きいとき、文書ごと下へずれてヘッダーが画面外へ出る。
    const scrollToToday = useCallback(() => {
        const container = scrollContainerRef.current;
        const section = todaySectionRef.current;
        if (!container || !section) return;
        container.scrollTop += section.getBoundingClientRect().top - container.getBoundingClientRect().top;
    }, []);

    useEffect(() => {
        if (!todayStr || entries.length === 0) return;
        scrollToToday();
        // eslint-disable-next-line react-hooks/exhaustive-deps -- todayStr が決まったときだけ今日へ寄せる(entries の変化では動かさない)
    }, [todayStr]);

    useLayoutEffect(() => {
        if (!pendingScrollFixRef.current) return;
        pendingScrollFixRef.current = false;
        const container = scrollContainerRef.current;
        if (!container) return;
        const diff = container.scrollHeight - scrollHeightBeforePrependRef.current;
        if (diff > 0) container.scrollTop += diff;
    });

    useLayoutEffect(() => {
        if (!scrollTodayAfterInitialMergeRef.current || !todayStr) return;
        scrollTodayAfterInitialMergeRef.current = false;
        scrollToToday();
    }, [entries, todayStr, scrollToToday]);

    const clearDebounceTimer = useCallback(() => {
        if (!debounceTimerRef.current) return;
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
    }, []);

    const saveDay = useCallback(
        (dateLabel: string) => {
            const dateStr = dateLabelToDateStr(dateLabel);
            if (!dateStr || !dirtyDateLabelsRef.current.has(dateLabel)) return Promise.resolve();
            if (autoSaveSuspendedRef.current.has(dateLabel)) return Promise.resolve();

            return saveQueueRef.current.enqueue(dateStr, async () => {
                if (!dirtyDateLabelsRef.current.has(dateLabel)) return;
                if (autoSaveSuspendedRef.current.has(dateLabel)) return;
                const entry = entriesRef.current.find((candidate) => candidate.dateLabel === dateLabel);
                if (!entry) return;

                const savedContent = entry.content;
                // 不正な行(終了時刻の無い予定・終了が開始より前・時刻の無い行)がある日は保存しない。
                // dirty のまま残すので、直した編集で次の保存が走る。通信しないので再試行の嵐にもならない。
                if (findDayContentIssues(savedContent).length > 0) return;
                const day_start_utc = localTimeToUtc(dateStr, '0000', tz);
                const nextDateStr = format(addDays(parseISO(dateStr), 1), 'yyyy-MM-dd');
                const day_end_utc = localTimeToUtc(nextDateStr, '0000', tz);
                const items = dayContentToScheduleItems(dateStr, savedContent, tz);
                const { data: rpcResult, error } = await replaceSchedulesForDay(
                    supabase,
                    dateStr,
                    day_start_utc,
                    day_end_utc,
                    entry.revision,
                    items
                );
                const outcome = error
                    ? ({ kind: 'failed' } as const)
                    : decodeScheduleSaveOutcome(rpcResult);
                // 続けるか打ち切るかは decideAfterSave が決める(打ち切りの保証はそちらのテストが持つ)。
                const followUp = decideAfterSave(outcome, saveFailureCountRef.current.get(dateLabel) ?? 0);

                if (followUp.kind === 'suspend') {
                    if (followUp.reason === 'conflict') {
                        // 次に保存するときの expected_revision をサーバの版にそろえておく(再読み込みで内容も取り込む)。
                        const synced = entriesRef.current.map((current) =>
                            current.dateLabel === dateLabel
                                ? { ...current, revision: followUp.serverRevision }
                                : current
                        );
                        entriesRef.current = synced;
                        setEntries(synced);
                    }
                    saveFailureCountRef.current.set(dateLabel, followUp.failures);
                    dirtyDateLabelsRef.current.delete(dateLabel);
                    autoSaveSuspendedRef.current.add(dateLabel);
                    setSyncError(
                        followUp.reason === 'conflict'
                            ? `${dateStr} は別の場所(別のデバイスや AI)で更新されています。再読み込みしてください。`
                            : `${dateStr} の保存に${MAX_CONSECUTIVE_SAVE_FAILURES}回続けて失敗したため自動保存を止めました。再読み込みしてください。`
                    );
                    return;
                }

                if (followUp.kind === 'retry') {
                    saveFailureCountRef.current.set(dateLabel, followUp.failures);
                    setSyncError(`${dateStr} の保存に失敗しました。`);
                    return;
                }

                saveFailureCountRef.current.delete(dateLabel);

                const nextEntries = entriesRef.current.map((current) => {
                    if (current.dateLabel !== dateLabel) return current;
                    if (current.content === savedContent) {
                        dirtyDateLabelsRef.current.delete(dateLabel);
                    }
                    return { ...current, revision: followUp.revision };
                });
                entriesRef.current = nextEntries;
                setEntries(nextEntries);
                setSyncError(null);
            });
        },
        [supabase, tz]
    );

    const flushPendingScheduleSave = useCallback(() => {
        if (debounceTimerRef.current == null) return;
        clearDebounceTimer();
        const dateLabel = pendingSaveDateLabelRef.current ?? focusedDateLabelRef.current;
        pendingSaveDateLabelRef.current = null;
        if (!dateLabel) return;
        void saveDay(dateLabel);
    }, [clearDebounceTimer, saveDay]);

    useEffect(() => {
        const handleBeforeUnload = (e: BeforeUnloadEvent) => {
            const hadScheduleDebounce = debounceTimerRef.current != null;
            flushPendingScheduleSave();
            flushPendingNoteSaves();
            if (hasPendingInboxChanges) saveInboxNow();
            // 不正な行があって保存していない編集は、閉じると消えるので引き止める。
            const hasUnsavedInvalidDay = entriesRef.current.some(
                (entry) =>
                    dirtyDateLabelsRef.current.has(entry.dateLabel) &&
                    findDayContentIssues(entry.content).length > 0
            );
            if (
                !hadScheduleDebounce &&
                !hasPendingInboxChanges &&
                !hasPendingNoteChangesRef.current &&
                !hasUnsavedInvalidDay
            ) {
                return;
            }
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => {
            window.removeEventListener('beforeunload', handleBeforeUnload);
            flushPendingScheduleSave();
            if (hasPendingInboxChanges) saveInboxNow();
        };
        // メモのアンマウント時保存は useDayNotes 側が行うため、ここでは flush しない。
    }, [flushPendingScheduleSave, flushPendingNoteSaves, hasPendingInboxChanges, saveInboxNow]);

    const updateDayContent = useCallback(
        (dateLabel: string, value: string) => {
            if (isEditLocked) return;
            dirtyDateLabelsRef.current.add(dateLabel);
            // 人が編集し直したときだけ、打ち切った自動保存を再開する。
            autoSaveSuspendedRef.current.delete(dateLabel);
            saveFailureCountRef.current.delete(dateLabel);
            setSyncError(null);
            setEntries((prev) => {
                const next = [...prev];
                const idx = next.findIndex((e) => e.dateLabel === dateLabel);
                if (idx === -1) return prev;
                next[idx] = { ...next[idx], content: value };
                entriesRef.current = next;
                return next;
            });
            // フォーカスの無い欄でも予約する。「1つ戻す」はボタンを押した時点で欄からフォーカスが外れていて、
            // 予約しないと画面だけが戻り保存されなかった(2026-12-28 にローカルで再現)。
            // タイマーは全部の日で1つなので、別の日の保存待ちは先に流す。
            const pendingDateLabel = pendingSaveDateLabelRef.current;
            if (pendingDateLabel != null && pendingDateLabel !== dateLabel) void saveDay(pendingDateLabel);
            clearDebounceTimer();
            pendingSaveDateLabelRef.current = dateLabel;
            debounceTimerRef.current = setTimeout(() => {
                debounceTimerRef.current = null;
                pendingSaveDateLabelRef.current = null;
                void saveDay(dateLabel);
            }, 500);
        },
        [isEditLocked, clearDebounceTimer, saveDay]
    );

    useEffect(() => {
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'hidden') {
                flushPendingScheduleSave();
                flushPendingNoteSaves();
                if (hasPendingInboxChanges) saveInboxNow();
                setFocusedDateLabel(null);
                pendingSaveDateLabelRef.current = null;
            } else if (document.visibilityState === 'visible') {
                // 保存に失敗して残ったメモは、戻ったときにもう一度保存する(残っている間は復帰同期を見送るため)。
                // Inbox の未保存は予定の読み直しに関係しないので見送る理由にしない。
                if (hasPendingNoteChangesRef.current) flushPendingNoteSaves();
                requestResumeSync();
            }
        };
        // 画面を隠さずに通信だけが切れて戻った場合(戻った直後はまだ通信が戻っていないことがある)。
        const handleOnline = () => {
            if (document.visibilityState === 'visible') requestResumeSync();
        };
        const handlePageHide = () => {
            flushPendingScheduleSave();
            flushPendingNoteSaves();
            if (hasPendingInboxChanges) saveInboxNow();
        };
        const handleFreeze = () => {
            flushPendingScheduleSave();
            flushPendingNoteSaves();
            if (hasPendingInboxChanges) saveInboxNow();
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('pagehide', handlePageHide);
        window.addEventListener('freeze', handleFreeze);
        window.addEventListener('online', handleOnline);
        return () => {
            window.removeEventListener('online', handleOnline);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            window.removeEventListener('pagehide', handlePageHide);
            window.removeEventListener('freeze', handleFreeze);
            flushPendingScheduleSave();
            if (hasPendingInboxChanges) saveInboxNow();
        };
    }, [
        flushPendingScheduleSave,
        flushPendingNoteSaves,
        hasPendingInboxChanges,
        saveInboxNow,
        requestResumeSync,
    ]);

    /**
     * 範囲を広げたあとも、復帰時の目印を引き継ぐ。目印(loadedStampRef)は手元の内容を読んだときのものなので、
     * 今の範囲のもの(base)があれば、広げた分の目印(既定予定を書き込んだあと・読む前に取ったもの)を合成した
     * ものが、広げたあとの手元の内容の目印になる(src/lib/schedules/stamp.ts)。範囲全体の目印を取り直さないので、
     * 旧範囲が離れている間に書き換わっていれば次の復帰の目印と食い違い、今までどおり読み直す。記録しないのは、
     * 広げている間に読み直しが入った(ref が base でなくなった)とき、広げた分を読み損ねたとき。そのときは
     * 範囲が食い違うので、次の復帰が全部読み直す。
     */
    const extendLoadedStamp = useCallback(
        (
            base: { range: string; stamp: string },
            chunkStamp: string | null,
            chunkLoaded: boolean,
            side: 'past' | 'future',
            newRangeStart: string,
            newRangeEnd: string
        ) => {
            if (loadedStampRef.current !== base || chunkStamp === null || !chunkLoaded) return;
            const stamp = side === 'future' ? combineStamps(base.stamp, chunkStamp) : combineStamps(chunkStamp, base.stamp);
            if (stamp !== null) loadedStampRef.current = { range: `${newRangeStart}..${newRangeEnd}`, stamp };
        },
        []
    );

    /**
     * 広げる分の目印。合わせて旧範囲の予定の目印を取り直し、手元の目印と同じときだけ返す(違えば null)。予定の
     * 目印は「最新の updated_at」なので、合成すると、旧範囲への直接の書き込み(版を進めない)が広げた分の
     * 新しい updated_at に隠れうる。旧範囲が変わっていないと確かめてから合成する(stamp.ts)。
     */
    const readChunkStamp = useCallback(
        async (
            base: { range: string; stamp: string },
            oldStartDay: string,
            oldEndDay: string,
            chunkStartDay: string,
            chunkEndDay: string
        ): Promise<string | null> => {
            const oldStartUtc = localTimeToUtc(oldStartDay, '0000', tz);
            const oldEndUtc = localTimeToUtc(format(addDays(parseISO(oldEndDay), 1), 'yyyy-MM-dd'), '0000', tz);
            // 順番が要る: 広げる分を先に取り、旧範囲を後で確かめる。並べて取ると、旧範囲の確認のあとに旧範囲へ
            // 直接書き込まれ、そのあと広げる分にも書き込まれて(新しい updated_at)、広げる分の目印がそれを
            // 返すと、旧範囲の書き込みが広げる分の updated_at に隠れる。広げる分を先に取れば、そこに映った
            // 書き込みより前の旧範囲の書き込みは、後の確認が必ず拾う。
            const chunk = await readStamp(chunkStartDay, chunkEndDay);
            if (chunk === null) return null;
            const oldSchedules = await getSchedulesStamp(supabase, oldStartUtc, oldEndUtc);
            if (oldSchedules.data === null) return null;
            return oldSchedules.data === schedulesPartOf(base.stamp) ? chunk : null;
        },
        [readStamp, supabase, tz]
    );

    const loadMoreFuture = useCallback(async () => {
        if (loadingBottom || !rangeStart || !rangeEnd) return;
        setLoadingBottom(true);
        const startDay = format(rangeStart, 'yyyy-MM-dd');
        const endDay = format(rangeEnd, 'yyyy-MM-dd');
        const newEnd = addMonths(rangeEnd, 1);
        const newEndDay = format(newEnd, 'yyyy-MM-dd');
        const chunkStartDay = format(addDays(rangeEnd, 1), 'yyyy-MM-dd');
        const newEntries = generateDayEntries(addDays(rangeEnd, 1), newEnd);
        const startUtc = localTimeToUtc(chunkStartDay, '0000', tz);
        const endUtc = localTimeToUtc(format(addDays(newEnd, 1), 'yyyy-MM-dd'), '0000', tz);
        // 手元の内容が目印と一致している間だけ、広げた分の目印を取る(取るのは既定予定を書き込んだあと、読む前)。
        const base = loadedStampRef.current?.range === `${startDay}..${endDay}` ? loadedStampRef.current : null;
        await applyDefaults(chunkStartDay, newEndDay);
        const chunkStamp = base ? await readChunkStamp(base, startDay, endDay, chunkStartDay, newEndDay) : null;
        const [schedulesResult, revisionsResult, , notesResult] = await Promise.all([
            getSchedules(supabase, startUtc, endUtc),
            getScheduleDayRevisions(supabase, chunkStartDay, newEndDay),
            readAppliedDays(chunkStartDay, newEndDay),
            loadNotes(chunkStartDay, newEndDay),
        ]);
        const merged = applyScheduleRevisions(
            mergeSchedulesIntoEntries(newEntries, schedulesResult.data ?? [], tz),
            revisionsResult.data ?? []
        );
        if (base) {
            extendLoadedStamp(
                base,
                chunkStamp,
                !schedulesResult.error && !revisionsResult.error && !!notesResult?.applied,
                'future',
                startDay,
                newEndDay
            );
        }
        setEntries((prev) => [...prev, ...merged]);
        setRangeEnd(newEnd);
        setLoadingBottom(false);
    }, [loadingBottom, rangeStart, rangeEnd, supabase, tz, loadNotes, applyDefaults, readAppliedDays, readChunkStamp, extendLoadedStamp]);

    const loadMorePast = useCallback(async () => {
        if (loadingTop || !hasMorePast || !rangeStart || !rangeEnd) return;
        setLoadingTop(true);
        const startDay = format(rangeStart, 'yyyy-MM-dd');
        const endDay = format(rangeEnd, 'yyyy-MM-dd');
        const newStart = subMonths(rangeStart, 1);
        const newStartDay = format(newStart, 'yyyy-MM-dd');
        const chunkEndDay = format(addDays(rangeStart, -1), 'yyyy-MM-dd');
        const newEntries = generateDayEntries(newStart, addDays(rangeStart, -1));
        const startUtc = localTimeToUtc(newStartDay, '0000', tz);
        const endUtc = localTimeToUtc(startDay, '0000', tz);
        const base = loadedStampRef.current?.range === `${startDay}..${endDay}` ? loadedStampRef.current : null;
        await applyDefaults(newStartDay, chunkEndDay);
        const chunkStamp = base ? await readChunkStamp(base, startDay, endDay, newStartDay, chunkEndDay) : null;
        const [notesResult, [schedulesResult, revisionsResult]] = await Promise.all([
            loadNotes(newStartDay, chunkEndDay),
            Promise.all([
                getSchedules(supabase, startUtc, endUtc),
                getScheduleDayRevisions(supabase, newStartDay, chunkEndDay),
                readAppliedDays(newStartDay, chunkEndDay),
            ]),
        ]);
        const scheduleRows = schedulesResult.data ?? [];
        if (scheduleRows.length === 0 && (notesResult?.count ?? 0) === 0) {
            setHasMorePast(false);
            setLoadingTop(false);
            return;
        }
        const merged = applyScheduleRevisions(
            mergeSchedulesIntoEntries(newEntries, scheduleRows, tz),
            revisionsResult.data ?? []
        );
        if (base) {
            extendLoadedStamp(
                base,
                chunkStamp,
                !schedulesResult.error && !revisionsResult.error && !!notesResult?.applied,
                'past',
                newStartDay,
                endDay
            );
        }
        if (scrollContainerRef.current) {
            scrollHeightBeforePrependRef.current = scrollContainerRef.current.scrollHeight;
            pendingScrollFixRef.current = true;
        }
        setEntries((prev) => [...merged, ...prev]);
        setRangeStart(newStart);
        setLoadingTop(false);
    }, [loadingTop, hasMorePast, rangeStart, rangeEnd, supabase, tz, loadNotes, applyDefaults, readAppliedDays, readChunkStamp, extendLoadedStamp]);

    useEffect(() => {
        const container = scrollContainerRef.current;
        const topSentinel = topSentinelRef.current;
        const bottomSentinel = bottomSentinelRef.current;
        if (!container || !topSentinel || !bottomSentinel) return;
        // 初回の読み込みが終わるまでは監視しない。初回の範囲(今日の7日前〜14日先)は短く、空欄が多いと下端の
        // センチネルが読み込み中から先読み範囲に入る。継ぎ足しが初回の結果より先に終わると、初回の結果
        // (setEntries で全体を置き換える)が継ぎ足した日を消し、rangeEnd だけが広がったまま残って、次の継ぎ足しが
        // 消えた分を飛ばす(sol の指摘 2026-11-23)。終わると監視を始め、見えているセンチネルにはその時点で通知が来る。
        if (isInitialSyncing) return;

        const obs = new IntersectionObserver(
            (observed) => {
                for (const entry of observed) {
                    if (!entry.isIntersecting) continue;
                    if (entry.target === bottomSentinel) {
                        void loadMoreFuture();
                    } else if (entry.target === topSentinel && hasMorePast) {
                        void loadMorePast();
                    }
                }
            },
            {
                root: container,
                rootMargin: '400px',
                threshold: 0,
            }
        );

        obs.observe(topSentinel);
        obs.observe(bottomSentinel);
        return () => obs.disconnect();
    }, [loadMoreFuture, loadMorePast, hasMorePast, isInitialSyncing]);

    const focusDay = useCallback(
        (dateLabel: string) => {
            if (isEditLocked) return;
            setFocusedDateLabel(dateLabel);
        },
        [isEditLocked]
    );

    const blurDay = useCallback(
        (dateLabel: string) => {
            setFocusedDateLabel(null);
            if (isEditLocked) return;
            // 別の日の保存待ち(その日で「1つ戻す」を押した直後)は取り消さない。
            if (pendingSaveDateLabelRef.current === dateLabel) {
                clearDebounceTimer();
                pendingSaveDateLabelRef.current = null;
            }
            void saveDay(dateLabel);
        },
        [isEditLocked, clearDebounceTimer, saveDay]
    );

    // 表示している範囲の日だけを数える（過去へ読みに行ってそれ以上の日が無かったときは範囲を広げないので、
    // その日の読み損ねは再読み込みでも読み直されず、警告が消えなくなる）。
    const appliedDaysError = useMemo(() => {
        if (!rangeStart || !rangeEnd) return null;
        const from = format(rangeStart, 'yyyy-MM-dd');
        const to = format(rangeEnd, 'yyyy-MM-dd');
        return [...appliedReadFailedDays].some((day) => day >= from && day <= to) ? APPLIED_DAYS_ERROR : null;
    }, [appliedReadFailedDays, rangeStart, rangeEnd]);

    return {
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
    };
}
