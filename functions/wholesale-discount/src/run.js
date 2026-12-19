/**
 * Shopify Product Discount Function Engine (TierFlat B2B Wholesale)
 *
 * Pure function matching Shopify Functions JSON input/output contracts.
 * Zero variant duplication and zero theme code injection.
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

function skuMatches(lineSku, appliesToSkus) {
  if (!Array.isArray(appliesToSkus) || appliesToSkus.length === 0) return true;
  const sku = String(lineSku || "").trim().toLowerCase();
  return appliesToSkus.some((s) => String(s).trim().toLowerCase() === sku);
}

/**
 * Select the highest-priority matching tier for the buyer's customer tags,
 * then emit Shopify Product Discount targets for matching cart lines.
 */
export function runDiscountFunction(input, tiers = []) {
  const customer = input?.cart?.buyerIdentity?.customer;
  const buyerTags = normalizeTags(customer);

  if (buyerTags.size === 0 || !Array.isArray(tiers) || tiers.length === 0) {
    return { discountApplicationStrategy: "FIRST", discounts: [] };
  }

  const matchingTiers = tiers
    .filter((t) => t && t.tag && buyerTags.has(String(t.tag).trim().toLowerCase()))
    .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));

  if (matchingTiers.length === 0) {
    return { discountApplicationStrategy: "FIRST", discounts: [] };
  }

  const activeTier = matchingTiers[0];
  const lines = Array.isArray(input?.cart?.lines) ? input.cart.lines : [];
  const discounts = [];

  for (const line of lines) {
    const qty = Math.max(0, Number(line?.quantity || 0));
    if (qty <= 0) continue;

    const variant = line?.merchandise || {};
    if (!skuMatches(variant.sku, activeTier.appliesToSkus)) continue;

    const target = {
      cartLine: {
        id: line.id,
        quantity: qty,
      },
    };

    if (activeTier.discountType === "fixed_unit_price") {
      const unitList = Number(line?.cost?.amountPerQuantity?.amount || variant.price || 0);
      const targetPrice = Math.max(0, Number(activeTier.value || 0));
      const unitDiscount = Math.max(0, unitList - targetPrice);
      if (unitDiscount <= 0) continue;
      const totalDiscount = (unitDiscount * qty).toFixed(2);
      discounts.push({
        targets: [target],
        value: { fixedAmount: { amount: totalDiscount } },
        message: `${activeTier.name || activeTier.tag} ($${targetPrice.toFixed(2)}/ea)`,
      });
    } else {
      const pct = Math.max(0, Math.min(100, Number(activeTier.value || 0)));
      if (pct <= 0) continue;
      discounts.push({
        targets: [target],
        value: { percentage: { value: pct.toFixed(2) } },
        message: `${activeTier.name || activeTier.tag} (${pct}% off)`,
      });
    }
  }

  return {
    discountApplicationStrategy: "MAXIMUM",
    discounts,
  };
}
