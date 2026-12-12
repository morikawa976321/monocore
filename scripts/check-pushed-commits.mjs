/**
 * git の pre-push フック(.githooks/pre-push)から呼ぶ。push する各 ref の先端のコミットを、その中身で検査する
 * (npm run check)。落ちたら push を止める。途中のコミットは検査しない(本番に出るのは先端だけで、全部を検査すると
 * push のたびにコミット数ぶん時間がかかる)。
 *
 * 作業ツリーで検査しない理由: このリポジトリは複数のセッションが1つの作業ツリーを共有する。作業ツリーで走らせると、
 * 他セッションの書きかけの変更で落ちたり、コミットし忘れたファイルがあっても通ったりする(push した版は本番の
 * ビルドで落ちる)。そこで一時 worktree にコミットを取り出し、node_modules と scraper/.venv だけ本体のものを
 * ジャンクション(Windows)/シンボリックリンクでつなぐ。git で管理しない supabase/signing_keys.json はコピーする
 * (Windows ではファイルのシンボリックリンクに権限が要る)。これが無いと supabase status が失敗し、DB のテストが
 * 黙って飛ばされる(migration を含む push は必須の指定で落ちる)。
 *
 * 片付けは「リンクを外す → フォルダを消す → git worktree prune」の順。git worktree remove は使わない
 * (リンクの先まで消す実装だと、本体の node_modules を消す)。Node の rmSync はリンクの先をたどらない。
 *
 * migration を含む push では DB のテスト(npm run test:db)を必須にする: ローカル Supabase が止まっていたら落とす。
 */

import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function git(args) {
    const result = spawnSync('git', args, { encoding: 'utf8' })
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} に失敗: ${result.stderr}`)
    return result.stdout
}

const root = git(['rev-parse', '--show-toplevel']).trim()
const isZero = (sha) => /^0+$/.test(sha)

// 標準入力: "<local ref> <local sha> <remote ref> <remote sha>" が push する ref ごとに1行。削除の push は local sha が 0。
const shas = [
    ...new Set(
        readFileSync(0, 'utf8')
            .split('\n')
            .map((line) => line.trim().split(/\s+/))
            .filter((fields) => fields.length === 4 && !isZero(fields[1]))
            .map((fields) => fields[1])
    ),
]

// 子の npm に、フックの実行中に git が入れた GIT_DIR などを渡さない(一時 worktree の外の repo を指してしまう)。
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))

let failed = false
for (const sha of shas) {
    const migrations = git(['log', '--name-only', '--format=', sha, '--not', '--remotes', '--', 'supabase/migrations']).trim()
    const dir = mkdtempSync(join(tmpdir(), 'monocore-check-'))
    const links = []
    try {
        git(['worktree', 'add', '--detach', '--quiet', dir, sha])
        for (const relative of ['node_modules', join('scraper', '.venv')]) {
            if (!existsSync(join(root, relative))) continue
            symlinkSync(join(root, relative), join(dir, relative), 'junction')
            links.push(join(dir, relative))
        }
        // コミット側の config.toml が参照するローカルの署名鍵(docs/mcp.md)。コピーは一時フォルダごと消える。
        const signingKeys = join('supabase', 'signing_keys.json')
        if (existsSync(join(root, signingKeys))) copyFileSync(join(root, signingKeys), join(dir, signingKeys))
        console.log(`\n[pre-push] ${sha.slice(0, 7)} を検査する(npm run check${migrations ? '、migration を含むので DB のテストも必須' : ''})`)
        const result = spawnSync('npm run check', {
            cwd: dir,
            shell: true,
            stdio: ['ignore', 'inherit', 'inherit'],
            env: { ...childEnv, MONOCORE_REQUIRE_DB: migrations ? '1' : '' },
        })
        if (result.status !== 0) {
            failed = true
            console.error(`[pre-push] ${sha.slice(0, 7)} の検査が落ちた。直してからコミットし、push し直す。`)
        }
    } finally {
        for (const link of links) unlinkSync(link)
        rmSync(dir, { recursive: true, force: true })
        spawnSync('git', ['worktree', 'prune'])
    }
}
process.exit(failed ? 1 : 0)
