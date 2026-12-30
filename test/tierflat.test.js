import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { runDiscountFunction } from "../functions/wholesale-discount/src/run.js";
import { runMoqValidation } from "../functions/moq-validation/src/run.js";
import { cartLinesDiscountsGenerateRun } from "../extensions/tierflat-wholesale-discount/src/cart_lines_discounts_generate_run.js";
import { cartValidationsGenerateRun } from "../extensions/tierflat-moq-validation/src/cart_validations_generate_run.js";
import { createInvoiceRecord, renderInvoiceHtml } from "../lib/invoices.js";
import { createServer } from "../server.js";

const TIERS = [
  {
    id: "silver",
    name: "Silver Wholesale",
    tag: "wholesale-silver",
    discountType: "percentage",
    value: 20,
    minSkuQuantity: 6,
    minOrderSubtotal: 250,
    appliesToSkus: [],
    priority: 10,
  },
  {
    id: "gold",
    name: "Gold Fixed",
    tag: "wholesale-gold",
    discountType: "fixed_unit_price",
    value: 15,
    minSkuQuantity: 10,
    minOrderSubtotal: 500,
    appliesToSkus: ["SKU-A"],
    priority: 20,
  },
];

function makeCart({ tags = [], lines = [], subtotal = 0 }) {
  return {
    cart: {
      buyerIdentity: {
        customer: tags.length ? { tags } : null,
      },
      cost: {
        subtotalAmount: { amount: subtotal.toFixed(2) },
      },
      lines: lines.map((l, i) => ({
        id: `gid://shopify/CartLine/${i + 1}`,
        quantity: l.quantity,
        cost: { amountPerQuantity: { amount: l.price.toFixed(2) } },
        merchandise: { sku: l.sku, price: l.price },
      })),
    },
  };
}

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function makeSessionJwt(payload, secret) {
  const header = b64url({ alg: "HS256", typ: "JWT" });
  const body = b64url(payload);
  const sig = crypto
    .createHmac("sha256", secret)
    .update(`${header}.${body}`)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return `${header}.${body}.${sig}`;
}

test("Discount function leaves retail shoppers untouched", () => {
  const input = makeCart({
    tags: [],
    lines: [{ sku: "SKU-A", quantity: 5, price: 30 }],
    subtotal: 150,
  });
  const out = runDiscountFunction(input, TIERS);
  assert.equal(out.discounts.length, 0);
});

test("Discount function applies percentage tier and fixed unit price with SKU filter + priority", () => {
  const silverInput = makeCart({
    tags: ["wholesale-silver"],
    lines: [{ sku: "SKU-B", quantity: 10, price: 30 }],
    subtotal: 300,
  });
  const silverOut = runDiscountFunction(silverInput, TIERS);
  assert.equal(silverOut.discounts.length, 1);
  assert.equal(silverOut.discounts[0].value.percentage.value, "20.00");

  // Buyer has both silver and gold -> gold (priority 20) wins and only discounts SKU-A to $15/ea ($15 off $30 * 10 = $150)
  const goldInput = makeCart({
    tags: ["wholesale-silver", "wholesale-gold"],
    lines: [
      { sku: "SKU-A", quantity: 10, price: 30 },
      { sku: "SKU-B", quantity: 10, price: 30 },
    ],
    subtotal: 600,
  });
  const goldOut = runDiscountFunction(goldInput, TIERS);
  assert.equal(goldOut.discounts.length, 1);
  assert.equal(goldOut.discounts[0].value.fixedAmount.amount, "150.00");
});

test("MOQ validation enforces per-SKU minimum and cart subtotal for wholesale only", () => {
  const retail = makeCart({ tags: [], lines: [{ sku: "SKU-A", quantity: 1, price: 20 }], subtotal: 20 });
  assert.equal(runMoqValidation(retail, TIERS).errors.length, 0);

  const badWholesale = makeCart({
    tags: ["wholesale-silver"],
    lines: [{ sku: "SKU-A", quantity: 2, price: 20 }],
    subtotal: 40,
  });
  const badRes = runMoqValidation(badWholesale, TIERS);
  assert.equal(badRes.errors.length, 2);

  const goodWholesale = makeCart({
    tags: ["wholesale-silver"],
    lines: [{ sku: "SKU-A", quantity: 10, price: 30 }],
    subtotal: 300,
  });
  assert.equal(runMoqValidation(goodWholesale, TIERS).errors.length, 0);
});

