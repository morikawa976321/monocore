import type { CSSProperties } from 'react';
import type { DayAnalysis, SlotKind } from '@/src/lib/schedules/free-time';

const DAY_MINUTES = 24 * 60;

/**
 * 睡眠・非自由・自由の3色。自由が主役なので琥珀色。睡眠は背景（カード・見出し行）に溶けない明るさにする
 * （neutral-200 / dark:800 は背景とほぼ同じで見分けられなかった、2026-10-07 本人指摘）。
 */
const KIND_CLASS: Record<SlotKind, string> = {
    sleep: 'bg-neutral-400 dark:bg-neutral-600',
    busy: 'bg-neutral-600 dark:bg-neutral-400',
    free: 'bg-amber-500/40 dark:bg-amber-500/40',
};

/** 目盛り。1時間ごとに下半分の細い切れ込み、6時間ごとに全高の太い切れ込み（背景色で帯を切る）。 */
const TICKS = Array.from({ length: 23 }, (_, i) => i + 1);

function percent(minutes: number): number {
    return (minutes / DAY_MINUTES) * 100;
}

function span(start: number, end: number): CSSProperties {
    return { left: `${percent(start)}%`, width: `${percent(end) - percent(start)}%` };
}

type FreeTimeStripProps = {
    analysis: DayAnalysis;
    /** 今日だけ渡す。今の時刻に縦線を引く。 */
    nowMinutes?: number;
};

/** 1日（0:00〜24:00）を睡眠・非自由・自由で塗り分けた帯。PC は枠つきの帯、スマホは枠の無い細い帯。 */
export function FreeTimeStrip({ analysis, nowMinutes }: FreeTimeStripProps) {
    return (
        <div
            className="relative h-1.5 sm:h-3 sm:rounded-sm sm:border sm:border-neutral-400 sm:dark:border-neutral-600"
            aria-hidden="true"
        >
            {analysis.runs.map((r) => (
                <div key={r.start} className={`absolute inset-y-0 ${KIND_CLASS[r.kind]}`} style={span(r.start, r.end)} />
            ))}
            {TICKS.map((h) => (
                <div
                    key={h}
                    className={`absolute bottom-0 -translate-x-1/2 bg-neutral-200 dark:bg-neutral-800 ${h % 6 === 0 ? 'top-0 w-0.5' : 'h-1/2 w-px'}`}
                    style={{ left: `${percent(h * 60)}%` }}
                />
            ))}
            {nowMinutes !== undefined && (
                <div
                    className="absolute -inset-y-1 w-0.5 bg-neutral-900 dark:bg-neutral-50"
                    style={{ left: `${percent(nowMinutes)}%` }}
                />
            )}
        </div>
    );
}
