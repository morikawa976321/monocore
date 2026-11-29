import { fileURLToPath } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'

// ローカル Supabase に対して走らせるテスト(*.db.test.ts)だけ。npm run test:db。
// 通常の npm test(vitest.config.ts)からは外している(Docker とローカル Supabase が要るため)。
// vitest.config.ts を mergeConfig しないのは、exclude の配列がつながって *.db.test.ts まで外れるため。
export default defineConfig({
    envDir: false,
    resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
    test: {
        globals: true,
        environment: 'node',
        include: ['**/*.db.test.ts'],
        exclude: [...configDefaults.exclude, '.claude/**'],
        testTimeout: 120_000,
        hookTimeout: 120_000,
    },
})
