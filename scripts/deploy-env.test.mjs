import { describe, expect, it } from 'vitest'
import { findDeployEnvProblems } from './deploy-env.mjs'

const good = { VITE_SUPABASE_URL: 'https://abcdefghij0123456789.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x' }
const jwt = (role) => `h.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.s`

describe('findDeployEnvProblems', () => {
    it('本番の正しい値とローカルの値を通す', () => {
        expect(findDeployEnvProblems(good, { onVercel: true })).toEqual([])
        expect(findDeployEnvProblems({ ...good, VITE_SUPABASE_URL: 'http://127.0.0.1:54521' }, { onVercel: false })).toEqual([])
        expect(findDeployEnvProblems({ ...good, VITE_SUPABASE_PUBLISHABLE_KEY: jwt('anon') }, { onVercel: true })).toEqual([])
    })

    it('ダッシュボードの URL・Vercel でのローカル URL・URL でない値を止める', () => {
        for (const url of ['https://supabase.com/dashboard/project/abc', 'http://127.0.0.1:54521', 'abc', undefined]) {
            expect(findDeployEnvProblems({ ...good, VITE_SUPABASE_URL: url }, { onVercel: true })).toHaveLength(1)
        }
    })

    it('秘密鍵と、無い鍵を止める', () => {
        for (const key of ['sb_secret_x', jwt('service_role'), undefined]) {
            expect(findDeployEnvProblems({ ...good, VITE_SUPABASE_PUBLISHABLE_KEY: key }, { onVercel: false })).toHaveLength(1)
        }
    })

    it('Vercel では開発用のログイン情報を止める', () => {
        const env = { ...good, VITE_DEV_AUTH_EMAIL: 'a@example.test', VITE_DEV_AUTH_PASSWORD: 'x' }
        expect(findDeployEnvProblems(env, { onVercel: true })).toHaveLength(2)
        expect(findDeployEnvProblems(env, { onVercel: false })).toEqual([])
    })
})
