# Agent Harness contract v1

Shioaji Pro exposes semantic App Tools to provider-native runtimes. The public
contract is versioned independently from React components, Tauri commands, and
provider transports so Codex and Claude use the same authorization vocabulary.
The corresponding trust boundaries and residual risks are documented in
[`AGENT_HARNESS_THREAT_MODEL.md`](AGENT_HARNESS_THREAT_MODEL.md).

## Capability tiers

| Capability | Scope |
| --- | --- |
| `market.read` | Contracts, quotes, snapshots, rankings, and market data |
| `account.read` | Positions, working orders, balances, and margin |
| `ui.control` | Semantic workspace, panel, symbol, layout, and local-skill actions |
| `task.manage` | Background task creation, state changes, and run history |
| `trade.preview` | Validate and price an exact order without sending it |
| `trade.execute` | Send, cancel, or modify an order after the required grant |

Tools are denied unless their v1 capability is granted. Runtime filesystem or
shell permission never grants a trading capability.

Every registered tool also declares `effect: read | mutation`. Native MCP
validation rejects unknown effects and requires `idempotency_key` in the input
schema of every mutation, independent of its capability tier.

The machine-readable registry contract lives at
[`schemas/agent-app-tools-v1.schema.json`](../schemas/agent-app-tools-v1.schema.json).
For example, a valid read tool is:

```json
{
  "contractVersion": 1,
  "name": "workspace.list_panels",
  "description": "List the panels in the active workspace",
  "capability": "ui.control",
  "effect": "read",
  "inputSchema": {
    "type": "object",
    "properties": {},
    "additionalProperties": false
  }
}
```

The contract test asserts that the schema's version and capability enum remain
identical to the TypeScript constants consumed by the application.

## Native transport

The desktop host provides one authenticated loopback MCP endpoint. Every native
runtime receives a distinct short-lived bearer through its native MCP header
configuration, never through process argv (readable by every local user and
captured by command-line telemetry) or an inherited child-process environment
variable. The configuration is an owner-only file in a per-App-instance
directory that is deleted when the runtime stops or exits and swept at the next
start after a crash; it remains readable by the same OS user and by the
provider's own descendants. The endpoint accepts a bearer only from a
connection owned by that runtime's process tree. Tokens are never returned to
the WebView: runtime events, pending requests and RPC results are redacted
before delivery, and runtime events reach only the main window. Tokens are
revoked when the runtime stops. Tool
calls use typed JSON arguments and semantic names; coordinate
automation, raw key capture, and virtual Bash commands are outside this
contract.

## Trading lifecycle

Every mutation uses a client operation ID and exact request digest. Production
native runtimes require an App-owned sidecar reporting `bootstrap=one_shot_ipc`.
The host retains the exact serialized body. Confirm mode uses the independent
`agent-approval` window for each production mutation. Explicit Auto selection
requests a native session grant on its first production mutation; that window
authorizes the displayed mutation and subsequent risk-checked place/cancel calls
for the same runtime, generation and account. The grant never crosses into the
provider or WebView. Production proposals expire after 15 seconds. Native
snapshot timestamp and price checks reject stale or changed quotes before
dispatch; cancellation rechecks broker status and remaining quantity.
Missing or legacy bootstrap fails closed. An interrupted
or timed-out mutation enters `unknown_outcome`; it may only be reconciled by its
operation ID and must never be submitted again automatically.

Until the broker exposes an immutable operation ID that survives an interrupted
response, matching code/side/quantity/price is evidence only. Zero, one, or many
payload matches cannot authorize a retry. `reconcile_order` therefore separates
`mutation_idempotency_key` (the original uncertain trade) from
`idempotency_key` (one reconciliation observation). Replaying one observation
is stable; a later broker-state observation uses a new attempt key and may move
the original mutation to a terminal reconciled state. Payload-shaped matches
remain unresolved and require manual verification.