test("Net-15 and Net-30 invoice math and HTML rendering", () => {
  const inv = createInvoiceRecord({
    buyerName: "Sam Lee",
    companyName: "Harbor Goods",
    vatId: "GB123456789",
    terms: "net_15",
    taxRatePct: 10,
    issueDate: "2026-12-01",
    items: [{ sku: "WIDGET-1", description: "Case of 10", quantity: 5, unitPrice: 40 }],
  });
  assert.equal(inv.dueDate, "2026-12-16");
  assert.equal(inv.subtotal, 200);
  assert.equal(inv.taxAmount, 20);
  assert.equal(inv.total, 220);

  const html = renderInvoiceHtml(inv, "TierFlat Demo");
  assert.match(html, /Harbor Goods/);
  assert.match(html, /GB123456789/);
  assert.match(html, /\$220\.00/);
});

test("HTTP server endpoints (/api/health, /api/tiers, /api/simulate, /api/invoices)", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tierflat-"));
  const dataFile = path.join(tmpDir, "store.json");
  const srv = createServer({ dataFile, merchantName: "Test Merchant" });

  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.tiersCount, 2);

    const simRes = await fetch(`${baseUrl}/api/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerTag: "wholesale-silver",
        lines: [{ sku: "ROAST-12OZ", quantity: 10, price: 30 }],
      }),
    });
    assert.equal(simRes.status, 200);
    const sim = await simRes.json();
    assert.equal(sim.discountResult.discounts.length, 1);
    assert.equal(sim.moqResult.errors.length, 0);

    const invRes = await fetch(`${baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        companyName: "Cafe Co",
        buyerName: "Maya",
        terms: "net_30",
        items: [{ sku: "ROAST-12OZ", quantity: 12, unitPrice: 12 }],
      }),
    });
    assert.equal(invRes.status, 201);
    const { invoice } = await invRes.json();
    assert.equal(invoice.total, 144);

    const htmlRes = await fetch(`${baseUrl}/api/invoices/${invoice.id}/html`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Cafe Co/);

    const privRes = await fetch(`${baseUrl}/privacy`);
    assert.equal(privRes.status, 200);
    const privHtml = await privRes.text();
    assert.match(privHtml, /Privacy Policy/);

    const termsRes = await fetch(`${baseUrl}/terms`);
    assert.equal(termsRes.status, 200);
    const termsHtml = await termsRes.text();
    assert.match(termsHtml, /Terms of Service/);

    const robotsRes = await fetch(`${baseUrl}/robots.txt`);
    assert.equal(robotsRes.status, 200);
    const robotsTxt = await robotsRes.text();
    assert.match(robotsTxt, /Sitemap: .*\/sitemap\.xml/);

    const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`);
    assert.equal(sitemapRes.status, 200);
    const sitemapXml = await sitemapRes.text();
    assert.match(sitemapXml, /<loc>.*\/terms<\/loc>/);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Shopify compliance: CSP frame-ancestors, App Bridge injection, HMAC webhooks, JWT & OAuth", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tierflat-shopify-"));
  const dataFile = path.join(tmpDir, "store.json");
  const apiKey = "test_client_id_123";
  const apiSecret = "shpss_test_secret_456";

  const mockOauthFetch = async () => ({
    ok: true,
    json: async () => ({ access_token: "shpat_test_token", scope: "read_products" }),
  });

  const srv = createServer({
    dataFile,
    merchantName: "Test Merchant",
    shopifyApiKey: apiKey,
    shopifyApiSecret: apiSecret,
    oauthFetch: mockOauthFetch,
  });

  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Dynamic CSP frame-ancestors + App Bridge CDN meta/script injection + HEAD support
    const rootRes = await fetch(`${baseUrl}/?shop=demo-store.myshopify.com`);
    assert.equal(rootRes.status, 200);
    assert.equal(
      rootRes.headers.get("content-security-policy"),
      "frame-ancestors https://demo-store.myshopify.com https://admin.shopify.com;"
    );
    const rootHtml = await rootRes.text();
    assert.match(rootHtml, /<meta name="shopify-api-key" content="test_client_id_123" \/>/);
    assert.match(rootHtml, /https:\/\/cdn\.shopify\.com\/shopifycloud\/app-bridge\.js/);

    const noShopHead = await fetch(`${baseUrl}/`, { method: "HEAD" });
    assert.equal(noShopHead.status, 200);
    assert.equal(noShopHead.headers.get("content-security-policy"), "frame-ancestors 'none';");

    // 2. Webhook with invalid/missing HMAC MUST return 401
    const badWh = await fetch(`${baseUrl}/webhooks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Topic": "customers/redact",
        "X-Shopify-Hmac-Sha256": "invalid_sig",
      },
      body: JSON.stringify({ shop_domain: "demo-store.myshopify.com" }),
    });
    assert.equal(badWh.status, 401);

    // 3. Valid HMAC GDPR compliance webhook (customers/redact) returns 200 & redacts matching invoice email
    const redactBody = JSON.stringify({
      shop_domain: "demo-store.myshopify.com",
      customer: { email: "purchasing@northstarretail.example" },
    });
    const validHmac = crypto.createHmac("sha256", apiSecret).update(redactBody).digest("base64");
    const goodWh = await fetch(`${baseUrl}/webhooks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Topic": "customers/redact",
        "X-Shopify-Shop-Domain": "demo-store.myshopify.com",
        "X-Shopify-Webhook-Id": "wh-1001",
        "X-Shopify-Hmac-Sha256": validHmac,
      },
      body: redactBody,
    });
    assert.equal(goodWh.status, 200);
    const goodWhJson = await goodWh.json();
    assert.equal(goodWhJson.ok, true);
    assert.equal(goodWhJson.redactedCount, 1);

    // 4. Duplicate webhook ID is deduplicated cleanly
    const dupWh = await fetch(`${baseUrl}/webhooks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Topic": "customers/redact",
        "X-Shopify-Webhook-Id": "wh-1001",
        "X-Shopify-Hmac-Sha256": validHmac,
      },
      body: redactBody,
    });
    assert.equal(dupWh.status, 200);
    assert.equal((await dupWh.json()).deduplicated, true);

    // 5. Session Token JWT verification (valid -> 200, forged -> 401)
    const now = Math.floor(Date.now() / 1000);
    const validJwt = makeSessionJwt(
      { aud: apiKey, dest: "https://demo-store.myshopify.com", nbf: now - 10, exp: now + 300 },
      apiSecret
    );
    const sessOk = await fetch(`${baseUrl}/api/session`, {
      headers: { Authorization: `Bearer ${validJwt}` },
    });
    assert.equal(sessOk.status, 200);
    const sessData = await sessOk.json();
    assert.equal(sessData.authenticated, true);
    assert.equal(sessData.shop, "demo-store.myshopify.com");

    const sessBad = await fetch(`${baseUrl}/api/session`, {
      headers: { Authorization: "Bearer invalid.jwt.token" },
    });
    assert.equal(sessBad.status, 401);

    // 6. OAuth callback HMAC verification + token exchange + immediate redirect to app UI
    const queryBase = "code=authcode99&host=YWRtaW4uc2hvcGlmeS5jb20&shop=demo-store.myshopify.com&timestamp=1700000000";
    const queryHmac = crypto.createHmac("sha256", apiSecret).update(queryBase).digest("hex");
    const cbRes = await fetch(`${baseUrl}/auth/callback?${queryBase}&hmac=${queryHmac}`, {
      redirect: "manual",
    });
    assert.equal(cbRes.status, 302);
    assert.match(cbRes.headers.get("location"), /shop=demo-store\.myshopify\.com/);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Deployed 2026-07 Shopify Function extensions (Discount + MOQ Validation)", () => {
  const retailDiscount = cartLinesDiscountsGenerateRun({
    discount: { discountClasses: ["PRODUCT"], metafield: null },
    cart: {
      buyerIdentity: { customer: { hasTags: [{ tag: "wholesale-silver", hasTag: false }] } },
      lines: [{ id: "gid://shopify/CartLine/1", quantity: 10, cost: { amountPerQuantity: { amount: "30.00" } }, merchandise: { sku: "ROAST-12OZ" } }],
    },
  });
  assert.equal(retailDiscount.operations.length, 0);

  const wholesaleDiscount = cartLinesDiscountsGenerateRun({
    discount: { discountClasses: ["PRODUCT"], metafield: null },
    cart: {
      buyerIdentity: { customer: { hasTags: [{ tag: "wholesale-gold", hasTag: true }] } },
      lines: [{ id: "gid://shopify/CartLine/1", quantity: 12, cost: { amountPerQuantity: { amount: "30.00" } }, merchandise: { sku: "ROAST-12OZ" } }],
    },
  });
  assert.equal(wholesaleDiscount.operations.length, 1);
  assert.equal(wholesaleDiscount.operations[0].productDiscountsAdd.candidates[0].value.percentage.value, 30);

  const retailMoq = cartValidationsGenerateRun({
    validation: { metafield: null },
    cart: {
      buyerIdentity: { customer: null },
      cost: { subtotalAmount: { amount: "15.00" } },
      lines: [{ id: "gid://shopify/CartLine/1", quantity: 1, merchandise: { sku: "ROAST-12OZ" } }],
    },
  });
  assert.equal(retailMoq.operations.length, 0);

  const badWholesaleMoq = cartValidationsGenerateRun({
    validation: { metafield: null },
    cart: {
      buyerIdentity: { customer: { hasTags: [{ tag: "wholesale-silver", hasTag: true }] } },
      cost: { subtotalAmount: { amount: "60.00" } },
      lines: [{ id: "gid://shopify/CartLine/1", quantity: 2, merchandise: { sku: "ROAST-12OZ" } }],
    },
  });
  assert.equal(badWholesaleMoq.operations.length, 1);
  assert.equal(badWholesaleMoq.operations[0].validationAdd.errors.length, 2);
});

