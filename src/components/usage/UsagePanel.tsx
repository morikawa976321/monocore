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
 * 見た目は本人が試作3案から確定した形(2026-12-13): サービスごとの枠を縦1列に並べ(3列は小さくて見づらかった)、窓を
 * 「名前・棒・使用率・残り時間」の1行にする。棒の上の縦線が窓の経過(今の位置)で、塗りが線を超えていたら
 * リセットまで持たないペース。超過を色や文では示さない(本人: 「色なしで実装して」)。
 * 640px 未満も1行のまま、文字を本文の標準(14px)・棒を半分の太さにし、枠の外の余白を詰めて一画面に収める
 * (本人が選んだ案 2026-12-13。デスクトップは変えない・2列にはしない)。
 */
export function UsagePanel({ supabase, onClose }: UsagePanelProps) {
    const { rows, loadFailed, nowMs } = useUsageWindows(supabase);
    const cards = useMemo(() => (rows ? buildUsageCards(rows) : null), [rows]);

    return (
        <OverlayPanel label="利用枠" onClose={onClose} fitContent>
            <div className="min-h-0 flex-1 overflow-y-auto p-2 sm:p-6">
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
                <h2 className="text-base sm:text-lg font-medium text-neutral-900 dark:text-neutral-50">
                    {card.title}
                    {card.plan && (
                        <span className="ml-2 text-sm sm:text-base font-normal text-neutral-700 dark:text-neutral-300">{card.plan}</span>
                    )}
                </h2>
                <span className="shrink-0 text-sm sm:text-base text-neutral-700 dark:text-neutral-300">
                    {card.observedAt ? formatAgo(card.observedAt, nowMs) : '未取得'}
                </span>
            </header>
            {card.sections.map((section) => (
                // agy のモデル群どうしは細い線で分ける。
                <div
                    key={section.heading ?? ''}
                    className="flex flex-col gap-4 border-t border-neutral-300 pt-4 sm:pt-6 first-of-type:border-t-0 first-of-type:pt-0 dark:border-neutral-700"
                >
                    {section.heading && (
                        <h3 className="text-sm sm:text-base font-medium text-neutral-700 dark:text-neutral-300">{section.heading}</h3>
                    )}
                    <div className="flex flex-col gap-6">
                        {splitByReset(section.windows).map((block) => (
                            <UsageBlock key={block[0].key} block={block} nowMs={nowMs} />
                        ))}
                    </div>
                </div>
            ))}
        </section>
    );
}

/** 同じリセット時刻の窓のまとまり。行の間隔を他より狭くして縦線をそろえ、残り時間は先頭の行にだけ出す(claude の週、cursor の月)。 */
function UsageBlock({ block, nowMs }: { block: UsageWindowView[]; nowMs: number }) {
    const resetsAt = block[0].resetsAt;
    return (
        <div className="flex flex-col gap-4">
            {block.map((item, index) => (
                <UsageWindow
                    key={item.key}
                    item={item}
                    nowMs={nowMs}
                    remaining={index === 0 && resetsAt ? formatResetsIn(resetsAt, nowMs) : ''}
                />
            ))}
        </div>
    );
}

type UsageWindowProps = {
    item: UsageWindowView;
    nowMs: number;
    remaining: string;
};

function UsageWindow({ item, nowMs, remaining }: UsageWindowProps) {
    const shown = shownPercent(item.percent);
    const elapsed = elapsedPercent(item.key, item.resetsAt, nowMs);
    return (
        // 狭い画面でも1行。列の幅は固定して、行どうしで棒の端と縦線の位置がそろうようにする。
        <div className="flex items-center gap-x-2 text-sm tabular-nums sm:gap-x-4 sm:text-base">
            <span
                className={`min-w-12 shrink-0 ${item.breakdown ? 'text-neutral-700 dark:text-neutral-300' : 'font-medium text-neutral-900 dark:text-neutral-50'}`}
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
                className="relative h-4 min-w-0 flex-1 sm:h-6"
            >
                <div className="absolute inset-x-0 top-1 h-2 sm:h-4 overflow-hidden rounded-sm bg-neutral-300 dark:bg-neutral-700">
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
            <span className="w-10 shrink-0 text-right font-medium text-neutral-900 dark:text-neutral-50 sm:w-12">{shown}%</span>
            <span className="w-14 shrink-0 text-right sm:w-16 text-neutral-700 dark:text-neutral-300">{remaining}</span>
        </div>
    );
}
