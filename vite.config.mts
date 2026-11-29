import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { findDeployEnvProblems } from './scripts/deploy-env.mjs'

export default defineConfig(({ command, mode }) => {
    if (command === 'build') {
        // 公開の JS に埋め込む値の取り違えを、ビルドの時点で止める(理由は scripts/deploy-env.mjs)。
        // Vercel の環境変数は process.env に入る。loadEnv は .env* と process.env の VITE_* を合わせて返す。
        const problems = findDeployEnvProblems(loadEnv(mode, process.cwd(), 'VITE_'), { onVercel: process.env.VERCEL === '1' })
        if (problems.length > 0) throw new Error(`環境変数の問題:\n- ${problems.join('\n- ')}`)
    }
    return {
        plugins: [react(), tailwindcss()],
        // tsconfig の paths("@/*" → ルート)と同じ。vitest.config.ts にも同じものを置いている。
        resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
        // 開発サーバーは今までどおり 3000(.claude/launch.json と docs がこの番号を前提にしている)。
        server: { port: 3000, strictPort: true },
    }
})
