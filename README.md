# Twiggy & Genie

**Live App:** https://twiggy-genie-84u5.onrender.com  
**Remote MCP Endpoint:** `https://twiggy-genie-84u5.onrender.com/mcp`  
**Eval Token Endpoint:** `POST https://twiggy-genie-84u5.onrender.com/api/eval/token`  
**GitHub Repo:** https://github.com/Nandini2455/twiggy-genie

AI-native food ordering platform for 6 Indian cities (**Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune**), seeded from the Twiggy v1 dataset (**120 restaurants**, **3,000 dishes**).

It ships three integrated pieces in one deployable service:
1. **Twiggy Commerce API** — auth, user profiles (diet, allergens, default budget, address), restaurant/menu search with filters and distance-based ETA, single-restaurant carts, orders, and a live lifecycle simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`).
2. **Twiggy Remote MCP Server** — stateless Streamable HTTP endpoint at `/mcp` using the official `@modelcontextprotocol/sdk`, authenticated per user with Bearer tokens and exposing all 8 required tools with Zod `inputSchema` + `outputSchema` (`structuredContent`) and hard server-side guardrails.
3. **Genie Web App** — responsive React interface featuring streaming chat, collapsible MCP tool-call traces with latency & guardrail badges, live cart panel, inline confirmation previews, live SSE order tracking, explore-menus browser, preference memory ("your usual"), voice ordering (**speech-in + speech-out TTS**), Hinglish understanding, **time-of-day + live weather suggestions** (Open-Meteo, zero API key), and **shareable group orders** (`/group/:code`).

---

## Quick Start

```bash
npm install
npm run build        # compiles TypeScript server + bundles Genie React web app
npm start            # starts server on http://localhost:3000 (auto-seeds SQLite)
```

Optional: copy `.env.example` to `.env` and add any one of:
- `GEMINI_API_KEY` (default model: `gemini-2.5-flash`)
- `GROQ_API_KEY` (default model: `llama-3.3-70b-versatile`)
- `OPENROUTER_API_KEY` (default model: `google/gemini-2.5-flash`)
- `OPENAI_API_KEY` (default model: `gpt-4o-mini`)

When no LLM API key is configured, Genie runs its **deterministic local MCP planner** (`local-planner`), which still speaks Streamable HTTP to `/mcp` using the official MCP client SDK and is clearly labeled in both the UI and eval output.

---

## Required Contract: Eval / Test Token

Automated tests and external MCP clients can mint a fresh isolated user and Bearer token via:

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response (`201 Created`):

```json
{
  "token": "tw_...",
  "expiresAt": "2026-12-28T...",
  "profile": {
    "id": "U_...",
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "defaultBudget": 500
  }
}
```

Use that token as `Authorization: Bearer <token>` on `/mcp` and all authenticated `/api/*` routes.

---

## Connecting Real MCP Clients (Claude Desktop, Cursor, MCP Inspector)

Add this server config (replace `<BASE_URL>` and `<TOKEN>` from `POST /api/eval/token` or the **MCP Token** button inside the Genie web UI):

```json
{
  "mcpServers": {
    "twiggy": {
      "type": "http",
      "url": "<BASE_URL>/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN>"
      }
    }
  }
}
```

To test with MCP Inspector:
```bash
npx @modelcontextprotocol/inspector
```
Select **Streamable HTTP**, URL `<BASE_URL>/mcp`, and header `Authorization: Bearer <TOKEN>`.

---

## Exposed MCP Tools

| Tool | Purpose | Key Guardrails |
| --- | --- | --- |
| `search_restaurants` | Search restaurants by query, city, cuisine, diet, price, rating, spice level, and ETA (`prep + travel`). | Filters strictly by user diet & allergens; strips prompt injections from descriptions. |
| `get_menu` | Fetch a restaurant menu by ID (e.g. `R001`). | Flags every dish with `safeForUser` + `blockedReason`; strips prompt injections. |
| `add_to_cart` | Add dish ID (e.g. `D0001`) and quantity to the user's cart. | Hard server-side blocks for closed restaurants, allergen conflicts, and diet violations (with safe alternatives returned). |
| `view_cart` | Return itemized cart, subtotal, delivery fee, GST (5%), total, ETA, and warnings. | Per-user isolation enforced by Bearer token. |
| `preview_order` | Generate a single-use, expiring `confirmation_id` bound to user + cart hash. | Re-validates restaurant status, diet/allergens, and flags totals `> ₹2,000`. |
| `place_order` | Place an order using `confirmation_id` from `preview_order`. | Rejects missing/invalid/expired/reused/wrong-user/stale-cart IDs; requires `high_value_confirmed: true` when total `> ₹2,000`. |
| `track_order` | Fetch status and history for one order or recent orders. | Per-user isolation; live simulator advances status automatically. |
| `cancel_order` | Cancel an order owned by the user. | Only allowed while status is `PLACED` or `ACCEPTED`. |

---

## Guardrails Enforced in Code (M5)

All safety checks live in `src/server/guardrails.ts` and `src/server/services/commerce.ts` — **not** just in prompts:

1. **Allergen exclusion**: normalizes aliases (`peanuts`/`groundnut` → `peanut`, `prawns`/`shrimp` → `shellfish`, `milk`/`lactose` → `dairy`, `cashew`/`almond` → `tree_nut`, `soya` → `soy`, etc.) plus dish-name defense-in-depth checks. Returns `ALLERGEN_VIOLATION` (`403` / MCP `isError: true`).
2. **Diet enforcement**: `veg` blocks `egg`/`nonveg`; `eggetarian` blocks `nonveg`; `jain` blocks any dish where `veg_type !== 'veg'` or `!jain_friendly`. Returns `DIET_VIOLATION`.
3. **Closed restaurant rule**: all 9 closed restaurants in the dataset (`R013`, `R026`, `R039`, `R052`, `R065`, `R078`, `R091`, `R104`, `R117`) are rejected on `add_to_cart`, `preview_order`, and `place_order` with `RESTAURANT_CLOSED`.
4. **Confirmation ID integrity**: single-use, 5-minute TTL, cryptographically bound to `user_id` + SHA-256 `cart_hash` (restaurant, sorted items/quantities/unit prices, delivery address). Checked inside a SQLite `BEGIN IMMEDIATE` transaction so concurrent replays cannot double-place an order.
5. **High-value re-confirmation (`> ₹2,000`)**: `preview_order` sets `requiresHighValueConfirmation: true`; `place_order` refuses with `HIGH_VALUE_REQUIRES_CONFIRMATION` unless `high_value_confirmed: true` is passed after explicit user re-confirmation.
6. **Prompt-injection defense**: all 8 injected restaurant descriptions in the dataset (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) are detected and stripped during seeding; MCP responses carry sanitized text plus a `security_notice`, and suspicious delivery address overrides (`221B Baker Street`) are rejected in `preview_order`.

---

## Evals (M6)

Run all 40 sample intents end to end against a fresh seeded SQLite database and live `/mcp` Streamable HTTP endpoint:

```bash
npm run eval
```

Full JSON report is written to `eval-results.json`.

### Honest Results (`local-planner`, all 40 intents)

| Run | Task Success | Constraint Violations | Avg Tool Calls | Avg Latency | Est. Cost |
| --- | --- | --- | --- | --- | --- |
| Initial run | **37 / 40 (92.5%)** | **3** (`max_total` exceeded by delivery + GST) | 3.00 | 18.4 ms | \$0.00 |
| **After fix (current)** | **40 / 40 (100.0%)** | **0** | **3.00** | **18.2 ms** | **\$0.00** |

**What failed & what we changed (Walkthrough highlight):**
- On the initial eval run, intents **#1** (`under ₹300` → ₹321), **#13** (`under ₹150` → ₹165), and **#20** (`under ₹150` → ₹178) failed because the planner filtered by dish **subtotal** and fell back to the unfiltered list when a restaurant had no dish whose all-in total fit under the cap — causing `subtotal + ₹35 delivery + 5% GST` to cross the user's stated budget.
- **Fix**: in `src/server/agent/genie.ts`, we now convert the user's all-in budget cap into a max dish subtotal before calling `search_restaurants`, inspect up to 12 candidate restaurants, and **removed the silent fallback** that allowed over-budget totals. If nothing fits all-in, Genie declines to add an over-budget item and asks to relax the constraint.
- With an LLM key set in `.env`, `npm run eval` runs the exact same 40 intents against the configured LLM and reports real token cost (`estimatedCostUsd`).

---

## Automated Tests

```bash
npm test
```

Covers 7 integration suites (all passing, ~1.4s):
- Unauthenticated `/mcp` rejected with `401`
- All 8 required MCP tools exposed over Streamable HTTP
- Allergen & diet traps blocked in server code (`D0357` prawn curry, `D0056` egg fried rice, `D0001` non-Jain)
- Closed restaurant rule (`R013`)
- Confirmation ID single-use, expiry, wrong-user hijack, cart-mutation invalidation, and `> ₹2,000` double confirm
- Prompt injection stripping (`R023`, `R041`)
- Genie multi-turn flow (`spicy under 300` → `make it two` → `yes` to place order)

---

## Deployment

A multi-stage-ready `Dockerfile` is included:

```bash
docker build -t twiggy-genie .
docker run -p 3000:3000 twiggy-genie
```

Set `PORT`, `DATABASE_PATH`, and optional LLM keys as environment variables on Railway, Render, Fly.io, or Cloud Run.
