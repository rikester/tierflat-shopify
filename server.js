import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runMoqValidation } from "./functions/moq-validation/src/run.js";
import { runDiscountFunction } from "./functions/wholesale-discount/src/run.js";
import { createInvoiceRecord, renderInvoiceHtml } from "./lib/invoices.js";
import {
  buildFrameAncestorsCsp,
  exchangeSessionTokenForOfflineToken,
  injectAppBridgeHtml,
  normalizeShopDomain,
  syncTierFlatFunctionsToShopify,
  verifyQueryHmac,
  verifySessionToken,
  verifyWebhookHmac,
} from "./lib/shopify.js";
import { JsonStore } from "./lib/store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const DEFAULT_SCOPES = "read_customers,read_products,write_discounts,write_draft_orders,read_orders";
const MAX_BODY_BYTES = 1024 * 1024;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody(req) {
  const rawBuf = await readRawBody(req);
  const raw = rawBuf.toString("utf-8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("Invalid JSON body");
  }
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function ensureShopifyState(state) {
  if (!state.shops || typeof state.shops !== "object") state.shops = {};
  if (!Array.isArray(state.webhookDeliveries)) state.webhookDeliveries = [];
  if (!Array.isArray(state.complianceLog)) state.complianceLog = [];
  return state;
}

function getPublicOrigin(req, configuredAppUrl) {
  if (configuredAppUrl) return configuredAppUrl.replace(/\/+$/, "");
  const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
  const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost:3000";
  return `${proto}://${host}`;
}

export function createServer({
  dataFile = process.env.DATA_FILE || path.join(__dirname, "data", "store.json"),
  merchantName = process.env.MERCHANT_NAME || "TierFlat Wholesale Demo",
  shopifyApiKey = process.env.SHOPIFY_API_KEY || "",
  shopifyApiSecret = process.env.SHOPIFY_API_SECRET || "",
  shopifyScopes = process.env.SHOPIFY_SCOPES || DEFAULT_SCOPES,
  appUrl = process.env.SHOPIFY_APP_URL || "",
  oauthFetch = fetch,
} = {}) {
  const store = new JsonStore(dataFile);

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;
    const shopParam = normalizeShopDomain(url.searchParams.get("shop") || "");
    const isReadMethod = req.method === "GET" || req.method === "HEAD";

    try {
      // Health check
      if (isReadMethod && pathname === "/api/health") {
        const state = store.read();
        const payload = JSON.stringify({
          ok: true,
          app: "tierflat",
          version: "1.0.0",
          shopifyConfigured: Boolean(shopifyApiKey && shopifyApiSecret),
          tiersCount: state.tiers.length,
          invoicesCount: state.invoices.length,
        });
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        return res.end(req.method === "HEAD" ? undefined : payload);
      }

      // Embedded session verification endpoint (App Bridge JWT)
      if (req.method === "GET" && pathname === "/api/session") {
        const authHeader = String(req.headers.authorization || "");
        const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
        if (bearerMatch && shopifyApiKey && shopifyApiSecret) {
          const check = verifySessionToken(bearerMatch[1], shopifyApiKey, shopifyApiSecret);
          if (!check.valid) {
            return sendJson(res, 401, { ok: false, error: check.reason });
          }
          if (check.shop) {
            const state = ensureShopifyState(store.read());
            state.shops[check.shop] = {
              ...(state.shops[check.shop] || {}),
              shop: check.shop,
              installed: true,
              lastSeenAt: new Date().toISOString(),
            };
            store.write(state);
          }
          return sendJson(res, 200, {
            ok: true,
            embedded: true,
            authenticated: true,
            shop: check.shop,
          });
        }
        return sendJson(res, 200, {
          ok: true,
          embedded: Boolean(shopifyApiKey),
          authenticated: false,
          shop: shopParam || null,
        });
      }

      // Sync TierFlat tiers to live Shopify Functions (Discount + MOQ Validation) via Admin GraphQL
      if (req.method === "POST" && pathname === "/api/shopify/sync") {
        const authHeader = String(req.headers.authorization || "");
        const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
        const body = await readJsonBody(req);

        let targetShop = normalizeShopDomain(body.shop || shopParam || "");
        let sessionToken = "";

        if (bearerMatch && shopifyApiKey && shopifyApiSecret) {
          const check = verifySessionToken(bearerMatch[1], shopifyApiKey, shopifyApiSecret);
          if (!check.valid) {
            return sendJson(res, 401, { ok: false, error: `Invalid session token: ${check.reason}` });
          }
          if (check.shop) targetShop = check.shop;
          sessionToken = bearerMatch[1];
        }

        if (!targetShop) {
          return sendJson(res, 400, {
            ok: false,
            error: "Open TierFlat inside Shopify Admin to sync live checkout functions.",
          });
        }

        const state = ensureShopifyState(store.read());
        const shopRec = state.shops[targetShop] || { shop: targetShop, installed: true };
        let accessToken = shopRec.accessToken || "";

        if (!accessToken && sessionToken && shopifyApiKey && shopifyApiSecret) {
          const exchanged = await exchangeSessionTokenForOfflineToken({
            shop: targetShop,
            sessionToken,
            apiKey: shopifyApiKey,
            apiSecret: shopifyApiSecret,
            fetchImpl: oauthFetch,
          });
          accessToken = exchanged.accessToken;
          shopRec.accessToken = accessToken;
          shopRec.scope = exchanged.scope || shopifyScopes;
        }

        if (!accessToken) {
          return sendJson(res, 401, {
            ok: false,
            error: "No Shopify Admin token available yet. Re-open TierFlat from Shopify Admin to authenticate.",
          });
        }

        const syncResult = await syncTierFlatFunctionsToShopify({
          shop: targetShop,
          accessToken,
          tiers: state.tiers,
          existingIds: {
            discountId: shopRec.discountId || null,
            validationId: shopRec.validationId || null,
          },
          fetchImpl: oauthFetch,
        });

        state.shops[targetShop] = {
          ...shopRec,
          shop: targetShop,
          installed: true,
          discountId: syncResult.discountId,
          validationId: syncResult.validationId,
          lastSyncedAt: syncResult.syncedAt,
        };
        store.write(state);

        return sendJson(res, 200, { ok: true, sync: syncResult });
      }

      // Mandatory Shopify Compliance & Lifecycle Webhooks (HMAC-SHA256 verified against raw body)
      if (req.method === "POST" && (pathname === "/webhooks" || pathname.startsWith("/webhooks/"))) {
        const rawBody = await readRawBody(req);
        const hmacHeader = req.headers["x-shopify-hmac-sha256"];

        if (!verifyWebhookHmac(rawBody, hmacHeader, shopifyApiSecret)) {
          return sendJson(res, 401, { error: "Invalid Shopify webhook HMAC signature" });
        }

        let payload = {};
        const rawText = rawBody.toString("utf-8").trim();
        if (rawText) {
          try {
            payload = JSON.parse(rawText);
          } catch {
            return sendJson(res, 400, { error: "Invalid webhook JSON payload" });
          }
        }

        const headerTopic = String(req.headers["x-shopify-topic"] || "").trim().toLowerCase();
        const pathTopic = pathname.replace(/^\/webhooks\/?/, "").trim().toLowerCase();
        const topic = headerTopic || pathTopic || "unknown";
        const webhookId = String(req.headers["x-shopify-webhook-id"] || "").trim();
        const shopDomain = normalizeShopDomain(
          String(req.headers["x-shopify-shop-domain"] || payload.shop_domain || "")
        );

        const state = ensureShopifyState(store.read());

        if (webhookId && state.webhookDeliveries.includes(webhookId)) {
          return sendJson(res, 200, { ok: true, deduplicated: true, topic });
        }
        if (webhookId) {
          state.webhookDeliveries.push(webhookId);
          if (state.webhookDeliveries.length > 200) {
            state.webhookDeliveries = state.webhookDeliveries.slice(-200);
          }
        }

        let redactedCount = 0;
        if (topic === "customers/data_request") {
          state.complianceLog.push({
            topic,
            shop: shopDomain,
            receivedAt: new Date().toISOString(),
          });
        } else if (topic === "customers/redact") {
          const email = String(payload?.customer?.email || "").trim().toLowerCase();
          if (email) {
            for (const inv of state.invoices) {
              if (String(inv.buyerEmail || "").trim().toLowerCase() === email) {
                inv.buyerName = "[REDACTED]";
                inv.buyerEmail = "";
                redactedCount += 1;
              }
            }
          }
          state.complianceLog.push({
            topic,
            shop: shopDomain,
            redactedCount,
            receivedAt: new Date().toISOString(),
          });
        } else if (topic === "shop/redact" || topic === "app/uninstalled") {
          if (shopDomain && state.shops[shopDomain]) {
            delete state.shops[shopDomain];
          }
          state.complianceLog.push({
            topic,
            shop: shopDomain,
            receivedAt: new Date().toISOString(),
          });
        }

        if (state.complianceLog.length > 100) {
          state.complianceLog = state.complianceLog.slice(-100);
        }
        store.write(state);

        return sendJson(res, 200, { ok: true, topic, shop: shopDomain || null, redactedCount });
      }

      // Shopify OAuth Initiation (fallback for legacy OAuth / direct install links)
      if (req.method === "GET" && pathname === "/auth") {
        if (!shopParam) {
          return sendJson(res, 400, { error: "Missing or invalid ?shop=*.myshopify.com parameter" });
        }
        if (!shopifyApiKey) {
          return sendJson(res, 503, { error: "SHOPIFY_API_KEY is not configured" });
        }
        const nonce = crypto.randomBytes(16).toString("hex");
        const origin = getPublicOrigin(req, appUrl);
        const redirectUri = `${origin}/auth/callback`;
        const authUrl =
          `https://${shopParam}/admin/oauth/authorize` +
          `?client_id=${encodeURIComponent(shopifyApiKey)}` +
          `&scope=${encodeURIComponent(shopifyScopes)}` +
          `&redirect_uri=${encodeURIComponent(redirectUri)}` +
          `&state=${encodeURIComponent(nonce)}`;

        res.writeHead(302, {
          Location: authUrl,
          "Set-Cookie": `tierflat_oauth_state=${nonce}; Path=/; HttpOnly; SameSite=None; Secure`,
          "Content-Security-Policy": buildFrameAncestorsCsp(shopParam),
        });
        return res.end();
      }

      // Shopify OAuth Callback
      if (req.method === "GET" && (pathname === "/auth/callback" || pathname === "/auth/shopify/callback")) {
        const code = url.searchParams.get("code") || "";
        const stateParam = url.searchParams.get("state") || "";
        const hostParam = url.searchParams.get("host") || "";

        if (!shopParam || !code) {
          return sendJson(res, 400, { error: "Missing shop or authorization code" });
        }
        if (!verifyQueryHmac(url.searchParams, shopifyApiSecret)) {
          return sendJson(res, 401, { error: "Invalid Shopify OAuth HMAC signature" });
        }

        const cookies = parseCookies(req.headers.cookie);
        if (cookies.tierflat_oauth_state && stateParam && cookies.tierflat_oauth_state !== stateParam) {
          return sendJson(res, 403, { error: "OAuth state mismatch" });
        }

        const tokenRes = await oauthFetch(`https://${shopParam}/admin/oauth/access_token`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            client_id: shopifyApiKey,
            client_secret: shopifyApiSecret,
            code,
          }),
        });

        if (!tokenRes.ok) {
          return sendJson(res, 502, { error: "Failed to exchange Shopify OAuth access token" });
        }

        const tokenData = await tokenRes.json();
        const state = ensureShopifyState(store.read());
        state.shops[shopParam] = {
          shop: shopParam,
          accessToken: tokenData.access_token || "",
          scope: tokenData.scope || shopifyScopes,
          installed: true,
          installedAt: new Date().toISOString(),
        };
        store.write(state);

        const redirectTarget = hostParam
          ? `/?shop=${encodeURIComponent(shopParam)}&host=${encodeURIComponent(hostParam)}&embedded=1`
          : `https://${shopParam}/admin/apps/${encodeURIComponent(shopifyApiKey)}`;

        res.writeHead(302, {
          Location: redirectTarget,
          "Content-Security-Policy": buildFrameAncestorsCsp(shopParam),
        });
        return res.end();
      }

      // Shopify App Store Privacy Policy
      if (isReadMethod && pathname === "/privacy") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": buildFrameAncestorsCsp(shopParam),
        });
        if (req.method === "HEAD") return res.end();
        return res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>TierFlat — Privacy Policy</title>
  <style>body{font-family:system-ui,-apple-system,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;line-height:1.6;color:#0f172a}h1{margin-bottom:4px}.muted{color:#64748b;font-size:14px}</style>
</head>
<body>
  <h1>TierFlat — Privacy Policy</h1>
  <p class="muted">Effective Date: December 23, 2026</p>
  <p>TierFlat ("the App") provides native Shopify Functions B2B wholesale pricing tiers, minimum order quantity (MOQ) rules, and Net-15/Net-30 invoicing for Shopify merchants.</p>
  <h2>Data We Process</h2>
  <ul>
    <li><strong>Store Configuration:</strong> Customer-tag discount tiers, SKU MOQ rules, and merchant-created Net-15/Net-30 invoice records.</li>
    <li><strong>Cart Evaluation:</strong> Wholesale discount and MOQ rules execute natively inside Shopify Functions on Shopify's infrastructure without transmitting retail shopper PII to external trackers.</li>
    <li><strong>Shopify GDPR Compliance Webhooks:</strong> TierFlat verifies HMAC-SHA256 signatures and processes <code>customers/data_request</code>, <code>customers/redact</code>, <code>shop/redact</code>, and <code>app/uninstalled</code> webhooks automatically.</li>
  </ul>
  <h2>Data Sharing &amp; Retention</h2>
  <p>TierFlat does not sell, rent, or share merchant or customer data with third-party advertisers. Merchants may delete tiers, redact customer data, or uninstall the app at any time.</p>
  <h2>Contact</h2>
  <p>Support &amp; privacy inquiries: <a href="mailto:tshirtden.shop@gmail.com">tshirtden.shop@gmail.com</a></p>
</body>
</html>`);
      }

      // Terms of Service
      if (isReadMethod && pathname === "/terms") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": buildFrameAncestorsCsp(shopParam),
        });
        if (req.method === "HEAD") return res.end();
        return res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>TierFlat — Terms of Service</title>
  <style>body{font-family:system-ui,-apple-system,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;line-height:1.6;color:#0f172a}h1{margin-bottom:4px}.muted{color:#64748b;font-size:14px}</style>
</head>
<body>
  <h1>TierFlat — Terms of Service</h1>
  <p class="muted">Effective Date: December 30, 2026</p>
  <p>TierFlat provides native Shopify Functions B2B wholesale pricing tiers, minimum order quantity (MOQ) validation, and Net-15/Net-30 invoicing for Shopify merchants.</p>
  <h2>Billing &amp; Usage</h2>
  <ul>
    <li><strong>Subscription:</strong> Paid plans are billed monthly via Shopify App Billing after any applicable free trial.</li>
    <li><strong>Merchant Responsibility:</strong> Merchants are responsible for reviewing configured discount tiers, customer tags, and MOQ thresholds before publishing to a live storefront.</li>
    <li><strong>Termination:</strong> Merchants may uninstall TierFlat at any time from Shopify Admin to stop future billing.</li>
  </ul>
  <h2>Contact</h2>
  <p>Support inquiries: <a href="mailto:tshirtden.shop@gmail.com">tshirtden.shop@gmail.com</a></p>
</body>
</html>`);
      }

      if (isReadMethod && pathname === "/robots.txt") {
        const origin = getPublicOrigin(req);
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        if (req.method === "HEAD") return res.end();
        return res.end(`User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`);
      }

      if (isReadMethod && pathname === "/sitemap.xml") {
        const origin = getPublicOrigin(req);
        res.writeHead(200, { "Content-Type": "application/xml; charset=utf-8" });
        if (req.method === "HEAD") return res.end();
        return res.end(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${origin}/</loc></url>
  <url><loc>${origin}/privacy</loc></url>
  <url><loc>${origin}/terms</loc></url>
</urlset>
`);
      }

      // Tiers CRUD
      if (req.method === "GET" && pathname === "/api/tiers") {
        return sendJson(res, 200, { tiers: store.read().tiers });
      }

      if (req.method === "POST" && pathname === "/api/tiers") {
        const body = await readJsonBody(req);
        const tag = String(body.tag || "").trim();
        if (!tag) return sendJson(res, 400, { error: "Customer tag is required" });

        const state = store.read();
        const tier = {
          id: `tier-${crypto.randomBytes(4).toString("hex")}`,
          name: String(body.name || tag).trim(),
          tag,
          discountType: body.discountType === "fixed_unit_price" ? "fixed_unit_price" : "percentage",
          value: Number(body.value || 0),
          minSkuQuantity: Math.max(0, Number(body.minSkuQuantity || 0)),
          minOrderSubtotal: Math.max(0, Number(body.minOrderSubtotal || 0)),
          appliesToSkus: Array.isArray(body.appliesToSkus)
            ? body.appliesToSkus.map((s) => String(s).trim()).filter(Boolean)
            : [],
          priority: Number(body.priority || 10),
        };
        state.tiers.push(tier);
        store.write(state);
        return sendJson(res, 201, { tier });
      }

      const tierMatch = pathname.match(/^\/api\/tiers\/([^/]+)$/);
      if (req.method === "DELETE" && tierMatch) {
        const id = decodeURIComponent(tierMatch[1]);
        const state = store.read();
        const before = state.tiers.length;
        state.tiers = state.tiers.filter((t) => t.id !== id);
        if (state.tiers.length === before) return sendJson(res, 404, { error: "Tier not found" });
        store.write(state);
        return sendJson(res, 200, { deleted: id });
      }

      // Live Shopify Functions simulator
      if (req.method === "POST" && pathname === "/api/simulate") {
        const body = await readJsonBody(req);
        const state = store.read();
        const customerTag = String(body.customerTag || "").trim();
        const lines = Array.isArray(body.lines) ? body.lines : [];

        const subtotal = lines.reduce(
          (sum, l) => sum + Math.max(0, Number(l.quantity || 0)) * Math.max(0, Number(l.price || 0)),
          0
        );

        const fnInput = {
          cart: {
            buyerIdentity: {
              customer: customerTag ? { tags: [customerTag] } : null,
            },
            cost: {
              subtotalAmount: { amount: subtotal.toFixed(2) },
            },
            lines: lines.map((l, idx) => ({
              id: `gid://shopify/CartLine/${idx + 1}`,
              quantity: Math.max(0, Number(l.quantity || 0)),
              cost: {
                amountPerQuantity: { amount: Number(l.price || 0).toFixed(2) },
              },
              merchandise: {
                sku: String(l.sku || `SKU-${idx + 1}`),
                price: Number(l.price || 0),
              },
            })),
          },
        };

        const discountResult = runDiscountFunction(fnInput, state.tiers);
        const moqResult = runMoqValidation(fnInput, state.tiers);

        return sendJson(res, 200, {
          retailSubtotal: Number(subtotal.toFixed(2)),
          discountResult,
          moqResult,
        });
      }

      // Invoices CRUD + Printable HTML
      if (req.method === "GET" && pathname === "/api/invoices") {
        return sendJson(res, 200, { invoices: store.read().invoices });
      }

      if (req.method === "POST" && pathname === "/api/invoices") {
        const body = await readJsonBody(req);
        const invoice = createInvoiceRecord({
          buyerName: body.buyerName,
          buyerEmail: body.buyerEmail,
          companyName: body.companyName,
          vatId: body.vatId,
          terms: body.terms,
          taxRatePct: body.taxRatePct,
          items: body.items,
        });
        const state = store.read();
        state.invoices.unshift(invoice);
        store.write(state);
        return sendJson(res, 201, { invoice });
      }

      const invPatchMatch = pathname.match(/^\/api\/invoices\/([^/]+)$/);
      if (req.method === "PATCH" && invPatchMatch) {
        const id = decodeURIComponent(invPatchMatch[1]);
        const body = await readJsonBody(req);
        const state = store.read();
        const inv = state.invoices.find((i) => i.id === id);
        if (!inv) return sendJson(res, 404, { error: "Invoice not found" });
        if (["issued", "paid", "overdue"].includes(body.status)) {
          inv.status = body.status;
        }
        store.write(state);
        return sendJson(res, 200, { invoice: inv });
      }

      const invHtmlMatch = pathname.match(/^\/api\/invoices\/([^/]+)\/html$/);
      if (req.method === "GET" && invHtmlMatch) {
        const id = decodeURIComponent(invHtmlMatch[1]);
        const state = store.read();
        const inv = state.invoices.find((i) => i.id === id);
        if (!inv) return sendJson(res, 404, { error: "Invoice not found" });
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": buildFrameAncestorsCsp(shopParam),
        });
        return res.end(renderInvoiceHtml(inv, merchantName));
      }

      // Embedded App Entry Point (/) — Shopify Managed Install + App Bridge + CSP frame-ancestors
      if (isReadMethod && (pathname === "/" || pathname === "/index.html")) {
        const idToken = url.searchParams.get("id_token") || "";
        if (idToken && shopifyApiKey && shopifyApiSecret) {
          const check = verifySessionToken(idToken, shopifyApiKey, shopifyApiSecret);
          if (check.valid && check.shop) {
            const state = ensureShopifyState(store.read());
            state.shops[check.shop] = {
              ...(state.shops[check.shop] || {}),
              shop: check.shop,
              installed: true,
              lastSeenAt: new Date().toISOString(),
            };
            store.write(state);
          }
        }

        const htmlPath = path.join(PUBLIC_DIR, "index.html");
        const rawHtml = fs.readFileSync(htmlPath, "utf-8");
        const finalHtml = injectAppBridgeHtml(rawHtml, shopifyApiKey);

        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": buildFrameAncestorsCsp(shopParam),
        });
        return res.end(req.method === "HEAD" ? undefined : finalHtml);
      }

      // Static files from public/
      const relPath = pathname.replace(/^\/+/, "");
      const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, "");
      const fullPath = path.join(PUBLIC_DIR, safePath);
      if (fullPath.startsWith(PUBLIC_DIR) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        const ext = path.extname(fullPath);
        const headers = { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" };
        if (ext === ".html") {
          headers["Content-Security-Policy"] = buildFrameAncestorsCsp(shopParam);
        }
        res.writeHead(200, headers);
        return fs.createReadStream(fullPath).pipe(res);
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || "Bad request" });
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const srv = createServer();
  srv.listen(port, () => {
    console.log(`TierFlat B2B server listening on http://localhost:${port}`);
  });
}
