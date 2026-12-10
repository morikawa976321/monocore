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
    elapsedPercent,
    formatAgo,
    formatResetsAt,
    formatResetsIn,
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
 * claude・agy・cursor の AI 利用枠(使用率とリセット)を出すモーダル。値は PC のタスクが30分ごとに収集して
 * usage_windows に書いたもの。古さの判定や失敗の理由は出さず、最後に成功した値とその「N分前」だけを出す
 * (何時間も前なら本人が失敗と読む。本人の決定 2026-12-10)。
 *
 * 見た目は本人が確定した洗練版(2026-12-10): カードの枠も区切り線も強調の色も無く、余白だけでサービスを3列に分ける。
 * 窓ごとに「使用率の太い棒」と、その直下に「窓の経過の細い線」を置き、太い棒が細い線より長ければリセットまで持たないペース。
 */
export function UsagePanel({ supabase, onClose }: UsagePanelProps) {
    const { rows, loadFailed, nowMs } = useUsageWindows(supabase);
    const cards = useMemo(() => (rows ? buildUsageCards(rows) : null), [rows]);

    return (
        <OverlayPanel
            label="利用枠"
            onClose={onClose}
            fitContent
            footerNote="細い線 = 窓の経過。太い棒が超えていたら速いペース"
        >
            <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
                {loadFailed ? (
                    <p className="text-sm text-amber-600 dark:text-amber-400">利用枠を読み込めませんでした。</p>
                ) : cards === null ? (
                    <div className="flex justify-center py-8">
                        <LoadingIndicator />
                    </div>
                ) : (
                    <div className="grid grid-cols-1 gap-6 sm:grid-cols-3 sm:gap-12">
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
        // モバイルは縦に積むので、サービスの間だけ細い線で区切る(PC は3列で、余白だけ)。
        <section className="flex flex-col gap-4 border-t border-neutral-300 pt-6 first:border-t-0 first:pt-0 dark:border-neutral-700 sm:border-t-0 sm:pt-0">
            <header className="flex items-baseline justify-between gap-2">
                <h2 className="text-base font-medium text-neutral-900 dark:text-neutral-50">
                    {card.title}
                    {card.plan && (
                        <span className="ml-2 text-sm font-normal text-neutral-700 dark:text-neutral-300">{card.plan}</span>
                    )}
                </h2>
                <span className="shrink-0 text-sm text-neutral-700 dark:text-neutral-300">
                    {card.observedAt ? formatAgo(card.observedAt, nowMs) : '未取得'}
                </span>
            </header>
            <div className="flex flex-col gap-6">
                {card.sections.map((section) => (
                    <div key={section.heading ?? ''} className="flex flex-col gap-2">
                        {section.heading && (
                            <h3 className="text-sm font-medium text-neutral-900 dark:text-neutral-50">{section.heading}</h3>
                        )}
                        <div className="flex flex-col gap-6">
                            {splitByReset(section.windows).map((block) => (
                                <UsageBlock key={block[0].key} block={block} nowMs={nowMs} />
                            ))}
                        </div>
                    </div>
                ))}
            </div>
        </section>
    );
}

/** 同じリセット時刻の窓のまとまり。リセットの文字は、まとまりの最後に1回だけ右寄せで出す(claude の週2つ、cursor の月3つ)。 */
function UsageBlock({ block, nowMs }: { block: UsageWindowView[]; nowMs: number }) {
    const resetsAt = block[0].resetsAt;
    return (
        <div className="flex flex-col gap-1">
            <div className="flex flex-col gap-4">
                {block.map((item) => (
                    <UsageWindow key={item.key} item={item} nowMs={nowMs} />
                ))}
            </div>
            {resetsAt && (
                <div className="flex items-baseline justify-end gap-2 text-sm">
                    <span className="text-neutral-800 dark:text-neutral-200">{formatResetsIn(resetsAt, nowMs)}</span>
                    <span className="text-neutral-700 dark:text-neutral-300">
                        {formatResetsAt(resetsAt, getDefaultTimezone())}
                    </span>
                </div>
            )}
        </div>
    );
}

function UsageWindow({ item, nowMs }: { item: UsageWindowView; nowMs: number }) {
    const shown = Math.round(item.percent);
    const elapsed = elapsedPercent(item.key, item.resetsAt, nowMs);
    return (
        <div className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm text-neutral-800 dark:text-neutral-200">{item.label}</span>
                <span className="text-base font-medium tabular-nums text-neutral-900 dark:text-neutral-50">
                    {shown}
                    <span className="text-sm font-normal text-neutral-700 dark:text-neutral-300">%</span>
                </span>
            </div>
            {/* 棒の幅は任意値クラスが使えないので style(前例: FreeTimeStrip)。区切りも強調の色も無い連続の棒(本人の決定 2026-12-10)。 */}
            <div className="flex flex-col gap-1">
                <div
                    role="progressbar"
                    aria-label={item.label}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.min(100, Math.max(0, shown))}
                    className="h-2 overflow-hidden rounded-sm bg-neutral-300 dark:bg-neutral-700"
                >
                    <div className="h-full bg-neutral-700 dark:bg-neutral-300" style={{ width: `${barPercent(item.percent)}%` }} />
                </div>
                {elapsed !== null && (
                    <div className="h-0.75 overflow-hidden rounded-sm bg-neutral-300 dark:bg-neutral-700" aria-hidden="true">
                        <div className="h-full bg-neutral-500 dark:bg-neutral-400" style={{ width: `${elapsed}%` }} />
                    </div>
                )}
            </div>
        </div>
    );
}
