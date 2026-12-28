# Design System & Coding Guidelines for AI Agent

本ドキュメントは、当プロジェクトにおけるフロントエンド開発（UI/UX）の**単一の正**（source of truth）である。
`CLAUDE.md` はエージェントの作業ルールだけを持ち、デザイン詳細はここにある。
AIコーディングエージェントは、本ガイドラインに記載されたTailwind CSSの標準クラス**のみ**を使用してUIを構築すること。

## 1. デザインテーマ
- **「シンプルと洗練 (Material Design 3ベース)」「プロフェッショナルなツール」**
- 親しみやすいやわらかさ・過度な装飾を排し、高い情報密度と機能美を追求する。

## 2. 制約と基本方針
1. **Tailwind標準クラスのみを使用**: 独自クラスや、任意の値（例: `w-[123px]`、`rounded-[3px]`）は使用禁止。
2. **大きな面に極端な白と黒を使わない**（2026-10-24改訂。本人の指針: design-system の `worldview.md`「大きな面の明るさ」）: 背景・パネル・カードなど面積を大きく占める場所には、`white`・`black` と、それに近い `neutral-50`・`neutral-100`・`neutral-950` を使わない。目安は灰の値（0〜255）で 20〜224 で、守る線ではなく参考値。文字・線・小さな印など面積の小さい場所には当てない（本文の `dark:text-neutral-50` などはそのまま使う）。`white`・`black` クラス自体は引き続き使わない（§10）。
3. **影（Shadow）の完全撤廃**: `shadow-*` クラスは一切使用しない。階層（Elevation）は、**ボーダー（`border`）と背景色の明暗（Light/Dark）のみ**で表現する。
4. **角丸（Border Radius）の最小化**: プロフェッショナルな硬質感を出すため、過度な角丸は禁止。
5. **過度なアニメーションの禁止**: 装飾目的のアニメーション（`animate-bounce`など）は禁止。ボタンのHoverやFocus、操作のフィードバックといった実用目的のみに限定する。
6. **スタイルの共通化（DRY原則）**: アプリ全体の背景色、基本テキスト色、および基本フォントサイズ（`text-sm sm:text-base`）などは各ページに重複して記述せず、必ず親のルートレイアウト (`index.html` の `<body>`) で一括指定し継承させること。各ページでは上書きが必要な要素にのみクラスを指定する（常時 `text-sm` に固定する注釈・枠付きコントロール、`Button`/`Input`/`Textarea` が内包する `text-sm` をデスクトップで `base` に上げるための `sm:text-base` など）。

### 2.1 コントラスト制約（可読性最優先）
- **基本原則**: 装飾やトーン統一より、まず可読性を優先する。本文・操作ラベル・フォーム値は背景に対して十分な明度差を確保すること。
- **テキストの使い分け制約**:
  - `text-neutral-900` / `dark:text-neutral-50`: 見出し、本文、ボタン主要ラベルなど常時読ませる情報。
  - `text-neutral-800` / `dark:text-neutral-200`: 補助テキストだが読解が必要な情報（説明文、サブ情報、非主ボタンラベル）。
  - `text-neutral-700` / `dark:text-neutral-300`: 補足情報やメタ情報に限定し、長文・主要操作ラベルには使わない。
  - `text-neutral-500` は無効状態やプレースホルダーなど、非アクティブ情報に限定する。
- **操作要素の制約**:
  - クリック可能要素（`button`, `a`, メニュー項目）は、未操作時でも背景または境界と識別できること。
  - Active/Selected状態は、通常状態より明確に1段以上コントラストを上げること（背景・文字・枠線のいずれか、推奨は複合）。

## 3. カラーパレット（Light / Dark）
使用できる色は以下の**ニュートラル（Neutral）系、アクセントのアンバー（Amber）、破壊操作のアクセントのレッド（Red）、および透明（transparent）のみ**とする（※Redはキャンセル確認や致命的なエラーにのみ使用を許可する）。独自の色相の追加は禁止（neutral の中間の段は下記「背景」の条件でだけ足してよい）。
常に `dark:` バリアントを併記し、ダークモードに対応させること。

