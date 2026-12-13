'use client';

import { useMemo } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { OverlayPanel } from '@/src/components/layout/OverlayPanel';
import { LoadingIndicator } from '@/src/components/ui/LoadingIndicator';
import { useUsageWindows } from '@/src/hooks/useUsageWindows';
import {
    barPercent,
    buildUsageCards,
    elapsedPercent,
    formatAgo,
    formatResetsIn,
    shownPercent,
    splitByReset,
    type UsageCardView,
    type UsageWindowView,
} from '@/src/lib/usage/cards';
import type { Database } from '@/src/types/database.types';

type UsagePanelProps = {
    supabase: SupabaseClient<Database>;
    onClose: () => void;
};

/**
 * claude・agy・cursor の AI 利用枠(使用率とリセットまでの残り)を出すモーダル。値は PC のタスクが30分ごとに収集して
 * usage_windows に書いたもの。古さの判定や失敗の理由は出さず、最後に成功した値とその「Nm前」だけを出す
 * (何時間も前なら本人が失敗と読む。本人の決定 2026-12-10)。
 *
 * 見た目は本人が試作3案から確定した形(2026-12-13): サービスごとの枠を縦1列に並べ(3列は小さくて見づらかった)、枠の中は
 * 窓を2列(左が 5h、右が 7d とその内訳。cursor は auto と API)に置いてスクロールを減らす。棒の上の縦線が窓の経過
 * (今の位置)で、塗りが線を超えていたらリセットまで持たないペース。超過を色や文では示さない(本人: 「色なしで実装して」)。
 */
export function UsagePanel({ supabase, onClose }: UsagePanelProps) {
    const { rows, loadFailed, nowMs } = useUsageWindows(supabase);
    const cards = useMemo(() => (rows ? buildUsageCards(rows) : null), [rows]);

    return (
        <OverlayPanel label="利用枠" onClose={onClose} fitContent>
            <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
                {loadFailed ? (
                    <p className="text-sm text-amber-600 dark:text-amber-400">利用枠を読み込めませんでした。</p>
                ) : cards === null ? (
                    <div className="flex justify-center py-8">
                        <LoadingIndicator />
                    </div>
                ) : (
                    <div className="flex flex-col gap-4 sm:gap-6">
                        {cards.map((card) => (
                            <UsageService key={card.service} card={card} nowMs={nowMs} />
                        ))}
                    </div>
                )}
            </div>
        </OverlayPanel>
    );
}

function UsageService({ card, nowMs }: { card: UsageCardView; nowMs: number }) {
    return (
        <section className="flex flex-col gap-4 rounded border border-neutral-400 p-4 dark:border-neutral-600 sm:gap-6 sm:p-6">
            <header className="flex items-baseline justify-between gap-2">
                <h2 className="text-base font-medium text-neutral-900 dark:text-neutral-50 sm:text-lg">
                    {card.title}
                    {card.plan && (
                        <span className="ml-2 text-sm font-normal text-neutral-700 dark:text-neutral-300 sm:text-base">{card.plan}</span>
                    )}
                </h2>
                <span className="shrink-0 text-neutral-700 dark:text-neutral-300">
                    {card.observedAt ? formatAgo(card.observedAt, nowMs) : '未取得'}
                </span>
            </header>
            {card.sections.map((section) => (
                // agy のモデル群どうしは細い線で分ける。
                <div
                    key={section.heading ?? ''}
                    className="flex flex-col gap-4 border-t border-neutral-300 pt-6 first-of-type:border-t-0 first-of-type:pt-0 dark:border-neutral-700"
                >
                    {section.heading && (
                        <h3 className="font-medium text-neutral-700 dark:text-neutral-300">{section.heading}</h3>
                    )}
                    <div className="grid grid-cols-2 gap-x-4 gap-y-4 sm:gap-x-6 lg:gap-x-12">
                        {/* 残り時間は、同じリセット時刻が続く窓の先頭にだけ出す(claude の週、cursor の月)。 */}
                        {splitByReset(section.windows).flatMap((block) =>
                            block.map((item, index) => (
                                <UsageWindow
                                    key={item.key}
                                    item={item}
                                    nowMs={nowMs}
                                    remaining={index === 0 && item.resetsAt ? formatResetsIn(item.resetsAt, nowMs) : ''}
                                />
                            ))
                        )}
                    </div>
                </div>
            ))}
        </section>
    );
}

/** 0 は定義に無い窓(列を指定しない)。 */
const COLUMN_CLASS = ['', 'col-start-1', 'col-start-2'] as const;

type UsageWindowProps = {
    item: UsageWindowView;
    nowMs: number;
    remaining: string;
};

function UsageWindow({ item, nowMs, remaining }: UsageWindowProps) {
    const shown = shownPercent(item.percent);
    const elapsed = elapsedPercent(item.key, item.resetsAt, nowMs);
    return (
        // 列が狭い間は棒を2行目に回して列幅いっぱいにする(1行に詰めると棒が短くて読めない)。
        <div
            className={`flex min-w-0 flex-wrap content-start items-center gap-x-2 gap-y-1 tabular-nums lg:flex-nowrap lg:gap-x-4 ${COLUMN_CLASS[item.column ?? 0]}`}
        >
            <span
                className={`shrink-0 lg:min-w-12 ${item.breakdown ? 'text-neutral-700 dark:text-neutral-300' : 'font-medium text-neutral-900 dark:text-neutral-50'}`}
            >
                {item.label}
            </span>
            {/* 棒の幅と縦線の位置は任意値クラスが使えないので style(前例: FreeTimeStrip)。縦線の左右は地の色で、塗りの上でも見分ける。 */}
            <div
                role="progressbar"
                aria-label={item.label}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.min(100, Math.max(0, shown))}
                className="relative order-last h-4 min-w-0 basis-full sm:h-6 lg:order-none lg:flex-1"
            >
                <div className="absolute inset-x-0 top-1 h-2 overflow-hidden rounded-sm bg-neutral-300 dark:bg-neutral-700 sm:h-4">
                    <div className="h-full bg-neutral-500 dark:bg-neutral-400" style={{ width: `${barPercent(shown)}%` }} />
                </div>
                {elapsed !== null && (
                    <div
                        className="absolute inset-y-0 w-2 -translate-x-1/2 border-x-2 border-neutral-200 bg-neutral-900 dark:border-neutral-800 dark:bg-neutral-50"
                        style={{ left: `${elapsed}%` }}
                        aria-hidden="true"
                    />
                )}
            </div>
            <span className="shrink-0 font-medium text-neutral-900 dark:text-neutral-50 lg:w-12 lg:text-right">{shown}%</span>
            <span className="ml-auto shrink-0 text-right text-neutral-700 dark:text-neutral-300 lg:ml-0 lg:w-16">{remaining}</span>
        </div>
    );
}
