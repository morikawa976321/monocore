# monocore

AI coding agents: follow this file for build commands, architecture, code style, and design rules. This project is a minimalist Personal OS (schedules, inbox).

**See also:** `docs/DEVELOPMENT.md` · `README-design.md` · `docs/directory_structure.md`

---

## Build & Test

- Install: `npm install` (also points git at the hooks in `.githooks/`; see "Checks")
- Dev: `npm run dev`
- **Check everything: `npm run check`** (tsc, ESLint, Vitest, `scraper/` pytest, DB tests). It must pass before the pre-push review.
- Test: `npm test` (Vitest, then `scraper/` pytest via `scripts/run-pytest.mjs`); `npm run test:db` (`*.db.test.ts` against the local Supabase; start it with `npx supabase start`; the first time on a machine, create the git-ignored local signing key first: `supabase/signing_keys.json`, see `docs/mcp.md`)
- DB migrations (local): `npx supabase migration up`
- DB migrations (remote): `npx supabase db push --remote --yes` (CLI v3: a bare `db push` targets the local stack, not production)
- Migration list: `npx supabase migration list --remote` (bare = local stack)
- DB reset (local, **destructive**): `npx supabase db reset`

Reference: `docs/DEVELOPMENT.md` (Database Management, Testing)

---

## Checks (enforced by machine, so not repeated as prose here)

