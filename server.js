import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runMoqValidation } from "./functions/moq-validation/src/run.js";
import { runDiscountFunction } from "./functions/wholesale-discount/src/run.js";
import { createInvoiceRecord, renderInvoiceHtml } from "./lib/invoices.js";
import { JsonStore } from "./lib/store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

export function createServer({
  dataFile = process.env.DATA_FILE || path.join(__dirname, "data", "store.json"),
  merchantName = process.env.MERCHANT_NAME || "TierFlat Wholesale Demo",
} = {}) {
  const store = new JsonStore(dataFile);

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;

    try {
      // Health check
      if (req.method === "GET" && pathname === "/api/health") {
        const state = store.read();
        return sendJson(res, 200, {
          ok: true,
          app: "tierflat",
          version: "1.0.0",
          tiersCount: state.tiers.length,
          invoicesCount: state.invoices.length,
        });
      }

      // Shopify App Store Privacy Policy
      if (req.method === "GET" && pathname === "/privacy") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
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
  <p class="muted">Effective Date: December 19, 2026</p>
  <p>TierFlat ("the App") provides native Shopify Functions B2B wholesale pricing tiers, minimum order quantity (MOQ) rules, and Net-15/Net-30 invoicing for Shopify merchants.</p>
  <h2>Data We Process</h2>
  <ul>
    <li><strong>Store Configuration:</strong> Customer-tag discount tiers, SKU MOQ rules, and merchant-created Net-15/Net-30 invoice records.</li>
    <li><strong>Cart Evaluation:</strong> Wholesale discount and MOQ rules execute natively inside Shopify Functions on Shopify's infrastructure without transmitting retail shopper PII to external trackers.</li>
  </ul>
  <h2>Data Sharing &amp; Retention</h2>
  <p>TierFlat does not sell, rent, or share merchant or customer data with third-party advertisers. Merchants may delete tiers or request data removal at any time.</p>
  <h2>Contact</h2>
  <p>Support &amp; privacy inquiries: <a href="mailto:tshirtden.shop@gmail.com">tshirtden.shop@gmail.com</a></p>
</body>
</html>`);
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
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(renderInvoiceHtml(inv, merchantName));
      }

      // Static files from public/
      const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, "");
      const fullPath = path.join(PUBLIC_DIR, safePath);
      if (fullPath.startsWith(PUBLIC_DIR) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        const ext = path.extname(fullPath);
        res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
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
