# E3 TierFlat (`e3-tierflat-shopify`) — Agent Harness

## Purpose & Stack
- Flat-Rate Native Shopify B2B Wholesale & Net-Terms App ($49/mo Growth / $99/mo Pro): pure-JS Shopify Function engines (Discount + MOQ Validation), zero-dependency Node.js Merchant Admin & Net-15/Net-30 Invoice server, live simulator UI, and Shopify App Store kit.
- Stack: Node.js (>=20, zero external npm dependencies), `node --test`, Render (`render.yaml` / `Dockerfile`), Shopify CLI (`shopify.app.toml`).

## Key Commands (Windows PowerShell)
- Run unit + HTTP integration tests: `npm test`
- Start local merchant dashboard: `npm start` (opens `http://localhost:3000`)
- Health check: `Invoke-RestMethod http://localhost:3000/api/health`

## Workspace Layout
- `functions/wholesale-discount/src/run.js` — Shopify Product Discount Function engine
- `functions/moq-validation/src/run.js` — Shopify Cart MOQ & subtotal validation engine
- `lib/invoices.js`, `lib/store.js` — Net-15/Net-30 VAT invoice math/HTML & atomic JSON store
- `server.js`, `public/` — Node HTTP API & 3-tab Merchant Dashboard
- `test/tierflat.test.js` — Unit + live HTTP integration tests
- `store/SHOPIFY_LISTING.md`, `DEPLOY.md`, `shopify.app.toml`, `render.yaml`

## Guardrails
- Keep zero external npm dependencies unless explicitly required; never commit `.env`, `data/`, or `SHOPIFY_API_SECRET`.
- Retail shoppers (no matching wholesale tag) must always receive 0 discounts and 0 MOQ errors.
- `AGENTS.md` is the always-on Harness² file; keep it concise and never empty.
