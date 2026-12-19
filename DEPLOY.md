# Deploying TierFlat (`e3-tierflat-shopify`)

## 1. Local Verification
```powershell
cd C:\Users\Louis\.gemini\antigravity\scratch\ai-venture-lab\e3-tierflat-shopify
npm test
npm start
# Open http://localhost:3000
```

## 2. Deploy Merchant Backend to Render ($0/mo Free Tier)
1. Push `e3-tierflat-shopify` to GitHub (or connect your repo in Render).
2. In Render Dashboard -> **New +** -> **Blueprint** (or **Web Service**) -> select `render.yaml`.
3. Set `SHOPIFY_API_KEY` and `SHOPIFY_API_SECRET` from your Shopify Partner App settings.
4. Verify live health endpoint: `https://<your-render-url>/api/health`.

## 3. Connect Shopify Partner Account & Deploy Functions
1. Sign in to **Shopify Partners** (`https://partners.shopify.com`) and create a new app (`TierFlat`).
2. Update `shopify.app.toml` with your `client_id` and live Render `application_url`.
3. Install Shopify CLI and deploy:
   ```powershell
   npm install -g @shopify/cli
   shopify app config link
   shopify app deploy
   ```
4. Submit for Shopify App Store review using `store/SHOPIFY_LISTING.md`.
