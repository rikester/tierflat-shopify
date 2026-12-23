const DEFAULT_TIERS = [
  {
    name: "Silver Wholesale",
    tag: "wholesale-silver",
    discountType: "percentage",
    value: 20,
    appliesToSkus: [],
    priority: 10,
  },
  {
    name: "Gold Distributor",
    tag: "wholesale-gold",
    discountType: "percentage",
    value: 30,
    appliesToSkus: [],
    priority: 20,
  },
  {
    name: "Platinum Partner",
    tag: "wholesale-platinum",
    discountType: "percentage",
    value: 35,
    appliesToSkus: [],
    priority: 30,
  },
];

function parseTiers(rawValue) {
  if (!rawValue) return DEFAULT_TIERS;
  try {
    const parsed = JSON.parse(rawValue);
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    // Fall back to default wholesale tiers
  }
  return DEFAULT_TIERS;
}

function skuMatches(lineSku, appliesToSkus) {
  if (!Array.isArray(appliesToSkus) || appliesToSkus.length === 0) return true;
  const sku = String(lineSku || "").trim().toLowerCase();
  return appliesToSkus.some((s) => String(s).trim().toLowerCase() === sku);
}

export function cartLinesDiscountsGenerateRun(input) {
  const classes = input?.discount?.discountClasses || [];
  if (!classes.includes("PRODUCT")) {
    return { operations: [] };
  }

  const hasTags = input?.cart?.buyerIdentity?.customer?.hasTags || [];
  const buyerTags = new Set(
    hasTags
      .filter((entry) => entry && entry.hasTag && entry.tag)
      .map((entry) => String(entry.tag).trim().toLowerCase())
  );

  // Retail shoppers (no wholesale tag) are never discounted
  if (buyerTags.size === 0) {
    return { operations: [] };
  }

  const tiers = parseTiers(input?.discount?.metafield?.value);
  const matchingTiers = tiers
    .filter((t) => t && t.tag && buyerTags.has(String(t.tag).trim().toLowerCase()))
    .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));

  if (matchingTiers.length === 0) {
    return { operations: [] };
  }

  const activeTier = matchingTiers[0];
  const lines = input?.cart?.lines || [];
  const candidates = [];

  for (const line of lines) {
    const qty = Math.max(0, Number(line?.quantity || 0));
    if (qty <= 0) continue;

    const sku = line?.merchandise?.sku || "";
    if (!skuMatches(sku, activeTier.appliesToSkus)) continue;

    const target = {
      cartLine: {
        id: line.id,
        quantity: qty,
      },
    };

    if (activeTier.discountType === "fixed_unit_price") {
      const unitList = Number(line?.cost?.amountPerQuantity?.amount || 0);
      const targetPrice = Math.max(0, Number(activeTier.value || 0));
      const unitDiscount = Math.max(0, unitList - targetPrice);
      if (unitDiscount <= 0) continue;
      candidates.push({
        message: `${activeTier.name || activeTier.tag} ($${targetPrice.toFixed(2)}/ea)`,
        targets: [target],
        value: {
          fixedAmount: {
            amount: (unitDiscount * qty).toFixed(2),
          },
        },
      });
    } else {
      const pct = Math.max(0, Math.min(100, Number(activeTier.value || 0)));
      if (pct <= 0) continue;
      candidates.push({
        message: `${activeTier.name || activeTier.tag} (${pct}% off)`,
        targets: [target],
        value: {
          percentage: {
            value: pct,
          },
        },
      });
    }
  }

  if (candidates.length === 0) {
    return { operations: [] };
  }

  return {
    operations: [
      {
        productDiscountsAdd: {
          candidates,
          selectionStrategy: "ALL",
        },
      },
    ],
  };
}