- **背景 (Background / Surface)** — §2-2 に合わせて2026-10-24に改訂。ページとパネルの明るさの差は、旧値（ページ100・パネル50 / Dark: 950・900）より少し大きい程度に抑える（本人指定）
  - App Background: `bg-neutral-250` / Dark: `bg-neutral-900`
  - Base Surface (Card/Menu/Panel/Header/Input): `bg-neutral-200` / Dark: `bg-neutral-800`
  - Sub Surface (Hovered/Selected、レポート本文のコード・表の見出しセル): `bg-neutral-300` / Dark: `bg-neutral-700`
  - パネル内の見出し帯（カードの header）: `bg-neutral-200`（パネルと同色）/ Dark: `bg-neutral-700/30`
  - パネル内で編集中の行（Finance の表の入力行）: `bg-neutral-250` / Dark: `bg-neutral-700/30`
  - `neutral-250` は Tailwind に無い段で、`src/app/globals.css` の `@theme` に `oklch(90% 0 none)` として定義している。200（灰229）と300（灰212）の間に段が無く、標準の段だけではページとパネルの差を小さくできないため。**独自に足してよいのは、§2-2 の目安に収めるための neutral の中間の段だけ**で、いまは250の1つ

- **ボーダー (Border)** — **状態ではなく役割で選ぶ**（2026-08-09に実装の実態へ合わせて改訂。旧規定は Default=200/800 / Focus·Active=400/600 という状態の軸だけを持っており、実装が使っている役割の軸を記述していなかった）
  - **囲みの外枠** (Card / Section / Panel — 単独で立つ箱の外周): `border-neutral-400` / Dark: `border-neutral-600`
  - **内部の区切り線** (header の下線・footer の上線・ドロワーやサイドバーの縁・テーブル罫線・`hr`・`h2` の下線): `border-neutral-300` / Dark: `border-neutral-700`
  - **オーバーレイの小箱** (暗転した背景の上に浮く「同期中…」等): `border-neutral-300` / Dark: `border-neutral-700`。背景が暗転しているぶん枠は弱くてよい
  - **Focus/Active**: `focus:border-neutral-400` / Dark: `focus:border-neutral-600`（入力欄など、平常時が300/700のものに当てる）
  - **チャットの発言の囲み**（線だけで、面は塗らない。本人指定 2026-12-27）: 本人の発言は `border-amber-500` / Dark: `border-amber-400`、返事は `border-neutral-400` / Dark: `border-neutral-300`。暗い画面の返事だけ、囲みの外枠より明るい
  - ボタンはこの表に含めない。**ボタンは必ず `components/ui/Button` を使う**（§8）。単独で立つ操作要素（FAB・全幅トグル等）も `<button>` である限り Button の `color`（primary / secondary / danger / ghost / link）で表現し、「囲みの外枠」トークンは Card / Section / Panel のような非操作コンテナ専用とする

- **テキスト (Text)**
  - Primary: `text-neutral-900` / Dark: `text-neutral-50`
  - Secondary: `text-neutral-800` / Dark: `text-neutral-200`
  - Tertiary (Meta only): `text-neutral-700` / Dark: `text-neutral-300`
  - Disabled: `text-neutral-500` / Dark: `text-neutral-500`

- **アクセント (Accent: Amber)**
  - 用途: 主要なアクション（Primary Buttonの背景）、注意を引くバッジ、アクティブなタブインジケーターなど、直感的にユーザを導く重要な箇所のみに限定し、面積を小さく抑える。
  - 背景色 (Button / Badge etc.):
    - Light: `bg-amber-500` (Hover: `bg-amber-600`)
    - Dark: `bg-amber-500` (Hover: `bg-amber-400`) - ダークモードではHover時に少し明るくする
    - 未読の印（メニューの Chat に付ける 8px の丸。`components/chat/UnreadDot`）も、この色
  - テキスト / アイコン:
    - Light: `text-amber-600`
    - Dark: `text-amber-400`
  - ボーダー / フォーカスリング:
    - Light: `border-amber-500` / `ring-amber-500`
    - Dark: `border-amber-400` / `ring-amber-400`

