import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { runDiscountFunction } from "../functions/wholesale-discount/src/run.js";
import { runMoqValidation } from "../functions/moq-validation/src/run.js";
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
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
