/**
 * monocore 独自の lint ルール(2026-11-30)。
 *
 * AGENTS.md と README-design.md に文章で書いていた規則のうち、機械で判定できるものをここへ移した。
 * 文章の規則は読み落とされ、コメントで「ここは例外」と書けば破れてしまうが、lint は破れない。
 * 規則の中身(許す色・角丸・z-index の段など)の正はこのファイルで、README-design.md は理由と使い分けを持つ。
 * 規則を変えるときはここを直し、README-design.md の該当節の記述も合わせる。
 */

// ---------------------------------------------------------------------------
// Tailwind のクラス
// ---------------------------------------------------------------------------

// Tailwind の色の名前(v4 の既定パレット)。ここに無い語(transparent・current・inherit・sm など)は色として扱わない。
const PALETTE = new Set([
    'slate', 'gray', 'zinc', 'neutral', 'stone', 'mauve', 'olive', 'mist', 'taupe',
    'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan',
    'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose', 'white', 'black',
]);
// README-design §3: neutral・amber・red(と transparent)だけ。
const ALLOWED_HUES = new Set(['neutral', 'amber', 'red']);
const COLOR_UTILITY =
    /^(bg|text|border(?:-[xytrblse])?|ring(?:-offset)?|outline|decoration|divide|placeholder|accent|caret|fill|stroke|from|via|to|inset-ring)-([a-z]+)(?:-\d+)?(?:\/\d+)?$/;
// README-design §9 の固定スケール。
const ALLOWED_Z = new Set(['0', '10', '20', '30', '40', '50', 'auto']);
// README-design §4: text-sm・text-base・text-lg だけ。text-xs/6 のように行の高さを添えた形も同じ。
const BANNED_TEXT_SIZE = /^text-(xs|xl|[2-9]xl)(\/\S+)?$/;
// README-design §2-3: 影は一切使わない(box-shadow・drop-shadow・inset-shadow・text-shadow)。
const SHADOW = /^(drop-|inset-|text-)?shadow(-|$)/;
// README-design §6: rounded・rounded-sm だけ。rounded-full は円(縦横が同じ大きさ)のときだけ。
const ROUNDED = /^rounded(?:-(t|r|b|l|tl|tr|br|bl|s|e|ss|se|es|ee))?(?:-(.+))?$/;
// README-design §10-6: 装飾のアニメーションは使わない。animate-spin は読み込み中の表示(LoadingIndicator)なので許す。
const ALLOWED_ANIMATE = new Set(['spin', 'none']);
// 任意値: w-[12px]、bg-(--x)、[mask-type:alpha]。
const ARBITRARY_VALUE = /^[a-z][a-z0-9-]*-(\[.+\]|\(.+\))$|^\[[a-z-]+:.+\]$/;

/** 'dark:hover:bg-x' → { variants: ['dark', 'hover'], utility: 'bg-x' }。[] の中の ':' では切らない。 */
function splitVariants(token) {
    const parts = [];
    let depth = 0;
    let current = '';
    for (const ch of token) {
        if (ch === '[' || ch === '(') depth += 1;
        if (ch === ']' || ch === ')') depth -= 1;
        if (ch === ':' && depth === 0) {
            parts.push(current);
            current = '';
        } else {
            current += ch;
        }
    }
    const utility = current.replace(/^!|!$/g, '').replace(/^-/, '');
    return { variants: parts, utility };
}

function isCircle(tokens) {
    const utilities = tokens.map((token) => splitVariants(token).utility);
    if (utilities.some((u) => /^size-/.test(u))) return true;
    const widths = new Set(utilities.filter((u) => /^w-/.test(u)).map((u) => u.slice(2)));
    return utilities.some((u) => /^h-/.test(u) && widths.has(u.slice(2)));
}

