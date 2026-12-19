/**
 * Shopify Cart & Checkout Validation Function Engine (TierFlat B2B MOQ)
 *
 * Enforces per-SKU Minimum Order Quantities (MOQ) and minimum wholesale order
 * subtotals for tagged wholesale buyers. Retail shoppers are always exempt.
 */

function normalizeTags(customer) {
  if (!customer) return new Set();
  const tags = new Set();
  if (Array.isArray(customer.tags)) {
    for (const t of customer.tags) {
      if (t) tags.add(String(t).trim().toLowerCase());
    }
  }
  if (Array.isArray(customer.hasTags)) {
    for (const entry of customer.hasTags) {
      if (entry && entry.hasTag && entry.tag) {
        tags.add(String(entry.tag).trim().toLowerCase());
      }
    }
  }
  return tags;
}

export function runMoqValidation(input, tiers = []) {
  const customer = input?.cart?.buyerIdentity?.customer;
  const buyerTags = normalizeTags(customer);

  if (buyerTags.size === 0 || !Array.isArray(tiers) || tiers.length === 0) {
    return { errors: [] };
  }

  const matchingTiers = tiers
    .filter((t) => t && t.tag && buyerTags.has(String(t.tag).trim().toLowerCase()))
    .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));

  if (matchingTiers.length === 0) {
    return { errors: [] };
  }

  const activeTier = matchingTiers[0];
  const errors = [];
  const lines = Array.isArray(input?.cart?.lines) ? input.cart.lines : [];

  const skuMoq = Math.max(0, Number(activeTier.minSkuQuantity || 0));
  if (skuMoq > 1) {
    for (const line of lines) {
      const qty = Math.max(0, Number(line?.quantity || 0));
      const sku = line?.merchandise?.sku || line?.id || "item";
      if (qty > 0 && qty < skuMoq) {
        errors.push({
          localizedMessage: `Wholesale tier "${activeTier.name || activeTier.tag}" requires a minimum quantity of ${skuMoq} for SKU ${sku} (currently ${qty}).`,
          target: "cart",
        });
      }
    }
  }

  const minSubtotal = Math.max(0, Number(activeTier.minOrderSubtotal || 0));
  if (minSubtotal > 0) {
    let subtotal = Number(input?.cart?.cost?.subtotalAmount?.amount);
    if (!Number.isFinite(subtotal)) {
      subtotal = lines.reduce((acc, line) => {
        const qty = Math.max(0, Number(line?.quantity || 0));
        const price = Number(line?.cost?.amountPerQuantity?.amount || line?.merchandise?.price || 0);
        return acc + qty * price;
      }, 0);
    }
    if (subtotal < minSubtotal) {
      errors.push({
        localizedMessage: `Wholesale tier "${activeTier.name || activeTier.tag}" requires a minimum order subtotal of $${minSubtotal.toFixed(2)} (current subtotal: $${subtotal.toFixed(2)}).`,
        target: "cart",
      });
    }
  }

  return { errors };
}