- **ESLint** (`scripts/eslint-plugin-monocore.mjs`, wired in `eslint.config.mjs`): the Tailwind rules of `README-design.md` (no arbitrary values, no shadows, radius, colors, text sizes, z-index scale, no decorative animation, `dark:` pairs), DB access only in `src/lib/supabase/queries/`, no hand-written `<button>` / `<input>` / `<textarea>` outside `src/components/ui/`, exported functions as `function` declarations, icons only from `lucide-react`, no `any`.
- **git hooks** (`.githooks/`, enabled by `npm install`): pre-commit lints the staged content of the files being committed; pre-push runs `npm run check` on the tip commit being pushed (checked out in a temporary worktree, so other sessions' uncommitted work does not leak in) and requires the DB tests when the push contains a migration.
- **`npm run build`** (Vercel) runs tsc, ESLint and Vitest first, and rejects wrong `VITE_*` values (`scripts/deploy-env.mjs`).

When a check fails, fix the cause. Do not bypass it (`--no-verify`, `eslint-disable`, a comment explaining why this case is special). If the rule itself is wrong, change it in `scripts/eslint-plugin-monocore.mjs` together with its test, and say so in the commit message.

**When you correct a mistake that a machine could detect, add a check (lint rule, test, build assertion) instead of a sentence in this file.**

---

## Architecture

- **Stack:** static SPA — React + Vite (no Next.js, no server). The server only returns static files (`vercel.json`: SPA rewrite to `index.html`). Details: `docs/spa-migration.md`.
- **Routing / pages:** `src/app/**/page.tsx` (default export per page). **URL ↔ page table is `src/router.tsx`** (own router on the History API: `src/lib/router/`; `Link` / `usePathname` / `useParams` / `navigate`). A new page = the file + one line in `src/router.tsx`. `src/app/layout.tsx` is the shared frame (no `<html>`/`<body>`: those are in `index.html`).
- **UI components:** `src/components/` — `layout/` (Sidebar, Header), `ui/` (Button, …), `[feature]/` (e.g. DaySection).
- **Data / infra:** `src/lib/` — `lib/supabase/client.ts` (one `supabase-js` browser client, PKCE, session in localStorage); **all DB access in `lib/supabase/queries/`** (e.g. `schedules.ts`, `inboxes.ts`). Env vars are `VITE_*` (`import.meta.env`).
- **State / logic:** `src/hooks/` — e.g. `useSchedules` for fetch + loading + persistence orchestration.
- **Types:** `src/types/` — use generated `database.types.ts`.
- **Auth gate:** there is no server-side gate. `src/components/auth/AuthGate.tsx` sends a logged-out browser to `/login` for every page (`/auth/callback` is excluded: it must finish the code exchange). The HTML holds no data and data is fetched from the browser under RLS, so a logged-out visitor can read nothing. A page that shows data kept in the browser must check `getSession()` itself before showing it (the former `/reports/[slug]`, removed 2026-12-23, showed a cached body from localStorage and did). Reason and history: `docs/decisions.md`.
- **Backend / DB:** `supabase/migrations/`, `supabase/config.toml`, `supabase/seed.sql`.
- **The one server-side piece:** `supabase/functions/mcp/` (a Supabase Edge Function, Deno — not part of the SPA and excluded from `tsconfig.json`) is the MCP server that claude.ai connectors (e.g. Claude Duet) call. It runs as the signed-in user (Supabase OAuth 2.1 token, RLS applies) and holds no `service_role` key. Design, local setup and the production steps: `docs/mcp.md`. Never run `supabase config push` (it would overwrite production auth settings with the local ones).

**Rule:** "Pages in `app`, UI in `components`, data functions in `lib`, state in `hooks`." When adding a feature: add/update migration → types → `lib/supabase/queries/*` → components → `app/**/page.tsx`.

Reference: `docs/directory_structure.md`

---

## Development Philosophy

1. **Schedules-centered Personal OS** — Schedules is the primary surface; Inbox is a companion panel on that page (not a peer route). Projects and Finance are separate resources with their own routes.
2. **Form follows function / Cognitive load minimization** — No decorative animation; maximize information density and speed; minimize clicks.
3. **Focus on app logic** — Use `supabase-js` as is; keep boilerplate and dependencies minimal.
4. **Prioritize development speed above all** — In this solo, small-scale project, default decisions should favor faster implementation and iteration unless they introduce major product risk.

Reference: `docs/DEVELOPMENT.md` (Technology Stack, Development Philosophy)

---

## Screen Layout (PIM)

- **Navigation:** Left-edge, minimal width; **hover to reveal** sidebar on desktop (no always-visible nav). Mobile may use a compact FAB / drawer when hover is unavailable.
- **Detail / edit:** Prefer **inline editing** on the page. Source of truth is the React layout components (`src/components/layout/`).

---

## Code Style & Conventions

- **Tests:** Colocate with source: `filename.test.ts` or `filename.test.tsx` next to the implementation.
- **Test scope (small solo app):** Prioritize tests only for flows that are hard/time-consuming to verify manually, high-risk logic, and business-critical behavior. Avoid over-testing thin wrappers (e.g. PostgREST query chain stubs) or easily verifiable UI details.
- **Commits:** Use prefixes — `feat:`, `fix:`, `refactor:`, `docs:`, `chore:` (e.g. `feat: add search to inventory list`).

Reference: `docs/DEVELOPMENT.md` (development rules), `docs/directory_structure.md` (coding style)

---

## Design System

**Source of truth:** `README-design.md` (palette, typography, spacing, radius, Button/Input/Textarea rules, z-index, checklist).

Most of its rules are checked by ESLint (see "Checks"). Read it for what is not checked: no extreme white/black on large surfaces (§2-2), the spacing scale (§5), and which Button `color` / `size` to use (§8).

---

## Agent Behaviour Rules

- **Check `git log` before starting work.** The owner sometimes commits directly to this repo from Cursor while a Claude Code session is running (2026-07-17: 6 unrelated commits in two hours). Migrations and skills that assume an older schema break silently otherwise.
- **Work directly on local `main` and push it to `origin` without asking** (owner, 2026-10-23: 「以後はローカルのmainで直接作業してそのままリモートにpushしていい」). No feature branch or PR is needed. Still commit by path (`git add <path>` → `git commit -- <path>`), since other sessions share the index.
- **Every change gets a review before it is pushed** (owner, 2026-10-23: 「どの修正もsolレビューを受けてからPush」. sol was Codex, cancelled 2026-12-06; cursor's review role took it over, as the owner arranged on 2026-10-25). Commit locally, make sure `npm run check` passes, run the cursor `review` role (`cursor-role.cmd review`, composer; see the delegate skill) on those commits, verify and fix the findings, then push. This includes migrations: apply them to the remote (`supabase db push --remote --yes`) only after the review, too.
- Do **not** rename existing classes/methods/files without explicit approval.
- Do **not** guess business logic — ask when unclear.
- Use exact file paths when referring to code. Prefer implementing over long summaries or READMEs.
- When in doubt, ask.

---

## Reference documents (paths)

| Path | Content |
|------|--------|
| `docs/DEVELOPMENT.md` | Tech stack, development philosophy, DB workflow, test setup, UI/UX requirements, commit rules |
| `README-design.md` | Design system (single source of truth) |
| `docs/directory_structure.md` | Directory map, folder roles, dev flow, operational rules, coding style (function declarations) |
| `docs/design.md` | Constraints the implementation must keep, and open questions |
| `docs/decisions.md` | Per-surface decisions and their reasons; criteria for adding/removing surfaces |
| `docs/database.md` | Supabase: service_role vs `auth.uid()`, migration workflow, `gen types`, observation, incidents |
| `docs/supabase-backup.md` | Periodic/manual backup, prod→local sync, recovery (including dead-tuple restore) |
| `docs/mcp.md` | MCP server for claude.ai connectors (Edge Function + Supabase OAuth): design, local run, production steps, pitfalls, what is unverified |