/** 1つの文字列の中のクラスを調べ、違反の説明を返す。 */
export function findTailwindViolations(text) {
    const tokens = text.split(/\s+/).filter(Boolean);
    const problems = [];
    for (const token of tokens) {
        const { variants, utility } = splitVariants(token);
        if (!/^[a-z[]/.test(utility)) continue;
        if (variants.some((v) => v.startsWith('[') || /-[[(]/.test(v)) || ARBITRARY_VALUE.test(utility)) {
            problems.push(`${token}: 任意値は使わない。Tailwind の標準のクラスにする(README-design §2-1)`);
            continue;
        }
        if (SHADOW.test(utility)) {
            problems.push(`${token}: 影は使わない。階層は枠線と背景の明暗で表す(README-design §2-3)`);
            continue;
        }
        const rounded = ROUNDED.exec(utility);
        if (rounded) {
            const size = rounded[2];
            if (size === 'full' ? !isCircle(tokens) : size !== undefined && size !== 'sm') {
                problems.push(
                    `${token}: 角丸は rounded か rounded-sm だけ。rounded-full は縦横が同じ円のときだけ(README-design §6)`
                );
            }
            continue;
        }
        const color = COLOR_UTILITY.exec(utility);
        if (color && PALETTE.has(color[2]) && !ALLOWED_HUES.has(color[2])) {
            problems.push(`${token}: 色は neutral・amber・red・transparent だけ(README-design §3)`);
            continue;
        }
        if (BANNED_TEXT_SIZE.test(utility)) {
            problems.push(`${token}: 文字の大きさは text-sm・text-base・text-lg だけ(README-design §4)`);
            continue;
        }
        const z = /^z-(.+)$/.exec(utility);
        if (z && !ALLOWED_Z.has(z[1])) {
            problems.push(`${token}: z-index は z-0〜z-50 の10刻みの固定の段だけ。足さずに段の割り当てを見直す(README-design §9)`);
            continue;
        }
        const animate = /^animate-(.+)$/.exec(utility);
        if (animate && !ALLOWED_ANIMATE.has(animate[1])) {
            problems.push(`${token}: 装飾のアニメーションは使わない(README-design §10-6)`);
        }
    }
    return problems;
}

// dark: の側でだけ色として数える値(例 bg-neutral-200 dark:bg-transparent は両モードを指定している)。
const DARK_SIDE_VALUES = new Set(['transparent', 'current', 'inherit']);

// 色の種類(bg・text・border…)。dark: の対を探すときの単位。
function colorKind(utility, { darkSide }) {
    const color = COLOR_UTILITY.exec(utility);
    if (!color) return null;
    return ALLOWED_HUES.has(color[2]) || (darkSide && DARK_SIDE_VALUES.has(color[2])) ? color[1] : null;
}

/**
 * README-design §10-5(dark: の指定漏れ): 同じ文字列の中で、明るい側の色(例 hover:bg-neutral-300)に
 * 対応する dark: の色(dark:hover:bg-…)が無いものを返す。
 * 両モードで同じ色を使うと決めているものは対にしなくてよい:
 * - neutral-500(README-design §3 の Disabled。ライトもダークも text-neutral-500)
 * - 画面を覆う暗転の幕(inset-0 と bg-neutral-950。濃さは opacity と dark:opacity で変える)
 */
function isSameInBothModes(utility, tokens) {
    if (/-neutral-500(\/\d+)?$/.test(utility)) return true;
    return /^bg-neutral-950(\/\d+)?$/.test(utility) && tokens.some((t) => t.utility === 'inset-0');
}

export function findMissingDarkPairs(text) {
    const tokens = text.split(/\s+/).filter(Boolean).map((token) => ({ token, ...splitVariants(token) }));
    const darkKeys = new Set();
    for (const { variants, utility } of tokens) {
        const kind = colorKind(utility, { darkSide: true });
        if (kind && variants.includes('dark')) {
            darkKeys.add(`${variants.filter((v) => v !== 'dark').sort().join(':')}|${kind}`);
        }
    }
    const problems = [];
    for (const { token, variants, utility } of tokens) {
        const kind = colorKind(utility, { darkSide: false });
        if (!kind || variants.includes('dark') || isSameInBothModes(utility, tokens)) continue;
        if (!darkKeys.has(`${[...variants].sort().join(':')}|${kind}`)) {
            problems.push(`${token}: 対応する dark: の色が同じ文字列に無い(README-design §10-5)`);
        }
    }
    return problems;
}

// ハイフンも ':' も無いのに 1 語でクラスになる Tailwind のユーティリティ。
const SINGLE_WORD_UTILITIES = new Set([
    'flex', 'grid', 'block', 'inline', 'hidden', 'contents', 'table', 'relative', 'absolute', 'fixed', 'sticky',
    'static', 'rounded', 'border', 'shadow', 'underline', 'overline', 'truncate', 'italic', 'uppercase', 'lowercase',
    'capitalize', 'grow', 'shrink', 'group', 'peer', 'container', 'isolate', 'invisible', 'visible', 'collapse',
    'outline', 'ring', 'transform', 'transition', 'filter', 'blur', 'antialiased', 'ordinal', 'resize', 'grayscale',
]);

/**
 * className の外の文字列(Button.tsx の colorClassNames のような定数)は、全部の語がクラスらしいときだけ
 * クラスの並びとして扱う。表示の文言(例 "shadow cabinet"、日本語の文)を誤って止めないため。
 */
export function looksLikeClassList(text) {
    const tokens = text.split(/\s+/).filter(Boolean);
    return tokens.length > 0 && tokens.every((token) => {
        if (!/^[\x21-\x7e]+$/.test(token)) return false;
        const { variants, utility } = splitVariants(token);
        return variants.length > 0 || /[-[(]/.test(utility) || SINGLE_WORD_UTILITIES.has(utility);
    });
}

function inClassNameAttribute(context, node) {
    return context.sourceCode.getAncestors(node).some(
        (ancestor) => ancestor.type === 'JSXAttribute' && ['className', 'class'].includes(ancestor.name.name)
    );
}

function eachString(context, check) {
    const report = (node, text) => {
        if (!inClassNameAttribute(context, node) && !looksLikeClassList(text)) return;
        for (const message of check(text)) context.report({ node, message });
    };
    return {
        Literal(node) {
            if (typeof node.value !== 'string') return;
            const parent = node.parent;
            if (parent && (parent.type === 'ImportDeclaration' || parent.type === 'ExportAllDeclaration'
                || parent.type === 'ExportNamedDeclaration' || parent.type === 'ImportExpression')) return;
            report(node, node.value);
        },
        // `bg-neutral-200 ${x} dark:bg-neutral-800` は 1 つのクラスの並びなので、断片をつないで見る
        // (断片ごとに見ると dark: の対が別の断片にあって誤って止める)。
        TemplateLiteral(node) {
            if (node.parent?.type === 'TaggedTemplateExpression') return;
            report(node, node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join(' '));
        },
    };
}

const tailwindTokens = {
    meta: { type: 'problem', schema: [] },
    create: (context) => eachString(context, findTailwindViolations),
};

const tailwindDarkPairs = {
    meta: { type: 'problem', schema: [] },
    create: (context) => eachString(context, findMissingDarkPairs),
};

// ---------------------------------------------------------------------------
// DB アクセスの置き場所(AGENTS.md: all DB access in lib/supabase/queries/)
// ---------------------------------------------------------------------------

// client.from(...)・client.rpc(...)・client.schema(...)・client.storage.from(...)。
// Array.from・Buffer.from のように大文字で始まるものは Supabase のクライアントではないので除く。
const dbAccessInQueries = {
    meta: { type: 'problem', schema: [] },
    create(context) {
        return {
            CallExpression(node) {
                const callee = node.callee;
                if (callee.type !== 'MemberExpression' || callee.property.type !== 'Identifier') return;
                const name = callee.property.name;
                const object = callee.object;
                const isDbCall =
                    name === 'rpc' || name === 'schema'
                    || (name === 'from' && !(object.type === 'Identifier' && /^[A-Z]/.test(object.name)));
                if (isDbCall) {
                    context.report({
                        node,
                        message: `.${name}() による DB アクセスは src/lib/supabase/queries/ の関数に置き、ここからはその関数を呼ぶ`,
                    });
                }
            },
        };
    },
};

// ---------------------------------------------------------------------------
// 標準の操作部品(README-design §8)
// ---------------------------------------------------------------------------

// <input type="checkbox|radio"> は Input(文字の入力欄)の守備範囲ではないので許す。
const uiControls = {
    meta: { type: 'problem', schema: [] },
    create(context) {
        return {
            JSXOpeningElement(node) {
                if (node.name.type !== 'JSXIdentifier') return;
                const tag = node.name.name;
                if (tag === 'button') {
                    context.report({ node, message: '<button> を手書きしない。src/components/ui/Button を使い、表現できない形は Button に color / size を足す(README-design §8)' });
                } else if (tag === 'textarea') {
                    context.report({ node, message: '<textarea> を手書きしない。src/components/ui/Textarea を使い、表現できない形は variant を足す(README-design §8)' });
                } else if (tag === 'input') {
                    const type = node.attributes.find((a) => a.type === 'JSXAttribute' && a.name.name === 'type');
                    const value = type?.value?.type === 'Literal' ? type.value.value : undefined;
                    if (value !== 'checkbox' && value !== 'radio') {
                        context.report({ node, message: '<input> を手書きしない。src/components/ui/Input を使い、表現できない形は variant を足す(README-design §8)' });
                    }
                }
            },
        };
    },
};

// ---------------------------------------------------------------------------
// export する関数は function で書く(AGENTS.md: Exports)
// ---------------------------------------------------------------------------

const exportedFunctionDeclarations = {
    meta: { type: 'suggestion', schema: [] },
    create(context) {
        const isFunction = (node) => node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression';
        return {
            'ExportNamedDeclaration > VariableDeclaration > VariableDeclarator'(node) {
                if (isFunction(node.init)) {
                    context.report({ node, message: 'export する関数とコンポーネントは `export function 名前() {}` で書く(定数は export const のまま)' });
                }
            },
            ExportDefaultDeclaration(node) {
                if (node.declaration.type === 'ArrowFunctionExpression') {
                    context.report({ node, message: 'export する関数とコンポーネントは `export default function 名前() {}` で書く' });
                }
            },
        };
    },
};

export default {
    meta: { name: 'eslint-plugin-monocore' },
    rules: {
        'tailwind-tokens': tailwindTokens,
        'tailwind-dark-pairs': tailwindDarkPairs,
        'db-access-in-queries': dbAccessInQueries,
        'ui-controls': uiControls,
        'exported-function-declarations': exportedFunctionDeclarations,
    },
};