Production per-order confirmation has a deliberate limitation: the last price
and best bid/ask captured for the proposal must equal the values re-read after
approval, and the whole round trip — including opening the approval window —
must finish within the 15-second proposal lifetime. On an actively ticking
product a human approval often misses that window. The order is then not sent,
the user sees 「報價已變動，請重新確認」 (or its 15-second variant), and the
Agent must re-propose at the new quote. The rule is not relaxed to a tolerance
band, because the user would otherwise authorize a price they never saw. Every
refusal names its cause — user denied, window closed, expired, quote changed,
runtime stopped or authority revoked, or risk check — and states that the
order was not sent.

The approval window renders `cancel_order`, `update_price`, and `update_qty`
as operations on an existing order (刪單／改價／減量) with the product, the
original order, and the remaining unfilled quantity. The native summary
carries an explicit `operation` and `remaining_quantity`; when a legacy summary
omits them the window derives both from the request operation and the order
status. It never renders the original order's side as a new buy or sell. The
outer request operation is authoritative: if the summary declares a different
`operation`, the window shows only the operation label. The window can already
render `update_price` and `update_qty`, but production does not accept them
yet: native proposal validation admits only `place_order` and `cancel_order`
and rejects every other Agent mutation before an approval is shown.

Controlled auto is available in simulation and in production after the user
grants the native scope above. It is never restored from persisted settings.
The user's choice and whether it can be used now are separate.

**Choice.** Auto is remembered per mode (simulation or production) and selected
stock and futures accounts, for as long as the App runs, including page reloads.
Only the user changes it; a side never chosen is per-order confirmation, and so
is every side after the App starts again. Choosing confirmation turns off the
side on screen; choosing analysis only turns off every side. Moving to another
mode or account changes no choice, and the user is told what applies there.

**Accounts.** An order goes to the account selected on screen; if that account
is not in the current list, the order is refused as not sent and no other
account is used. Auto covers only orders and cancels of the selected accounts:
cancelling an order that belongs to another account asks for confirmation, with
`agentAuto` false. The order's own account is compared again before dispatch.

**Pause.** Auto pauses while the stream is down, the mode is unknown, the
server reports that its broker connection is lost or its login is no longer
valid, or it fails to answer two health checks in a row. Nothing is sent on Auto
then: orders and cancels are refused as not sent, never turned into a
confirmation, and native grants are revoked. It resumes only on an `/info`
requested after the stream came back that reports the same mode and accounts,
also when the server process is another one. Production Auto that is not ready
blocks the same way. Every Agent cancel needs the same live connection as an
order. An order being checked across a pause is not sent.

**Interrupted turns.** If the connection was lost or Auto paused at any time
since the user sent the message, or since the task was due, the remaining orders
and cancels of that turn need the user's confirmation, also after the connection
is back, and the card says why. The next message or task run is on Auto again.

**Authority of one Agent.** Every runtime stop or exit revokes that runtime's
own authority; the App sends no more orders for it, also not one the user
approves on a card that was still open. An Agent failing, a task
passing its time limit or a termination that could not be confirmed costs no
other Agent anything and leaves the choice as it is. The host reports the reason
with `runtime_stopped`; a missing or unknown reason counts as a failure. An
Agent already running never gains an Auto chosen later and never follows the
user to another mode or account, nor back; a conversation takes the current
Auto over with the user's next message. An order or cancel that started on Auto
is not sent if Auto, the mode or the accounts changed before dispatch. In
production each new runtime (so each background run), and each runtime after a
pause, still needs the native window for its first mutation.

**Tasks.** A scheduled or triggered `auto` task does not start while Auto is
off or paused, and is not made up for. The user stopping a running task, or the
Agent it runs on, also disables that task; a failure or time limit does not.
Deleting a task only stops it. However it was stopped, its Agent may not trade
from then on, later tasks do not wait for it, and one that has not ended after
15 seconds has its process stopped.

Risk rules still apply and may reject or require confirmation. Raw CLI trading
remains unavailable in production; semantic App Tools are the execution path.

## Workspace spec v1

`get_workspace_spec`, `validate_workspace_spec`, `apply_workspace_spec` and
`undo_workspace_change` (all `ui.control`) let the Agent read and replace the
whole visible layout as one JSON document, described by
[`schemas/workspace-spec-v1.schema.json`](../schemas/workspace-spec-v1.schema.json).

