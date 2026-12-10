'use client';

import { useMemo } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { OverlayPanel } from '@/src/components/layout/OverlayPanel';
import { LoadingIndicator } from '@/src/components/ui/LoadingIndicator';
import { useUsageWindows } from '@/src/hooks/useUsageWindows';
import { getDefaultTimezone } from '@/src/lib/date';
import {
    barPercent,
    buildUsageCards,
    formatAgo,
    formatResetsAt,
    formatResetsIn,
    type UsageCardView,
    type UsageWindowView,
} from '@/src/lib/usage/cards';
import type { Database } from '@/src/types/database.types';

type UsagePanelProps = {
    supabase: SupabaseClient<Database>;
    onClose: () => void;
};

/**
 * claude・agy・cursor の AI 利用枠(使用率とリセット)を出すモーダル。値は PC のタスクが30分ごとに収集して
 * usage_windows に書いたもの。古さの判定や失敗の理由は出さず、最後に成功した値とその「N分前」だけを出す
 * (何時間も前なら本人が失敗と読む。本人の決定 2026-12-10)。
 */
export function UsagePanel({ supabase, onClose }: UsagePanelProps) {
    const { rows, loadFailed, nowMs } = useUsageWindows(supabase);
    const cards = useMemo(() => (rows ? buildUsageCards(rows) : null), [rows]);

    return (
        <OverlayPanel label="利用枠" onClose={onClose} fitContent>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
                {loadFailed ? (
                    <p className="text-sm text-amber-600 dark:text-amber-400">利用枠を読み込めませんでした。</p>
                ) : cards === null ? (
                    <div className="flex justify-center py-8">
                        <LoadingIndicator />
                    </div>
                ) : (
                    <div className="grid gap-4 sm:grid-cols-3">
                        {cards.map((card) => (
                            <UsageCard key={card.service} card={card} nowMs={nowMs} />
                        ))}
                    </div>
                )}
            </div>
        </OverlayPanel>
    );
}

function UsageCard({ card, nowMs }: { card: UsageCardView; nowMs: number }) {
    return (
        <section className="flex flex-col gap-4 rounded border border-neutral-300 p-4 dark:border-neutral-700">
            <header className="flex items-baseline justify-between gap-2">
                <h2 className="font-medium text-neutral-900 dark:text-neutral-100">
                    {card.title}
                    {card.plan && <span className="ml-2 text-sm font-normal text-neutral-600 dark:text-neutral-400">{card.plan}</span>}
                </h2>
                <span className="shrink-0 text-sm text-neutral-600 dark:text-neutral-400">
                    {card.observedAt ? formatAgo(card.observedAt, nowMs) : '未取得'}
                </span>
            </header>
            {card.sections.map((section) => (
                <div key={section.heading ?? ''} className="flex flex-col gap-3">
                    {section.heading && (
                        <h3 className="border-b border-neutral-300 pb-1 text-sm font-medium text-neutral-700 dark:border-neutral-700 dark:text-neutral-300">
                            {section.heading}
                        </h3>
                    )}
                    {section.windows.map((item, index) => (
                        <UsageWindow
                            key={item.key}
                            item={item}
                            // 同じリセット時刻の窓が続くときは、最後の窓の下にだけリセットを出す(claude の週2つ、cursor の月3つ)。
                            showReset={section.windows[index + 1]?.resetsAt !== item.resetsAt}
                            nowMs={nowMs}
                        />
                    ))}
                </div>
            ))}
        </section>
    );
}

function UsageWindow({ item, showReset, nowMs }: { item: UsageWindowView; showReset: boolean; nowMs: number }) {
    const shown = Math.round(item.percent);
    return (
        <div className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm text-neutral-700 dark:text-neutral-300">{item.label}</span>
                <span className="text-lg font-medium text-neutral-900 dark:text-neutral-100">{shown}%</span>
            </div>
            {/* 区切りも強調の色も無い、連続の棒だけ(本人の決定 2026-12-10)。幅は任意値クラスが使えないので style。 */}
            <div
                role="progressbar"
                aria-label={item.label}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.min(100, Math.max(0, shown))}
                className="h-5 overflow-hidden rounded-sm bg-neutral-300 dark:bg-neutral-700"
            >
                <div className="h-full bg-neutral-600 dark:bg-neutral-300" style={{ width: `${barPercent(item.percent)}%` }} />
            </div>
            {showReset && item.resetsAt && (
                <div className="flex items-baseline justify-between gap-2 text-sm text-neutral-600 dark:text-neutral-400">
                    <span>{formatResetsIn(item.resetsAt, nowMs)}</span>
                    <span>{formatResetsAt(item.resetsAt, getDefaultTimezone())}</span>
                </div>
            )}
        </div>
    );
}
