/**
 * 未ログイン(anon)が public スキーマのどの表・ビューにも権限を持たないことのテスト。ローカル Supabase に対して走る(npm run test:db)。
 *
 * Supabase は新しい表の anon に ALL を自動で付ける(既定の権限)ので、新しい表を足した migration が REVOKE を忘れると、
 * anon の権限が黙って残る。RLS がある間は読み書きされないが、守りが RLS の1層だけになる(2026-12-10 に本番の6表で
 * 見つけた。supabase/migrations/20261210130000_revoke_anon_table_privileges.sql)。
 *
 * 振る舞い(anon で叩いて 42501 を見る)ではなくカタログ(has_table_privilege)で調べる: RLS の WITH CHECK 違反も
 * 42501 を返すので、INSERT の結果では権限の層で止まったのか RLS で止まったのか区別できない。
 *
 * anon に権限を持たせたい表を意図して作るときは、ANON_ALLOWED に表名を足す(理由もコメントに書く)。
 */

import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

// anon に権限を持たせてよい表・ビュー。今は無い。
const ANON_ALLOWED: string[] = []

function supabaseJson(args: string): Record<string, unknown> | null {
    const result = spawnSync(`npx supabase ${args}`, { shell: true, encoding: 'utf8' })
    if (result.status !== 0) return null
    const out = result.stdout
    return JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1))
}

const status = supabaseJson('status -o json')
if (!status && process.env.MONOCORE_REQUIRE_DB === '1') {
    throw new Error('migration を含む push では DB のテストが必須。ローカル Supabase を起動する(npx supabase start)')
}
if (!status) console.warn('[test:db] ローカル Supabase が動いていないので飛ばす(npx supabase start で起動する)')

function query(sql: string): Record<string, unknown>[] {
    const result = supabaseJson(`db query "${sql}"`)
    if (!result || !Array.isArray(result.rows)) throw new Error(`db query に失敗した: ${sql}`)
    return result.rows as Record<string, unknown>[]
}

// 表(r)・パーティション表(p)・外部表(f)・ビュー(v)・マテリアライズドビュー(m)。
const KINDS = "'r','p','f','v','m'"
const ANY_PRIVILEGE = "'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'"

describe.skipIf(!status)('anon の表の権限', () => {
    it('public スキーマの表が見えている(0件だと、下の検査が何も見ずに通ってしまう)', () => {
        const rows = query(`SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN (${KINDS})`)
        expect(Number(rows[0].n)).toBeGreaterThanOrEqual(10)
    })

    it('anon は、public のどの表・ビューにも権限を持たない', () => {
        const rows = query(
            `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN (${KINDS}) ` +
                `AND has_table_privilege('anon', oid, ${ANY_PRIVILEGE}) ORDER BY relname`
        )
        const withPrivilege = rows.map((row) => String(row.relname)).filter((name) => !ANON_ALLOWED.includes(name))
        expect(withPrivilege).toEqual([])
    })
})
