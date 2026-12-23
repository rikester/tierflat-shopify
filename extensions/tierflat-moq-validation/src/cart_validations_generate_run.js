const DEFAULT_TIERS = [
  {
    name: "Silver Wholesale",
    tag: "wholesale-silver",
    minSkuQuantity: 6,
    minOrderSubtotal: 250,
    priority: 10,
  },
  {
    name: "Gold Distributor",
    tag: "wholesale-gold",
    minSkuQuantity: 12,
    minOrderSubtotal: 500,
    priority: 20,
  },
  {
    name: "Platinum Partner",
    tag: "wholesale-platinum",
    minSkuQuantity: 24,
    minOrderSubtotal: 1000,
    priority: 30,
  },
];

function parseTiers(rawValue) {
  if (!rawValue) return DEFAULT_TIERS;
  try {
    const parsed = JSON.parse(rawValue);
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    // Fall back to default wholesale MOQ rules
  }
  return DEFAULT_TIERS;
}

export function cartValidationsGenerateRun(input) {
  const hasTags = input?.cart?.buyerIdentity?.customer?.hasTags || [];
  const buyerTags = new Set(
    hasTags
      .filter((entry) => entry && entry.hasTag && entry.tag)
      .map((entry) => String(entry.tag).trim().toLowerCase())
  );

  // Retail shoppers (no wholesale tag) are always exempt from MOQ rules
  if (buyerTags.size === 0) {
    return { operations: [] };
  }

  const tiers = parseTiers(input?.validation?.metafield?.value);
  const matchingTiers = tiers
    .filter((t) => t && t.tag && buyerTags.has(String(t.tag).trim().toLowerCase()))
    .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));

  if (matchingTiers.length === 0) {
    return { operations: [] };
  }

  const activeTier = matchingTiers[0];
  const errors = [];
  const lines = input?.cart?.lines || [];

  const skuMoq = Math.max(0, Number(activeTier.minSkuQuantity || 0));
  if (skuMoq > 1) {
    for (const line of lines) {
      const qty = Math.max(0, Number(line?.quantity || 0));
      const sku = line?.merchandise?.sku || line?.id || "item";
      if (qty > 0 && qty < skuMoq) {
        errors.push({
          message: `Wholesale tier "${activeTier.name || activeTier.tag}" requires a minimum quantity of ${skuMoq} for SKU ${sku} (currently ${qty}).`,
          target: "$.cart",
        });
      }
    }
  }

  const minSubtotal = Math.max(0, Number(activeTier.minOrderSubtotal || 0));
  if (minSubtotal > 0) {
    const subtotal = Number(input?.cart?.cost?.subtotalAmount?.amount || 0);
    if (subtotal < minSubtotal) {
      errors.push({
        message: `Wholesale tier "${activeTier.name || activeTier.tag}" requires a minimum order subtotal of $${minSubtotal.toFixed(2)} (current subtotal: $${subtotal.toFixed(2)}).`,
        target: "$.cart",
      });
    }
  }

  if (errors.length === 0) {
    return { operations: [] };
  }

  return {
    operations: [
      {
        validationAdd: {
          errors,
        },
      },
    ],
  };
}
