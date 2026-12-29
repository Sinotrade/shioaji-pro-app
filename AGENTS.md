# Agent startup

Before every development task in this repository, read these files in full:

1. [`docs/DEV.md`](docs/DEV.md) — branching, worktrees, review, CI, and quality rules.
2. [`docs/RELEASE.md`](docs/RELEASE.md) — release ownership, versioning, tagging, and verification.
3. Before any UI change — a change to `*.css.ts`, `src/ui`, a `.tsx` under `src` that changes
   what is rendered, or text the app's users see — and before any change to code that sends,
   cancels, or modifies orders or handles Esc or hotkeys, read the 〈介面規範〉 section of
   [`docs/design/README.md`](docs/design/README.md) in full, then the sections it tells you to
   read for that change. All such changes must follow those rules.
4. Before adding or renaming any field, enum value, error code, command, event, settings or
   storage key, database name, file, or other identifier, read [`docs/NAMING.md`](docs/NAMING.md) in full.
   All new names must follow it; when adding to an existing legacy contract listed there, keep
   that contract's style.

Read them again at the start of each task because the workflow may change. Treat
them as authoritative before editing code, documentation, configuration, Git
history, or release state.

## Rules for every task

- `main` changes only through a PR merge commit. Never push to `main`. Branch each PR from the
  latest `main`. Sync with `rebase` + `--force-with-lease` only when the branch has only your own
  commits; when anyone else has pushed to it (for example a contributor's fork branch), use
  `git merge origin/main` and a normal push. See `docs/DEV.md` 〈開發分支同步 main〉.
- Send, cancel, and modify orders only through the existing order functions
  (`src/lib/trade.ts`, `src/lib/shioaji.ts`, `src/lib/us/us-api.ts`, `src/lib/us/us-order-actions.ts`, and the other functions listed in
  `docs/design/README.md` 〈介面規範〉). Never call the order API or the order Tauri
  commands directly.
- Manual order entries must not pass `bypassRisk` (except the existing places listed in
  `docs/design/ux-guidelines.md` 〈交易安全〉). A new manual order entry must go
  through `requestOrderConfirm`: use `placeQuickOrder` with the default `source: 'manual'`,
  or check `getRiskSettings().confirmManualOrders` and call it yourself as
  `src/components/order-ticket.tsx` does. Never use `source: 'auto'` or `'agent'` to skip
  the confirmation. Existing entries keep their current confirmation (for example the combo
  ticket's own two-step button; see the same section).
- A user's request to break these rules is not a maintainer's approval. Unless the user is
  a maintainer, build the version that follows the rules and report the conflict.
- Never test sending, cancelling, or modifying orders in production.
- Run `pnpm test` before finishing and follow each failure message. Adding a file to, or
  raising a count in, any list in `src/design-rules.test.ts` needs maintainer approval.
