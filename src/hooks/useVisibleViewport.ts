import { useEffect, useState } from 'react'

/** ソフトキーボードが出ていると見なす、縮んだ量の目安(px)。アドレスバーの出入りと区別する。 */
const KEYBOARD_MIN_SHRINK = 120

type VisibleViewport = { height: number; offsetTop: number; keyboardOpen: boolean }

function read(): VisibleViewport | null {
    const vv = window.visualViewport
    if (!vv) return null
    return {
        height: vv.height,
        offsetTop: vv.offsetTop,
        keyboardOpen: window.innerHeight - vv.height > KEYBOARD_MIN_SHRINK,
    }
}

/**
 * 実際に見えている範囲(visualViewport)の高さと位置。スマホではソフトキーボードが出ても画面の高さ(100vh)は
 * 変わらないので、下端に置いた入力欄がキーボードの裏に隠れる。見えている範囲に合わせて枠を縮めるために使う
 * (OverlayPanel と同じ考え方)。visualViewport が無い環境では null。
 */
export function useVisibleViewport(): VisibleViewport | null {
    const [box, setBox] = useState<VisibleViewport | null>(null)

    useEffect(() => {
        const update = () => setBox(read())
        update()
        const vv = window.visualViewport
        vv?.addEventListener('resize', update)
        vv?.addEventListener('scroll', update)
        window.addEventListener('resize', update)
        return () => {
            vv?.removeEventListener('resize', update)
            vv?.removeEventListener('scroll', update)
            window.removeEventListener('resize', update)
        }
    }, [])

    return box
}
