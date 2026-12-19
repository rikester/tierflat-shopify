import crypto from "node:crypto";

function roundCents(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function addDaysIso(isoDate, days) {
  const base = new Date(`${isoDate}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().slice(0, 10);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Create a Net-15 / Net-30 wholesale invoice record with VAT/tax calculation.
 */
export function createInvoiceRecord({
  buyerName = "Wholesale Buyer",
  buyerEmail = "",
  companyName = "",
  vatId = "",
  terms = "net_30",
  items = [],
  taxRatePct = 0,
  issueDate = new Date().toISOString().slice(0, 10),
}) {
  const normalizedItems = (Array.isArray(items) ? items : []).map((item) => {
    const qty = Math.max(1, Number(item?.quantity || 1));
    const unitPrice = roundCents(Math.max(0, Number(item?.unitPrice || 0)));
    const lineTotal = roundCents(qty * unitPrice);
    return {
      sku: String(item?.sku || "SKU").trim(),
      description: String(item?.description || "Wholesale Item").trim(),
      quantity: qty,
      unitPrice,
      lineTotal,
    };
  });

  const subtotal = roundCents(normalizedItems.reduce((sum, i) => sum + i.lineTotal, 0));
  const taxPct = Math.max(0, Math.min(50, Number(taxRatePct || 0)));
  const taxAmount = roundCents(subtotal * (taxPct / 100));
  const total = roundCents(subtotal + taxAmount);

  const termDays = terms === "net_15" ? 15 : 30;
  const dueDate = addDaysIso(issueDate, termDays);
  const stamp = issueDate.replace(/-/g, "");
  const rand = crypto.randomBytes(2).toString("hex").toUpperCase();

  return {
    id: crypto.randomUUID ? crypto.randomUUID() : `inv-${Date.now()}-${rand}`,
    invoiceNumber: `TF-${stamp}-${rand}`,
    buyerName: String(buyerName || "Wholesale Buyer").trim(),
    buyerEmail: String(buyerEmail || "").trim(),
    companyName: String(companyName || "").trim(),
    vatId: String(vatId || "").trim(),
    terms: terms === "net_15" ? "net_15" : "net_30",
    termLabel: terms === "net_15" ? "Net 15" : "Net 30",
    issueDate,
    dueDate,
    status: "issued",
    taxRatePct: taxPct,
    subtotal,
    taxAmount,
    total,
    items: normalizedItems,
  };
}

/**
 * Render a print-ready VAT/tax-compliant HTML invoice (1-click Save as PDF).
 */
export function renderInvoiceHtml(invoice, merchantName = "TierFlat Wholesale") {
  const rows = (invoice.items || [])
    .map(
      (i) => `
      <tr>
        <td>${escapeHtml(i.sku)}</td>
        <td>${escapeHtml(i.description)}</td>
        <td class="num">${i.quantity}</td>
        <td class="num">$${Number(i.unitPrice).toFixed(2)}</td>
        <td class="num">$${Number(i.lineTotal).toFixed(2)}</td>
      </tr>`
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Invoice ${escapeHtml(invoice.invoiceNumber)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; margin: 40px; line-height: 1.5; }
    .top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #e2e8f0; padding-bottom: 20px; margin-bottom: 24px; }
    h1 { margin: 0; font-size: 24px; }
    .meta { text-align: right; font-size: 14px; color: #334155; }
    .bill-to { margin-bottom: 24px; font-size: 14px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 10px 8px; text-align: left; font-size: 14px; }
    th { background: #f8fafc; font-weight: 600; }
    .num { text-align: right; }
    .totals { width: 280px; margin-left: auto; font-size: 14px; }
    .totals .row { display: flex; justify-content: space-between; padding: 5px 0; }
    .totals .grand { font-weight: 700; font-size: 17px; border-top: 2px solid #0f172a; margin-top: 6px; padding-top: 8px; }
    .print-btn { background: #0f172a; color: #fff; border: 0; padding: 9px 16px; border-radius: 6px; cursor: pointer; font-weight: 600; margin-bottom: 20px; }
    @media print { .print-btn { display: none; } body { margin: 16px; } }
  </style>
</head>
<body>
  <button class="print-btn" onclick="window.print()">Print / Save as PDF</button>
  <div class="top">
    <div>
      <h1>${escapeHtml(merchantName)}</h1>
      <div>B2B Wholesale Invoice</div>
    </div>
    <div class="meta">
      <div><strong>Invoice #:</strong> ${escapeHtml(invoice.invoiceNumber)}</div>
      <div><strong>Terms:</strong> ${escapeHtml(invoice.termLabel)}</div>
      <div><strong>Issued:</strong> ${escapeHtml(invoice.issueDate)}</div>
      <div><strong>Due Date:</strong> ${escapeHtml(invoice.dueDate)}</div>
      <div><strong>Status:</strong> ${escapeHtml(String(invoice.status || "issued").toUpperCase())}</div>
    </div>
  </div>
  <div class="bill-to">
    <strong>Bill To:</strong><br />
    ${escapeHtml(invoice.companyName || invoice.buyerName)}<br />
    ${escapeHtml(invoice.buyerName)}${invoice.buyerEmail ? ` (${escapeHtml(invoice.buyerEmail)})` : ""}<br />
    ${invoice.vatId ? `VAT / Tax ID: ${escapeHtml(invoice.vatId)}` : ""}
  </div>
  <table>
    <thead>
      <tr>
        <th>SKU</th>
        <th>Description</th>
        <th class="num">Qty</th>
        <th class="num">Unit Price</th>
        <th class="num">Total</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="totals">
    <div class="row"><span>Subtotal</span><span>$${Number(invoice.subtotal).toFixed(2)}</span></div>
    <div class="row"><span>Tax / VAT (${Number(invoice.taxRatePct).toFixed(1)}%)</span><span>$${Number(invoice.taxAmount).toFixed(2)}</span></div>
    <div class="row grand"><span>Amount Due</span><span>$${Number(invoice.total).toFixed(2)}</span></div>
  </div>
</body>
</html>`;
}
