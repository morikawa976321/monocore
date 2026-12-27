// lint ルールが壊れて何も検出しなくなっても、lint は緑のままで気づけない。違反を本当に見つけることを確かめる。
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import plugin, { findMissingDarkPairs, findTailwindViolations } from './eslint-plugin-monocore.mjs';

const count = (text) => findTailwindViolations(text).length;

describe('findTailwindViolations', () => {
    it('許すクラスは通す', () => {
        expect(count('rounded rounded-sm bg-neutral-250 dark:bg-neutral-700/30 text-amber-600 border-red-700 bg-transparent stroke-current')).toBe(0);
        expect(count('text-sm text-base text-lg z-0 z-50 -z-10 animate-spin hover:bg-neutral-300 rounded-full w-8 h-8')).toBe(0);
        expect(count('https://example.com/a-[b] 日本語の文 [link](url) to-do')).toBe(0);
    });

    it.each([
        'w-[123px]', 'rounded-[3px]', 'bg-(--brand)', '[mask-type:alpha]', '[&>svg]:w-4', 'data-[open]:bg-neutral-200',
        'shadow', 'shadow-sm', 'hover:shadow-lg', 'drop-shadow-md',
        'rounded-md', 'rounded-t-lg', 'rounded-none',
        'bg-white', 'text-black', 'dark:text-slate-400', 'ring-blue-500/50', 'border-x-green-300',
        'text-xs', 'text-2xl', 'text-xs/6', 'text-xl/7', 'z-60', 'z-15', 'animate-pulse',
    ])('%s を止める', (token) => {
        expect(count(token)).toBe(1);
    });

    it('rounded-full は縦横が同じ円のときだけ', () => {
        expect(count('rounded-full w-8 h-8')).toBe(0);
        expect(count('rounded-full size-4')).toBe(0);
        expect(count('rounded-full px-4 py-2')).toBe(1);
    });

    it('fixed には z-* が要る(style.position の値の fixed は見ない)', () => {
        expect(count('fixed right-4 bottom-4 flex')).toBe(1);
        expect(count('sm:hidden fixed right-4 bottom-4 z-10 flex')).toBe(0);
        expect(count('table-fixed w-full')).toBe(0);
        expect(count('fixed')).toBe(0);
    });
});

describe('findMissingDarkPairs', () => {
    it('dark: の対があれば通す(variant の順は問わない)', () => {
        expect(findMissingDarkPairs('bg-neutral-200 dark:bg-neutral-800 hover:bg-neutral-300 hover:dark:bg-neutral-700')).toEqual([]);
    });

    it('対が無い色を止める', () => {
        expect(findMissingDarkPairs('bg-neutral-200 text-neutral-900 dark:text-neutral-50')).toHaveLength(1);
        expect(findMissingDarkPairs('hover:bg-neutral-300 dark:bg-neutral-800')).toHaveLength(1);
        expect(findMissingDarkPairs('accent-amber-500')).toHaveLength(1);
    });

    it('dark: の側の transparent・current・inherit も対として数える', () => {
        expect(findMissingDarkPairs('bg-neutral-200 dark:bg-transparent text-neutral-900 dark:text-current')).toEqual([]);
        expect(findMissingDarkPairs('dark:text-sm text-neutral-900')).toHaveLength(1);
    });

    it('両モードで同じと決めた色は対にしなくてよい', () => {
        expect(findMissingDarkPairs('text-neutral-500')).toEqual([]);
        expect(findMissingDarkPairs('fixed inset-0 bg-neutral-950 opacity-50 dark:opacity-75')).toEqual([]);
        expect(findMissingDarkPairs('bg-neutral-950')).toHaveLength(1);
    });
});

const ruleTester = new RuleTester({
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
});

