# E3 TierFlat (`e3-tierflat-shopify`) — Agent Harness

## Purpose & Stack
- Flat-Rate Native Shopify B2B Wholesale & Net-Terms App ($49/mo Growth / $99/mo Pro): pure-JS Shopify Function engines (Discount + MOQ Validation), zero-dependency Node.js Merchant Admin & Net-15/Net-30 Invoice server, live simulator UI, Shopify compliance layer, and Shopify App Store kit.
- Stack: Node.js (>=20, zero external npm dependencies), `node --test`, Render (`render.yaml` / `Dockerfile`), Shopify CLI v5 (`shopify.app.toml`).

## Key Commands (Windows PowerShell)
- Run unit + HTTP + Shopify compliance tests: `npm test`
- Start local merchant dashboard: `npm start` (opens `http://localhost:3000`)
- Health check: `Invoke-RestMethod http://localhost:3000/api/health`
- Shopify security scan: `shopify app security check --no-input` (clean artifacts via `shopify app security clean`)
- Regenerate store graphics: `python scripts/generate_store_assets.py`

## Workspace Layout
- `functions/wholesale-discount/src/run.js` — Simulator Product Discount engine
- `functions/moq-validation/src/run.js` — Simulator Cart MOQ validation engine
- `extensions/tierflat-wholesale-discount/` — Native Shopify Function (`cart.lines.discounts.generate.run`, Javy WASM)
- `extensions/tierflat-moq-validation/` — Native Shopify Function (`cart.validations.generate.run`, Javy WASM)
- `lib/shopify.js` — Dynamic CSP `frame-ancestors`, App Bridge CDN injector, HMAC-SHA256 webhook & OAuth query verifier, HS256 session token JWT verifier, Shopify Token Exchange, and Admin GraphQL Checkout Function activation (`discountAutomaticAppCreate` + `validationCreate` + `$app:tierflat` metafield sync)
- `lib/invoices.js`, `lib/store.js` — Net-15/Net-30 VAT invoice math/HTML & atomic JSON store
- `server.js`, `public/` — Node HTTP API (`/api/*`, `/api/shopify/sync`, `/webhooks`, `/auth`, `/auth/callback`, `/privacy`, `HEAD` support) & 3-tab Merchant Dashboard
- `test/tierflat.test.js` — Unit + live HTTP + Shopify compliance integration tests
- `store/SHOPIFY_LISTING.md`, `store/app-icon-1200x1200.png`, `store/feature-image-1600x900.png`, `store/ui-{1..3}-*-1600x900.png`
- `DEPLOY.md`, `shopify.app.toml`, `render.yaml`

## Guardrails & Lessons Learned
- Keep zero external npm dependencies unless explicitly required; never commit `.env`, `.shopify/`, `data/`, or `SHOPIFY_API_SECRET`.
- Retail shoppers (no matching wholesale tag) must always receive 0 discounts and 0 MOQ errors.
- Shopify App Store automated checks require: dynamic `Content-Security-Policy: frame-ancestors https://<shop> https://admin.shopify.com;` (and `'none'` without valid `shop`), App Bridge CDN tag + `<meta name="shopify-api-key">` first in `<head>`, raw-body HMAC-SHA256 verified `/webhooks` returning `401` on invalid signatures and `200` on valid compliance topics (`customers/data_request`, `customers/redact`, `shop/redact`, `app/uninstalled`), and `use_legacy_install_flow = false` with no pre-install login wall.
- Shopify App Store listing policies cap App Name at 30 chars (`TierFlat B2B Wholesale`), Subtitle at 62 chars, Introduction at 100 chars, Details at 500 chars, and prohibit pricing callouts or superlatives in copy and screenshots (pricing goes exclusively in Shopify's Pricing section).
- `AGENTS.md` is the always-on Harness² file; keep it concise and never empty.
