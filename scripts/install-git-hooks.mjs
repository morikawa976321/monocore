/**
 * npm install の prepare から呼ぶ。git の作業ツリーの中でだけ、git のフックの置き場所を .githooks に向ける
 * (clone し直しても、npm install するだけで検査のフックが効くように)。Vercel のビルドと git の外では何もしない。
 */
import { spawnSync } from 'node:child_process'

const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' })
if (process.env.VERCEL !== '1' && inside.status === 0 && inside.stdout.trim() === 'true') {
    spawnSync('git', ['config', 'core.hooksPath', '.githooks'], { stdio: 'inherit' })
}
