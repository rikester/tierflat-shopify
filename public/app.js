const $ = (id) => document.getElementById(id);

async function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (window.shopify && typeof window.shopify.idToken === "function") {
    try {
      const token = await window.shopify.idToken();
      if (token) headers.set("Authorization", `Bearer ${token}`);
    } catch {
      // Standalone or non-embedded preview mode
    }
  }
  return fetch(url, { ...options, headers });
}

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

async function refreshHealth() {
  const res = await apiFetch("/api/health");
  const data = await res.json();
  $("healthPill").textContent = data.ok
    ? `Online • ${data.tiersCount} Tiers • ${data.invoicesCount} Invoices`
    : "Offline";
}

async function refreshTiers() {
  const res = await apiFetch("/api/tiers");
  const { tiers } = await res.json();
  const root = $("tiersList");
  root.replaceChildren();

  for (const t of tiers) {
    const card = document.createElement("div");
    card.className = "item-card";

    const info = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = `${t.name} (${t.tag})`;
    const meta = document.createElement("div");
    meta.className = "item-meta";
    const disc = t.discountType === "fixed_unit_price" ? `$${t.value}/unit` : `${t.value}% off`;
    meta.textContent = `${disc} • SKU MOQ: ${t.minSkuQuantity} • Min Order: $${t.minOrderSubtotal}`;
    info.append(title, meta);

    const del = document.createElement("button");
    del.className = "btn-sm danger";
    del.textContent = "Delete";
    del.addEventListener("click", async () => {
      await apiFetch(`/api/tiers/${encodeURIComponent(t.id)}`, { method: "DELETE" });
      await refreshTiers();
      await refreshHealth();
    });

    card.append(info, del);
    root.appendChild(card);
  }
}

async function refreshInvoices() {
  const res = await apiFetch("/api/invoices");
  const { invoices } = await res.json();
  const root = $("invoicesList");
  root.replaceChildren();

  for (const inv of invoices) {
    const card = document.createElement("div");
    card.className = "item-card";

    const info = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = `${inv.invoiceNumber} — ${inv.companyName || inv.buyerName}`;
    const meta = document.createElement("div");
    meta.className = "item-meta";
    meta.textContent = `${inv.termLabel} • Due ${inv.dueDate} • $${Number(inv.total).toFixed(2)} • ${inv.status.toUpperCase()}`;
    info.append(title, meta);

    const actions = document.createElement("div");
    actions.className = "actions";

    const view = document.createElement("a");
    view.className = "btn-sm";
    view.href = `/api/invoices/${encodeURIComponent(inv.id)}/html`;
    view.target = "_blank";
    view.textContent = "PDF / Print";

    const toggle = document.createElement("button");
    toggle.className = "btn-sm";
    toggle.textContent = inv.status === "paid" ? "Mark Issued" : "Mark Paid";
    toggle.addEventListener("click", async () => {
      await apiFetch(`/api/invoices/${encodeURIComponent(inv.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: inv.status === "paid" ? "issued" : "paid" }),
      });
      await refreshInvoices();
    });

    actions.append(view, toggle);
    card.append(info, actions);
    root.appendChild(card);
  }
}

$("tierForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  await apiFetch("/api/tiers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: $("tierName").value,
      tag: $("tierTag").value,
      discountType: $("tierType").value,
      value: Number($("tierValue").value),
      minSkuQuantity: Number($("tierMoq").value),
      minOrderSubtotal: Number($("tierMinSub").value),
    }),
  });
  e.target.reset();
  await refreshTiers();
  await refreshHealth();
});

$("runSimBtn").addEventListener("click", async () => {
  const res = await apiFetch("/api/simulate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      customerTag: $("simTag").value,
      lines: [
        {
          sku: $("simSku").value,
          quantity: Number($("simQty").value),
          price: Number($("simPrice").value),
        },
      ],
    }),
  });
  const data = await res.json();
  $("simOutput").textContent = JSON.stringify(data, null, 2);
});

$("invoiceForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  await apiFetch("/api/invoices", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      companyName: $("invCompany").value,
      buyerName: $("invBuyer").value,
      buyerEmail: $("invEmail").value,
      vatId: $("invVat").value,
      terms: $("invTerms").value,
      taxRatePct: Number($("invTax").value),
      items: [
        {
          sku: $("invSku").value,
          description: "Wholesale Order Line",
          quantity: Number($("invQty").value),
          unitPrice: Number($("invPrice").value),
        },
      ],
    }),
  });
  await refreshInvoices();
  await refreshHealth();
});

const params = new URLSearchParams(window.location.search);
const shopParam = params.get("shop") || "";
const initialTab = params.get("tab");
if (initialTab && $(`tab-${initialTab}`)) {
  document.querySelectorAll(".tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === initialTab);
  });
  document.querySelectorAll(".panel").forEach((p) => {
    p.classList.toggle("active", p.id === `tab-${initialTab}`);
  });
}

if ($("syncShopifyBtn")) {
  $("syncShopifyBtn").addEventListener("click", async () => {
    const statusEl = $("syncStatus");
    statusEl.textContent = "Syncing wholesale tiers to native Shopify Functions...";
    try {
      const res = await apiFetch("/api/shopify/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shop: shopParam }),
      });
      const data = await res.json();
      if (!res.ok) {
        statusEl.textContent = data.error || "Sync unavailable outside Shopify Admin.";
        return;
      }
      const warn = data.sync?.warnings?.length ? ` (${data.sync.warnings.join("; ")})` : "";
      statusEl.textContent = `Synced to ${data.sync.shop} • Discount: ${data.sync.discountId || "pending"} • MOQ: ${data.sync.validationId || "pending"}${warn}`;
    } catch (err) {
      statusEl.textContent = `Sync failed: ${err.message}`;
    }
  });
}

// Trigger App Bridge session handshake when running embedded inside Shopify Admin
apiFetch("/api/session").catch(() => {});
refreshHealth();
refreshTiers();
refreshInvoices();

if (params.get("autorun") === "1") {
  $("runSimBtn").click();
}