// className 属性と、名前が class で終わる変数・プロパティの中は必ず見る。その外はクラスの並びらしい文字列だけを見る。
ruleTester.run('tailwind-tokens', plugin.rules['tailwind-tokens'], {
    valid: [
        'const label = "shadow cabinet"',
        'const message = "保存に失敗しました"',
        '<th scope="col" />',
        "const columns = 'id, start_at, shadow'",
        'const classify = (x) => x === "shadow cabinet"',
        'const buttonClass = 1; const t = <div title="shadow box" />',
        'const q = sql`select shadow from t`',
        // クラスの形の語が過半でない文字列は見ない(英文のメッセージ、SQL のコメントのハイフン)
        "const message = 'shadow-root not found'",
        'const q = sql`select shadow from events -- fetch latest`',
        // 条件・比較の文字列はクラスにならない
        "const classes = label === 'shadow cabinet' ? 'flex' : 'block'",
        '<div className={label === "shadow cabinet" ? "flex" : "block"} />',
    ],
    invalid: [
        { code: "const base = 'inline-flex rounded-lg text-sm'", errors: 1 },
        { code: '<div className="shadow" />', errors: 1 },
        { code: '<div className={`flex ${x} w-[3px]`} />', errors: 1 },
        { code: "<div className={cn('flex', open && 'shadow-md')} />", errors: 1 },
        // 表に無い 1 語が混ざっても、クラスの形の語が過半なら並び全体を見る(sol の再レビューの指摘)
        { code: "const styles = 'foo shadow-md text-xs/6 bg-neutral-200'", errors: 2 },
        // 名前が class で終わる入れ物に流れる値は、並びの形を問わず見る
        { code: "const classes = 'foo shadow'", errors: 1 },
        { code: "const colorClassNames = { primary: open ? 'foo shadow' : '' }", errors: 1 },
        { code: "el.className = 'foo shadow'", errors: 1 },
        { code: "el['className'] = 'custom_widget shadow'", errors: 1 },
        { code: "const props = { ['className']: 'custom_widget shadow' }", errors: 1 },
        { code: "const { className = 'foo shadow' } = props", errors: 1 },
        { code: "<div className={['block', open && 'foo shadow'].filter(Boolean).join(' ')} />", errors: 1 },
        // タグ付きテンプレートも見る(sol の再レビューの指摘)
        { code: '<div className={String.raw`shadow-md text-xs/6`} />', errors: 2 },
    ],
});

ruleTester.run('tailwind-dark-pairs', plugin.rules['tailwind-dark-pairs'], {
    valid: [
        '<div className={`bg-neutral-200 ${parts.join(" ")} dark:bg-neutral-800`} />',
        "<div className={open ? 'bg-neutral-300 dark:bg-neutral-700' : ''} />",
    ],
    invalid: [
        { code: '<div className={`bg-neutral-200 ${x}`} />', errors: 1 },
        { code: "const classes = 'invert shadow-md text-xs/6 bg-neutral-200'", errors: 1 },
        { code: '<div className={String.raw`bg-neutral-200`} />', errors: 1 },
    ],
});

ruleTester.run('db-access-in-queries', plugin.rules['db-access-in-queries'], {
    valid: ['Array.from(xs)', 'Buffer.from(s)', 'fetchSchedules(supabase, day)', 'supabase.auth.getSession()'],
    invalid: [
        { code: "supabase.from('schedules').select()", errors: 1 },
        { code: "client.rpc('replace_schedules_for_day', {})", errors: 1 },
        { code: "supabase.storage.from('thumbs')", errors: 1 },
    ],
});

ruleTester.run('ui-controls', plugin.rules['ui-controls'], {
    valid: ['<Button />', '<input type="checkbox" />', '<input type="radio" />'],
    invalid: [
        { code: '<button>x</button>', errors: 1 },
        { code: '<textarea />', errors: 1 },
        { code: '<input type="text" />', errors: 1 },
        { code: '<input />', errors: 1 },
    ],
});

ruleTester.run('exported-function-declarations', plugin.rules['exported-function-declarations'], {
    valid: ['export function f() {}', 'export const config = { a: 1 }', 'const g = () => 1; export default function Page() {}'],
    invalid: [
        { code: 'export const f = () => 1', errors: 1 },
        { code: 'export const f = async function () {}', errors: 1 },
        { code: 'export default () => null', errors: 1 },
    ],
});
