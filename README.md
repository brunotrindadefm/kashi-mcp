# Kashi MCP Server (`kashi-mcp`)

Model Context Protocol ([MCP](https://modelcontextprotocol.io/)) server for **[Kashi](https://github.com/brunotrindadefm/Kashi)** personal finance. It allows AI assistants (Claude, ChatGPT, Cursor, VS Code, Antigravity, etc.) to query spending summaries, filter transactions, detect recurring expenses, inspect categories/budgets, and—after explicit two-step human approval—create or update transactions backed by Supabase PostgreSQL Row-Level Security (RLS).

---

## Table of Contents

- [Key Features](#key-features)
- [Architecture](#architecture)
- [MCP Tools & Resources](#mcp-tools--resources)
  - [Overview](#overview)
  - [Read Tools](#read-tools)
  - [Write Tools](#write-tools)
  - [Resource](#resource)
  - [Example Prompts](#example-prompts)
- [Two-Step Write Approval Flow](#two-step-write-approval-flow)
- [Deployment & OAuth 2.1 Setup](#deployment--oauth-21-setup)
  - [1. Supabase OAuth 2.1 Server + Kashi Consent UI](#1-supabase-oauth-21-server--kashi-consent-ui)
  - [2. Vercel Deployment & Environment Variables](#2-vercel-deployment--environment-variables)
- [Connecting AI Clients](#connecting-ai-clients)
- [Development & Verification](#development--verification)

---

## Key Features

- **Zero Elevated Privileges (Pure Supabase RLS):** Never uses `SUPABASE_SERVICE_ROLE_KEY`. Every database read and write uses only `SUPABASE_ANON_KEY` combined with the authenticated user's OAuth/Bearer JWT so PostgreSQL `FORCE ROW LEVEL SECURITY` isolates each user's data.
- **OAuth 2.1 + RFC 9728 Discovery:** Serves Protected Resource Metadata at `/.well-known/oauth-protected-resource` and returns `401 Unauthorized` with `WWW-Authenticate: Bearer resource_metadata="..."` and exposed CORS headers pointing to Supabase Auth.
- **Dual Transport:**
  - **Stateless Streamable HTTP (`/mcp`)** for Vercel serverless deployment (`api/mcp.ts`, `api/oauth-protected-resource.ts`, `api/health.ts`).
  - **Local `stdio`** supporting an offline `--demo` synthetic dataset mode as well as local Supabase development auth (`KASHI_ACCESS_TOKEN` or `KASHI_EMAIL` + `KASHI_PASSWORD`).
- **Two-Step Write Approval:** Mutating tools (`create_transaction`, `update_transactions`) never persist on the first call unless the caller explicitly passes `confirm: true` together with a stateless HMAC-SHA256 `confirmationToken` bound to the action, user ID, canonical payload, and 10-minute expiration.
- **Domain Parity with Kashi:** Preserves Brazilian `America/Sao_Paulo` date/month boundaries, net spending (`expense - refund`, floored at `0`), `"Estorno - "` refund prefixing, `isIgnored` exclusion from aggregates/rankings/recurring detection, 4-tier auto-classification, merchant rule learning, and `rawNotification` privacy filtering.
- **Read-Only Guard:** Pass `--read-only` or set `KASHI_MCP_READ_ONLY=true` to omit write tools from `tools/list` and disable all write operations globally.
- **Sanitized Error Boundaries:** Unexpected repository/database errors are logged server-side and returned as sanitized MCP `isError: true` responses without exposing internal database details.

---

## Architecture

```text
┌─────────────────────┐        1. POST /mcp (no token)         ┌──────────────────────────┐
│     AI Client       │ ─────────────────────────────────────► │   kashi-mcp (Vercel)     │
│ (Claude, ChatGPT,   │ ◄───────────────────────────────────── │  /mcp                    │
│  Cursor, VS Code,   │   401 WWW-Authenticate: resource_meta  │  /.well-known/oauth-...  │
│  Antigravity / CLI) │                                        └────────────┬─────────────┘
└─────────┬───────────┘                                                     │
          │ 2. OAuth 2.1 PKCE + Dynamic Client Registration                 │ 4. User Bearer JWT
          ▼                                                                 ▼
┌─────────────────────┐        3. Redirect for consent         ┌──────────────────────────┐
│ Supabase Auth       │ ─────────────────────────────────────► │ Kashi PWA /oauth/consent │
│ OAuth 2.1 Server    │ ◄───────────────────────────────────── │ (Approve / Deny scopes)  │
└─────────────────────┘                                        └────────────┬─────────────┘
                                                                            │
                                                                            ▼
                                                               ┌──────────────────────────┐
                                                               │ PostgreSQL (Supabase)    │
                                                               │ FORCE ROW LEVEL SECURITY │
                                                               └──────────────────────────┘
```

---

## MCP Tools & Resources

### Overview

| Name | Kind | Annotations | Purpose |
| --- | --- | --- | --- |
| [`get_spending_summary`](#1-get_spending_summary) | Read | `readOnlyHint: true`, `idempotentHint: true` | Monthly/custom period totals, budgets, pace vs. previous period, and top merchants |
| [`list_transactions`](#2-list_transactions) | Read | `readOnlyHint: true`, `idempotentHint: true` | Filterable, cursor-paginated transaction listing and review queues |
| [`get_recurring_expenses`](#3-get_recurring_expenses) | Read | `readOnlyHint: true`, `idempotentHint: true` | Recurring subscription/expense detection and estimated monthly cost |
| [`list_categories`](#4-list_categories) | Read | `readOnlyHint: true`, `idempotentHint: true` | List user categories with IDs, types, and monthly budgets |
| [`create_transaction`](#5-create_transaction) | Write | `readOnlyHint: false`, `idempotentHint: true` | Create an expense, income, or refund (`2-step` confirmation + deduplication) |
| [`update_transactions`](#6-update_transactions) | Write | `readOnlyHint: false`, `idempotentHint: true` | Batch update `1–25` transactions and optionally learn merchant rules (`2-step`) |
| [`kashi://categories`](#resource-kashicategories) | Resource | `application/json` | Live JSON list of user categories and budgets |

---

### Read Tools

#### 1. `get_spending_summary`

Consolidates expenses, net spending, income, balance, daily average, period-over-period pace, category budget usage (`ok` `< 80%`, `warning` `80%–100%`, `exceeded` `> 100%`, or `unbudgeted`), and top 5 merchants. Ignored transactions (`isIgnored: true`) are excluded from monetary calculations while still counted in `counts.ignored`. For in-progress periods, `pace` aligns the previous-period comparison to the same number of elapsed days (`comparisonWindow: "mtd"`, clamped to the previous month's length) while also returning `previousFullPeriodTotalSpent` (`comparisonWindow: "full_period"` for completed ranges).

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `month` | `string` (`YYYY-MM`) | Current month in `America/Sao_Paulo` | Target calendar month. Cannot be combined with `startDate`/`endDate`. |
| `startDate` | `string` (`YYYY-MM-DD`) | — | Custom range start date (must be provided with `endDate`). |
| `endDate` | `string` (`YYYY-MM-DD`) | — | Custom range end date (must be provided with `startDate`). |
| `sourceApp` | `string` | — | Optional substring filter for source app (e.g. `"Nubank"`, `"Itaú"`). |

---

#### 2. `list_transactions`

Lists and paginates individual transactions ordered by date descending. For privacy, `rawNotification` bank SMS/push payloads are omitted unless explicitly requested.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `startDate` | `string` (`YYYY-MM-DD`) | — | Inclusive start date filter. |
| `endDate` | `string` (`YYYY-MM-DD`) | — | Inclusive end date filter. |
| `type` | `'expense' \| 'income'` | — | Filter by transaction type. |
| `category` | `string` | — | Category ID or accent-insensitive name. |
| `search` | `string` | — | Text search across description, note, and `sourceApp`. |
| `source` | `'notification' \| 'manual' \| 'import'` | — | Entry origin filter. |
| `sourceApp` | `string` | — | Filter by origin app. |
| `queue` | `'all' \| 'pending_review' \| 'unreconciled'` | `'all'` | Filter by review/reconciliation queue. |
| `includeIgnored` | `boolean` | `false` (via domain filter) | Whether to include transactions marked `isIgnored: true`. |
| `minAmount` | `number` (`>= 0`) | — | Minimum transaction amount in BRL. |
| `maxAmount` | `number` (`>= 0`) | — | Maximum transaction amount in BRL. |
| `limit` | `integer` (`1..50`) | `20` | Page size. |
| `cursor` | `string` | — | Pagination cursor (`nextCursor` from previous response). |
| `includeRawNotification` | `boolean` | `false` | Include raw notification text (`rawNotification`) when `true`. |

---

#### 3. `get_recurring_expenses`

Analyzes the last N months (excluding ignored transactions) to detect subscriptions and recurring expenses via `isRecurring` flags and normalized merchant recurrence heuristics, returning `estimatedMonthlyTotal`.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `monthsBack` | `integer` (`1..12`) | `3` | Number of trailing months to analyze. |

---

#### 4. `list_categories`

Returns configured spending/income categories with IDs, colors, icons, types, and `monthlyBudget`.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `type` | `'expense' \| 'income' \| 'both'` | All types | Strictly filter categories by `type`. |

---

### Write Tools

Both write tools are blocked when `--read-only` / `KASHI_MCP_READ_ONLY=true` is enabled and require the [Two-Step Write Approval Flow](#two-step-write-approval-flow).

#### 5. `create_transaction`

Creates a new expense, income, or refund. If `category` is omitted and `profile.autoClassify` is enabled, runs Kashi's 4-tier classifier (learned rules → built-in Portuguese/BR merchant keywords → category aliases → fallback). When `isRefund: true`, forces `type: 'income'` and normalizes the description with `"Estorno - "`. Uses a deterministic `externalId` (`mcp-<sha256_16>`) for idempotent deduplication, and checks for an existing match during the `confirm: false` preview step (`duplicateDetected`, `existingTransactionId`, and `idempotencyKey` guidance if an identical second purchase on the same day is intentional).

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `description` | `string` (required) | — | Merchant or transaction description. |
| `amount` | `number` (required, `> 0`) | — | Positive amount in BRL (rounded to 2 decimal places). |
| `type` | `'expense' \| 'income'` (required) | — | Transaction type (`isRefund: true` overrides to `'income'`). |
| `category` | `string` | Auto-classified | Category ID or name. |
| `date` | `string` (`YYYY-MM-DD`) | Today (`America/Sao_Paulo`) | Transaction date. |
| `sourceApp` | `string` | `'Kashi MCP'` | Origin label saved on the record. |
| `note` | `string` | — | Optional note. |
| `isRecurring` | `boolean` | `false` | Mark transaction as recurring. |
| `isRefund` | `boolean` | `false` | Treat as refund (`type: 'income'` + `"Estorno - "` prefix). |
| `idempotencyKey` | `string` | Hash of normalized fields | Custom key for idempotent retry safety. |
| `confirm` | `boolean` | `false` | `false` returns preview + token; `true` commits the write. |
| `confirmationToken` | `string` | — | HMAC token returned by the `confirm: false` preview step. |

---

#### 6. `update_transactions`

Batch-updates `1` to `25` existing transactions, computes per-field `diffs`, supports marking items as `reconciled`, updates `pendingCategoryConfirmation` only when `confirmCategory` is provided or `category` changes (preserving it on unrelated edits), and optionally learns merchant classification rules (`upsertClassificationRule`) when `rememberRule: true`, `profile.autoClassify: true`, and `confirmCategory !== false`.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `transactionIds` | `string[]` (`1..25`, required) | — | IDs of transactions to update. |
| `patch` | `object` (required) | — | At least one of: `category`, `description`, `amount`, `type`, `note`, `isRecurring`, `isIgnored`, `reconciled`, `confirmCategory`. |
| `rememberRule` | `boolean` | `true` | Learn a merchant rule from `extractMerchantKey` when updating/confirming categories. |
| `confirm` | `boolean` | `false` | `false` computes diffs + HMAC token; `true` applies updates and saves learned rules. |
| `confirmationToken` | `string` | — | HMAC token returned by the `confirm: false` preview step. |

---

### Resource

- **`kashi://categories`** (`application/json`) — Returns the live JSON array of the user's categories and configured `monthlyBudget` limits.

---

### Example Prompts

- *"How much have I spent this month compared to last month, and which categories are near their budget?"* → calls `get_spending_summary`
- *"Show my transactions pending category confirmation."* → calls `list_transactions(queue="pending_review")`
- *"What subscriptions am I paying for right now?"* → calls `get_recurring_expenses`
- *"Log a R$ 48.90 coffee expense today at Padaria Central."* → calls `create_transaction(confirm=false)`, asks you to confirm, then calls `create_transaction(confirm=true, confirmationToken=...)`
- *"Recategorize that Amazon charge to Shopping and remember it for future purchases."* → calls `update_transactions(confirm=false)`, shows diff + rule to learn, then commits on approval

---

## Two-Step Write Approval Flow

1. **Preview (`confirm: false`, default):** The AI calls `create_transaction` or `update_transactions`. The server validates all fields, resolves categories/diffs, generates a stateless HMAC-SHA256 `confirmationToken` bound to `(action, userId, canonicalPayload, expiresAt)` with a 10-minute TTL, and returns `status: "approval_required"`. Nothing is written to the database.
2. **Human Confirmation:** The AI displays the exact preview/diffs to the user and asks for explicit approval.
3. **Commit (`confirm: true`):** Only after the user approves does the AI replay the **exact same parameters** plus `confirm: true` and `confirmationToken`. Any parameter modification, expired token, or cross-user token fails constant-time signature verification (`crypto.timingSafeEqual`).

---

## Deployment & OAuth 2.1 Setup

### 1. Supabase OAuth 2.1 Server + Kashi Consent UI

1. Deploy the Kashi PWA branch containing `/oauth/consent` (PR from `feat/oauth-consent`).
2. In the **Supabase Dashboard → Authentication → OAuth Server**:
   - Enable **OAuth 2.1 Server**.
   - Set the **Authorization Path / Consent URL** to `https://<your-kashi-domain>/oauth/consent`.
   - Enable **Dynamic Client Registration** (recommended so Claude, ChatGPT, Cursor, and `mcp-remote` can register automatically) or pre-register your OAuth clients.

### 2. Vercel Deployment & Environment Variables

`vercel.json` builds the TypeScript sources (`npm run build`), serves a static status page from `public/`, and routes:

- `/.well-known/oauth-protected-resource` → `/api/oauth-protected-resource`
- `/.well-known/oauth-protected-resource/*` → `/api/oauth-protected-resource`
- `/mcp` → `/api/mcp`
- `/health` → `/api/health`

Configure these environment variables in Vercel (and locally in `.env` when running `supabase` mode):

| Variable | Required | Description |
| --- | --- | --- |
| `KASHI_MCP_MODE` | Yes | `supabase` (production) or `demo` (synthetic in-memory dataset) |
| `SUPABASE_URL` | Yes (`supabase`) | Supabase project URL (`https://<ref>.supabase.co`) |
| `SUPABASE_ANON_KEY` | Yes (`supabase`) | Supabase public `anon` / `publishable` key |
| `KASHI_MCP_CONFIRMATION_SECRET` | Yes (`supabase` on Vercel) | Secret key (`>= 16` chars; 64 hex chars recommended) used to sign 2-step approval HMAC tokens |
| `KASHI_MCP_PUBLIC_URL` | No | Canonical public base URL; `KASHI_MCP_PUBLIC_URL` / `VERCEL_PROJECT_PRODUCTION_URL` / `VERCEL_URL` take precedence over request `x-forwarded-host` / `host` headers (which are only used as local-dev fallback) |
| `KASHI_MCP_READ_ONLY` | No | Set to `true` to block all write tools |
| `KASHI_MCP_CORS_ORIGINS` | No | Comma-separated allowed origins or `*` (default `*`) |

Generate a strong confirmation secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## Connecting AI Clients

Replace `https://kashi-mcp.vercel.app/mcp` with your deployed Vercel URL.

### Claude (Web / Desktop Connectors) & ChatGPT (Developer Mode)

Add a remote MCP connector with the Streamable HTTP URL:

```text
https://kashi-mcp.vercel.app/mcp
```

The client automatically fetches `/.well-known/oauth-protected-resource`, opens the Supabase OAuth 2.1 + Kashi `/oauth/consent` flow in your browser, and attaches the scoped Bearer token to all MCP requests.

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "kashi": {
      "url": "https://kashi-mcp.vercel.app/mcp"
    }
  }
}
```

### VS Code (`.vscode/mcp.json`)

```json
{
  "servers": {
    "kashi": {
      "type": "http",
      "url": "https://kashi-mcp.vercel.app/mcp"
    }
  }
}
```

### Antigravity / `stdio`-Only Clients (`mcp-remote`)

```json
{
  "mcpServers": {
    "kashi": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://kashi-mcp.vercel.app/mcp"]
    }
  }
}
```

### Local Demo Mode (`--demo`, Zero Setup)

Run against an isolated synthetic Brazilian dataset (42 realistic transactions across 3 months, budgets, refunds, recurring bills, and pending review items) without needing Supabase:

```bash
npm install
npm run build

# stdio transport
node dist/index.js --demo

# read-only stdio transport
node dist/index.js --demo --read-only

# local Streamable HTTP on http://localhost:3001/mcp
node dist/index.js --demo --http
```

Client config pointing to a local checkout:

```json
{
  "mcpServers": {
    "kashi-demo": {
      "command": "node",
      "args": ["/path/to/kashi-mcp/dist/index.js", "--demo"]
    }
  }
}
```

### Local Supabase Development Mode (`stdio`)

For local terminal debugging only (do not use static credentials for multi-user or remote setups), configure `.env` with `KASHI_MCP_MODE=supabase`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and either `KASHI_ACCESS_TOKEN` or `KASHI_EMAIL` + `KASHI_PASSWORD`, then run:

```bash
node dist/index.js
```

---

## Development & Verification

```bash
npm install
npm run dev:stdio   # Run src/index.ts --demo via tsx
npm run dev:http    # Run local HTTP server via tsx
npm run typecheck   # Run tsc -p tsconfig.typecheck.json --noEmit
npm test            # Run Vitest unit & integration suites
npm run build       # Compile TypeScript to dist/
npm run verify      # Run typecheck + test + build (also enforced by GitHub Actions CI)
```

---

## License

Licensed under the [MIT License](./LICENSE).
