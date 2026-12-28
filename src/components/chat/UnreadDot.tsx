/** 未読の印(アンバーの点)。置く側を relative にして、右上に重ねる。読み上げには「未読あり」と出る。 */
export function UnreadDot({ className = '' }: { className?: string }) {
    return (
        <span className={`pointer-events-none absolute h-2 w-2 rounded-full bg-amber-500 dark:bg-amber-500 ${className}`}>
            <span className="sr-only">未読あり</span>
        </span>
    )
}