- **Shape.** `version: 1`, `columns: 24 | 288` (the grid width `x`/`w` use;
  288 is the stored precision), `panels[]` with `id`, `type`, `x`, `y`, `w`,
  `h`, optional `pin` (contract code), `link_group` (flash panels only) and
  `settings`, plus optional `link_groups`. Rows are 30 px. Settings in v1:
  chart `interval` (`<N>m` with N = 1-240, e.g. `1m`/`5m`/`15m`/`30m`/`60m`, or `1D`), `session`
  (`all`/`day`/`ext`/`pre`/`after`/`overnight`), `ohlc`, `high_low`; intraday
  `session` (`auto`/`day`/`night`/`ext`/`pre`/`after`/`overnight`). `day` and
  `night` apply to TAIFEX futures and options. For US contracts `all` (chart)
  and `auto` (intraday) are the regular session, `ext` is every session
  (overnight, pre-market, regular, after-hours; ET trading day from 21:00 the
  day before to 20:00), and `pre`/`after`/`overnight` show only that session;
  the US values are ignored for Taiwan contracts; chainmap `view` (`rank`/`rotation`/`heat`)
  and `kind` (`all`/`chain`/`theme`/`industry`); holdingmap `form` (`bubble`/`lanes`)
  and `grouping` (`sector`/`chain`/`theme`). An absent chart or intraday
  setting means the default; an absent chainmap or holdingmap setting follows
  the user's last choice in that kind of panel.
- **Privacy.** The spec never contains account keys, quantities, order or
  indicator settings. Those fields stay in the stored workspace and carry
  over untouched for every panel the spec keeps by `id`; a new `id` creates
  a panel with defaults.
- **Validate.** Returns every problem with a JSON path and code (unknown
  fields, sizes below the panel's minimum, overlaps, singletons, pins on
  non-pinnable panels, unknown contracts, unsupported settings, edges that
  disagree at the live grid density, removing the Agent's own panel), warnings (vertical compaction previewed at the live
  grid density, rows below the window, removed panels), a diff and a
  `validationToken`. It never mutates.
- **Apply.** The token is random, single-use, expires after 10 minutes, and
  is bound in the App to the exact normalized spec and an opaque revision of
  the whole workspace (including fields the spec hides). Apply rechecks both
  with no await between the check and the replacement, so a forged token, a
  different spec, any user edit since validation, or a concurrent apply
  returns `conflict`: a destructive change can only land after the Agent has
  seen its diff. The replacement is a single state update and records one
  undo step.
- **Undo.** One step per apply, in memory only. The header shows 復原版面
  while the latest step applies; the Agent's `undo_workspace_change` uses the
  same step. Moving or resizing panels keeps the step; any other change to
  the panels or their settings, or loading another layout, makes it stale, so
  undo never throws away work done after the change.

## Restart policy

| State | Restart behavior |
| --- | --- |
| Conversations and task history | Restore |
| Pending approvals and capability grants | Expire |
| Controlled-auto permission | Downgrade to confirmation |
| Active controlled-auto task | Pause and require a new grant |

Audit records are native, centrally redacted, and read-only to skills. They
identify provider, runtime, action, capability, outcome, and a request digest
without storing credentials or raw account secrets. Keyed entry hashes plus a
MACed head checkpoint detect record edits, complete-tail removal, and whole-log
deletion. Approval/receipt lifecycle fields remain a follow-up before this log
can be treated as a complete compliance journal.

## Phase skill parity gate

Every later Agent Harness or Agent Strategy phase must ship its skill surface
with its semantic tools. A phase is not complete until all of the following are
true:

1. The App's built-in Agent prompt routes the new capability and states its
   material limits.
2. The provider-neutral `shioaji-pro` plugin teaches the same workflow through
   one shared `SKILL.md` and references tree installed natively by Codex and
   Claude Code.
3. Tool schemas remain the source of truth for names and arguments; skill text
   adds workflow, safety, interpretation, and progressive-disclosure guidance
   without inventing authority.
4. Contract tests cover tool discoverability, reference packaging, capability
   denial, and the bounded behavior needed to keep large results out of Agent
   context.
5. QA exercises the capability through at least one native provider, and both
   provider manifests are validated before merge.