test("Shopify Token Exchange + Admin GraphQL checkout function activation (/api/shopify/sync)", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tierflat-sync-"));
  const dataFile = path.join(tmpDir, "store.json");
  const apiKey = "client_key_sync";
  const apiSecret = "shpss_secret_sync";
  const calls = [];

  const mockFetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    calls.push({ url, body });
    if (String(url).endsWith("/admin/oauth/access_token")) {
      return { ok: true, json: async () => ({ access_token: "shpat_exchanged_123", scope: "write_discounts" }) };
    }
    if (String(body.query || "").includes("shopifyFunctions")) {
      return {
        ok: true,
        json: async () => ({
          data: {
            shopifyFunctions: {
              nodes: [
                { id: "fn-disc-1", title: "TierFlat Wholesale Pricing", apiType: "discounts" },
                { id: "fn-moq-1", title: "TierFlat Wholesale MOQ Validation", apiType: "cart_validations" },
              ],
            },
          },
        }),
      };
    }
    if (String(body.query || "").includes("discountAutomaticAppCreate")) {
      return {
        ok: true,
        json: async () => ({
          data: {
            discountAutomaticAppCreate: {
              automaticAppDiscount: { discountId: "gid://shopify/DiscountAutomaticNode/77", title: "TierFlat", status: "ACTIVE" },
              userErrors: [],
            },
          },
        }),
      };
    }
    if (String(body.query || "").includes("validationCreate")) {
      return {
        ok: true,
        json: async () => ({
          data: {
            validationCreate: {
              validation: { id: "gid://shopify/Validation/88", title: "TierFlat MOQ", enabled: true },
              userErrors: [],
            },
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ data: {} }) };
  };

  const srv = createServer({
    dataFile,
    shopifyApiKey: apiKey,
    shopifyApiSecret: apiSecret,
    oauthFetch: mockFetch,
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;

  try {
    const now = Math.floor(Date.now() / 1000);
    const jwt = makeSessionJwt(
      { aud: apiKey, dest: "https://01ft08-qt.myshopify.com", nbf: now - 10, exp: now + 300 },
      apiSecret
    );
    const res = await fetch(`${baseUrl}/api/shopify/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${jwt}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.sync.shop, "01ft08-qt.myshopify.com");
    assert.equal(data.sync.discountId, "gid://shopify/DiscountAutomaticNode/77");
    assert.equal(data.sync.validationId, "gid://shopify/Validation/88");
    assert.equal(data.sync.warnings.length, 0);
    assert.equal(calls.length, 4);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