## 4. タイポグラフィと情報密度
情報密度を高く保つため、フォントサイズとウェイトは以下に限定する。

- **フォントサイズ**
  - Text Sm (注釈/バッジ/補助的テキスト): `text-sm`
  - Text Base (標準/大部分のテキスト): `text-base` （UI全体の基本サイズ）
  - Text Lg (主要見出し/強調要素): `text-lg`
- **制約**: 上記3つのクラス以外（`text-xs`, `text-xl` 等）の使用、および `text-[13px]` のような数値による直接指定は一切禁止する。

- **フォントウェイト**
  - 標準: `font-normal`
  - 強調・見出し・アクション: `font-medium` （太すぎる `font-bold` などは極力避ける）

## 5. 余白（Spacing & Layout）
全体的な統一感を出すため、使用する余白クラス（p, m, gap 等）を以下に限定する。

- **Micro**: `1` (4px), `2` (8px) - アイコンとテキストの間、極小の隙間
- **Small**: `4` (16px) - コンポーネント内の主要なパディング、要素間の基本ギャップ
- **Medium**: `6` (24px) - コンテナ内のセクション間の余白
- **Large**: `12` (48px) - ページレベルの大きなセクション間の余白

## 6. 角丸（Border Radius）
- 全要素 `rounded-sm` (2px) または `rounded` (4px) のいずれかに統一する。
- `rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-full` は**使用禁止**（例外として、完全な円形アイコンやアバターが必要な場合のみ `rounded-full` を許可する）。

## 7. トランジションとアニメーション
実用的なフィードバックのみに絞る。
- **標準トランジション**: `transition-colors duration-150 ease-in-out` （`transition-all` は意図しないサイズ変更等のアニメーションを防ぐため推奨しない）
- **インタラクション**: `hover:bg-*`, `active:bg-*` により状態を表現する。
- **フォーカス時の表現**: `focus-visible:ring-1 focus-visible:ring-neutral-900 dark:focus-visible:ring-neutral-50 focus-visible:outline-none` で明瞭な枠線のみを表示させ、影（box-shadowとしてのringの多用）は使わない。

## 8. コンポーネント実装の制約（Agent向けテンプレート）
AIエージェントは、以下のクラスの組み合わせルールにのみ従ってUIコンポーネントを実装せよ。

- **ボタン（Primary / Secondary / Danger / Ghost / Link）** — **クラスを手書きしない。必ず `components/ui/Button` を使う**（2026-08-09改訂、2026-08-11に `surface` / `sm` / `bar` を削減）。
  - 見た目の**正は `Button.tsx` の実装**であり、このファイルはクラス列を持たない。以前はここに3種のクラス列を書いていたが、実装と全項目（枠幅・枠色・背景）で食い違ったまま誰も気づかなかったため、二重管理をやめた。
  - `color` の使い分け: `primary`=その画面の主操作（amber） / `secondary`=それ以外の通常操作（枠あり。FAB・全幅トグルなど単独で立つ操作も含む） / `danger`=破壊的操作 / `ghost`=枠なし・hover背景のみ（アイコンのみのゴーストボタン・ナビ行など、常時は枠を出したくない操作） / `link`=下線のみのテキストリンク（フォーム内の補助操作など）。
  - `size` の使い分け: `md`=通常ボタン（アイコン＋ラベル可） / `icon`=アイコンのみの正方形32px / `compact`=高さ32pxのアイコン＋短いラベル（見出し行やモーダルの下端の「戻す」） / `fab`=アイコンのみの正方形48px / `nav`=全幅・左寄せのナビ行および開閉バー（アイコン＋ラベル、間隔やレスポンシブ拡張は呼び出し側で足す） / `link`=テキストリンク（下線付き）。
  - **`ref` はforwardされる**（React 19のref-as-prop）。フォーカス復帰など、呼び出し側でDOM参照が要る箇所で使える。
  - Buttonが表現できない形が必要なら、**手書きせずButtonに `color` / `size` のバリアントを足す**。
