/**
 * git の pre-commit フック(.githooks/pre-commit)から呼ぶ。コミットする内容(インデックスにある版)を ESLint にかける。
 *
 * 作業ツリーのファイルを lint しない理由: 一部だけ stage したとき、作業ツリーとコミットする中身が食い違う
 * (作業ツリーだけ直した違反がそのままコミットされる/stage していない違反で正しいコミットが止まる)。
 * git show :<path> はフック中の GIT_INDEX_FILE を見るので、git commit -- <paths> の一時インデックスでも正しい版を読む。
 * 作業ツリー全体ではなくコミットするファイルだけなので、他セッションの書きかけも巻き込まない。
 */

import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { ESLint } from 'eslint'

function git(args) {
    const result = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} に失敗: ${result.stderr}`)
    return result.stdout
}

const root = git(['rev-parse', '--show-toplevel']).trim()
const files = git(['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'])
    .split('\0')
    .filter((path) => /\.(ts|tsx|mts|mjs|js)$/.test(path))

if (files.length > 0) {
    const eslint = new ESLint({ cwd: root })
    const results = []
    for (const path of files) {
        results.push(...(await eslint.lintText(git(['show', `:${path}`]), { filePath: resolve(root, path), warnIgnored: false })))
    }
    const formatter = await eslint.loadFormatter('stylish')
    const output = await formatter.format(results)
    if (output) console.error(output)
    if (results.some((result) => result.errorCount > 0)) {
        console.error('[pre-commit] lint が落ちた。原因を直してから stage し直す(検査を飛ばさない。AGENTS.md「Checks」)。')
        process.exit(1)
    }
}
