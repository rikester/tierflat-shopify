import fs from "node:fs";
import path from "node:path";
import { createInvoiceRecord } from "./invoices.js";

function defaultState() {
  return {
    tiers: [
      {
        id: "tier-silver",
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
        id: "tier-gold",
        name: "Gold Distributor",
        tag: "wholesale-gold",
        discountType: "percentage",
        value: 30,
        minSkuQuantity: 12,
        minOrderSubtotal: 500,
        appliesToSkus: [],
        priority: 20,
      },
    ],
    invoices: [
      createInvoiceRecord({
        buyerName: "Jordan Vance",
        buyerEmail: "purchasing@northstarretail.example",
        companyName: "Northstar Retail Group",
        vatId: "US-94-3829104",
        terms: "net_30",
        taxRatePct: 0,
        issueDate: "2026-12-15",
        items: [
          { sku: "ROAST-12OZ", description: "Single-Origin 12oz Bag (Wholesale Case)", quantity: 24, unitPrice: 11.2 },
          { sku: "MUG-CERAMIC", description: "Matte Ceramic Mug 12oz", quantity: 12, unitPrice: 9.5 },
        ],
      }),
    ],
  };
}

export class JsonStore {
  constructor(filePath) {
    this.filePath = path.resolve(filePath);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    if (!fs.existsSync(this.filePath)) {
      this.write(defaultState());
    }
  }

  read() {
    const raw = fs.readFileSync(this.filePath, "utf-8");
    return JSON.parse(raw);
  }

  write(data) {
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
    fs.renameSync(tmp, this.filePath);
  }
}