- **Surface / Card / Panel**
  - Light: `bg-neutral-200 border border-neutral-400`
  - Dark: `dark:bg-neutral-800 dark:border-neutral-600`
  - 共通: `rounded p-4` または `p-6`
  - （2026-08-09改訂。上の「ボーダー」の**囲みの外枠**に揃えた。旧記載は200/800で、ProjectCard・DaySection・各セクションの実装と食い違っていた）
- **Input / Textarea** — **クラスを手書きしない。必ず `components/ui/Input` / `Textarea` を使う**。
  - 見た目の**正は各コンポーネント実装**であり、このファイルはクラス列を持たない。
  - `variant`: `field`=枠付きフォーム入力（既定） / `plain`=枠なし・透明（Schedules 本文や Inbox などカード内エディタ）。
  - `className` はレイアウト専用（`w-full` は既定、`min-h-*` / `resize-none` / `leading-*` など）。見た目トークン（`bg-*` / `border-*` / `text-*` / `px-*` / `rounded-*`）は上書きしない。
  - 表現できない形が必要なら、**手書きせずコンポーネントに `variant` を足す**。

## 9. z-index レイヤールール

`z-*` は場当たり的に増やさず、以下の固定スケールを使うこと。

- `z-0`: 通常コンテンツ
- `z-10`: ページ内の固定補助要素（例: FAB）
- `z-20`: メニュー/ドロワー等の背景オーバーレイ
- `z-30`: ナビゲーション/ドロワーパネル/トリガー
- `z-40`: ページオーバーレイ背景（例: Inbox パネルの暗転）
- `z-50`: ページオーバーレイ本体（例: Inbox パネル）

運用ルール:

1. 常に **背景 < パネル** の順序を守る。
2. オーバーレイ表示中は、背面のナビが前面で操作可能にならないようにする。
3. 競合時は局所的に `z-*` を足さず、スケール全体で再配置する。
4. `fixed` には必ず `z-*` を付ける（lint が検査する）。無いと、DOM で後ろにあるスクロールの中身が上に描かれ、タップも奪われる。

## 10. 禁止事項の確認（lint が検査する）
以下は `npm run lint`（`scripts/eslint-plugin-monocore.mjs`）が検査し、コミット・push・本番のビルドで止める（2026-11-30 から。それまでは実装を終えた Agent が自分で確かめるチェックリストだった）。許す値の正は lint の実装で、ここは理由と使い分けを持つ。
1. 影のクラス（`shadow-*`・`drop-shadow-*` など）が無い（§2-3）
2. `[ ]`・`( )` を使った任意値の指定が無い（§2-1）
3. 角丸は `rounded`・`rounded-sm` だけ。`rounded-full` は縦横が同じ（`w-N h-N` か `size-N`）円のときだけ（§6）
4. 色は `neutral`・`amber`・`red`・`transparent`（と `current`・`inherit`）だけ。`white`・`black`・`slate` 等は不可（§3）
5. 同じクラスの文字列の中で、色に対応する `dark:` の色がある。両モードで同じ色と決めた `neutral-500`（Disabled）と、画面を覆う暗転の幕（`inset-0` と `bg-neutral-950`）は除く
6. `animate-*` は読み込み中の表示の `animate-spin` だけ
7. 文字の大きさ（§4）、z-index の段と `fixed` の `z-*`（§9）、ボタン・入力欄は `components/ui` を使うこと（§8）

lint が検査しないので、自分で確かめるもの: 大きな面に極端な白・黒を使わない（§2-2）、余白の段（§5）、Button の `color`・`size` の使い分け（§8）。