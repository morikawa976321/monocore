import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";
import monocore from "./scripts/eslint-plugin-monocore.mjs";

// アイコンは lucide-react だけ(docs/DEVELOPMENT.md)。名前に icon・fontawesome を含む外部パッケージを止める。
// 相対パスと @/ の自前のファイルは対象外。
const otherIconPackages = {
  regex: "^(?![./]|@/|lucide-react(?:/|$)).*(icon|fontawesome)",
  caseSensitive: false,
  message: "アイコンは lucide-react だけを使う。",
};

const TESTS = ["src/**/*.test.ts", "src/**/*.test.tsx"];

export default defineConfig([
  globalIgnores([
    "dist/**",
    // `supabase start` が生成する作業ディレクトリ。中身は Supabase CLI が置いた
    // ミニファイ済みの edge runtime で、我々のコードではない（lint すると
    // prefer-const 等で150件以上落ちる）。git は supabase/.gitignore で無視済み。
    "supabase/.temp/**",
    // Python の仮想環境(scraper/.venv)など、このアプリのコードではないもの。
    "scraper/**",
    // ほかのセッションの作業コピー(.claude/worktrees/<名前>)。そこのビルド出力(dist)と書きかけのコードを、
    // このチェックアウトの lint が拾って落ちる(2026-12-27: 作業コピーの dist で 2952 件)。
    // 作業コピーは、それぞれの中で lint する。Vitest も同じ範囲を外している(vitest.config.ts)。
    ".claude/**",
  ]),
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    plugins: { monocore },
    // 選択ID変更に伴う詳細リセット・モーダル開閉の pending 同期など、
    // 外部入力に反応して state を揃える effect をこのアプリでは意図的に使う。
    rules: {
      "react-hooks/set-state-in-effect": "off",
    },
  },
  // README-design.md・docs/directory_structure.md の規則のうち機械で判定できるもの(scripts/eslint-plugin-monocore.mjs)。
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: TESTS,
    rules: {
      "monocore/tailwind-tokens": "error",
      "monocore/tailwind-dark-pairs": "error",
      "monocore/exported-function-declarations": "error",
      "@typescript-eslint/no-restricted-imports": ["error", {
        patterns: [
          otherIconPackages,
          {
            group: ["@supabase/supabase-js"],
            allowTypeImports: true,
            message: "Supabase のクライアントは src/lib/supabase/client.ts の createClient から取る(型だけの import はよい)。",
          },
        ],
      }],
    },
  },
  {
    files: ["src/lib/supabase/**/*.{ts,tsx}"],
    ignores: TESTS,
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", { patterns: [otherIconPackages] }],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: [...TESTS, "src/lib/supabase/queries/**"],
    rules: { "monocore/db-access-in-queries": "error" },
  },
  {
    files: ["src/**/*.tsx"],
    ignores: [...TESTS, "src/components/ui/**"],
    rules: { "monocore/ui-controls": "error" },
  },
]);
