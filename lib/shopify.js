import crypto from "node:crypto";

const SHOP_DOMAIN_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/;

export function isValidShopDomain(shop) {
  return typeof shop === "string" && SHOP_DOMAIN_RE.test(shop.trim());
}

export function normalizeShopDomain(shop) {
  if (!isValidShopDomain(shop)) return "";
  return shop.trim().toLowerCase();
}

export function buildFrameAncestorsCsp(shop) {
  const cleanShop = normalizeShopDomain(shop);
  if (cleanShop) {
    return `frame-ancestors https://${cleanShop} https://admin.shopify.com;`;
  }
  return "frame-ancestors 'none';";
}

export function escapeHtmlAttr(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function safeEqualString(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verify Shopify webhook X-Shopify-Hmac-Sha256 signature against raw body bytes.
 */
export function verifyWebhookHmac(rawBody, hmacHeader, apiSecret) {
  if (!apiSecret || !hmacHeader || !Buffer.isBuffer(rawBody)) return false;
  const headerVal = Array.isArray(hmacHeader) ? hmacHeader[0] : String(hmacHeader).trim();
  if (!headerVal) return false;
  const expected = crypto.createHmac("sha256", apiSecret).update(rawBody).digest("base64");
  return safeEqualString(expected, headerVal);
}

/**
 * Verify Shopify OAuth / App-launch query string HMAC.
 */
export function verifyQueryHmac(searchParams, apiSecret) {
  if (!apiSecret || !searchParams) return false;
  const receivedHmac = searchParams.get("hmac");
  if (!receivedHmac) return false;

  const entries = [];
  for (const [key, value] of searchParams.entries()) {
    if (key === "hmac" || key === "signature") continue;
    entries.push([key, value]);
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const message = entries.map(([k, v]) => `${k}=${v}`).join("&");
  const expected = crypto.createHmac("sha256", apiSecret).update(message).digest("hex");
  return safeEqualString(expected, receivedHmac.toLowerCase());
}

function base64UrlDecode(segment) {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + "=".repeat(padLen), "base64").toString("utf8");
}

function base64UrlEncode(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * Verify a Shopify App Bridge session token (HS256 JWT).
 */
export function verifySessionToken(token, apiKey, apiSecret, nowSec = Math.floor(Date.now() / 1000)) {
  if (!token || !apiKey || !apiSecret) {
    return { valid: false, reason: "missing_credentials_or_token" };
  }
  const parts = String(token).trim().split(".");
  if (parts.length !== 3) {
    return { valid: false, reason: "malformed_jwt" };
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(base64UrlDecode(headerB64));
    payload = JSON.parse(base64UrlDecode(payloadB64));
  } catch {
    return { valid: false, reason: "invalid_json" };
  }

  if (header?.alg !== "HS256") {
    return { valid: false, reason: "unsupported_alg" };
  }

  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = base64UrlEncode(
    crypto.createHmac("sha256", apiSecret).update(signingInput).digest()
  );

  if (!safeEqualString(expectedSig, signatureB64)) {
    return { valid: false, reason: "invalid_signature" };
  }

  if (payload.aud !== apiKey) {
    return { valid: false, reason: "invalid_audience" };
  }

  const clockSkewSec = 60;
  if (typeof payload.exp === "number" && nowSec > payload.exp + clockSkewSec) {
    return { valid: false, reason: "token_expired" };
  }
  if (typeof payload.nbf === "number" && nowSec + clockSkewSec < payload.nbf) {
    return { valid: false, reason: "token_not_yet_valid" };
  }

  let shop = "";
  if (typeof payload.dest === "string") {
    try {
      const destHost = new URL(payload.dest).hostname;
      shop = normalizeShopDomain(destHost);
    } catch {
      shop = "";
    }
  }

  return { valid: true, payload, shop };
}

/**
 * Inject Shopify App Bridge CDN tag and API key meta tag as the first tags in <head>.
 */
export function injectAppBridgeHtml(html, apiKey) {
  if (!apiKey) return html;
  const snippet = `<meta name="shopify-api-key" content="${escapeHtmlAttr(apiKey)}" />\n    <script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script>`;
  return html.replace(/<head>/i, `<head>\n    ${snippet}`);
}

const SHOPIFY_ADMIN_API_VERSION = "2026-10";

/**
 * Exchange an App Bridge session token (JWT) for an offline Shopify Admin API access token.
 */
export async function exchangeSessionTokenForOfflineToken({
  shop,
  sessionToken,
  apiKey,
  apiSecret,
  fetchImpl = fetch,
}) {
  const cleanShop = normalizeShopDomain(shop);
  if (!cleanShop || !sessionToken || !apiKey || !apiSecret) {
    throw new Error("Missing shop, session token, or Shopify API credentials for token exchange");
  }
  const res = await fetchImpl(`https://${cleanShop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_id: apiKey,
      client_secret: apiSecret,
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: sessionToken,
      subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
      requested_token_type: "urn:shopify:params:oauth:token-type:offline-access-token",
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Shopify token exchange failed (HTTP ${res.status}): ${errText.slice(0, 200)}`);
  }
  const data = await res.json();
  if (!data?.access_token) {
    throw new Error("Shopify token exchange response missing access_token");
  }
  return {
    accessToken: data.access_token,
    scope: data.scope || "",
  };
}

async function shopifyAdminGraphql(shop, accessToken, query, variables = {}, fetchImpl = fetch) {
  const cleanShop = normalizeShopDomain(shop);
  const res = await fetchImpl(`https://${cleanShop}/admin/api/${SHOPIFY_ADMIN_API_VERSION}/graphql.json`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Shopify-Access-Token": accessToken,
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Shopify Admin GraphQL HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }
  const payload = await res.json();
  if (Array.isArray(payload.errors) && payload.errors.length > 0) {
    throw new Error(`Shopify GraphQL error: ${payload.errors.map((e) => e.message).join("; ")}`);
  }
  return payload.data;
}

/**
 * Sync TierFlat wholesale tiers into live Shopify Functions (Discount + MOQ Validation)
 * via Shopify Admin GraphQL API using $app:tierflat / tiers-config metafields.
 */
export async function syncTierFlatFunctionsToShopify({
  shop,
  accessToken,
  tiers,
  existingIds = {},
  fetchImpl = fetch,
}) {
  const cleanShop = normalizeShopDomain(shop);
  if (!cleanShop || !accessToken) {
    throw new Error("Valid shop domain and Admin access token are required to sync Shopify Functions");
  }

  const fnData = await shopifyAdminGraphql(
    cleanShop,
    accessToken,
    `query TierFlatFunctions {
      shopifyFunctions(first: 25) {
        nodes { id title apiType }
      }
    }`,
    {},
    fetchImpl
  );
  const nodes = fnData?.shopifyFunctions?.nodes || [];
  const discountFn = nodes.find(
    (n) => /discount/i.test(String(n.apiType || "")) || /wholesale/i.test(String(n.title || ""))
  );
  const validationFn = nodes.find(
    (n) => /validation/i.test(String(n.apiType || "")) || /moq/i.test(String(n.title || ""))
  );

  const tiersJson = JSON.stringify(Array.isArray(tiers) ? tiers : []);
  const result = {
    shop: cleanShop,
    discountId: existingIds.discountId || null,
    validationId: existingIds.validationId || null,
    discountFunctionId: discountFn?.id || null,
    validationFunctionId: validationFn?.id || null,
    syncedAt: new Date().toISOString(),
    warnings: [],
  };

  // 1. Activate or update native Wholesale Discount Function
  if (discountFn?.id) {
    if (result.discountId) {
      const upd = await shopifyAdminGraphql(
        cleanShop,
        accessToken,
        `mutation UpdateTierFlatDiscount($id: ID!, $discount: DiscountAutomaticAppInput!) {
          discountAutomaticAppUpdate(id: $id, automaticAppDiscount: $discount) {
            automaticAppDiscount { discountId title status }
            userErrors { field message }
          }
        }`,
        {
          id: result.discountId,
          discount: {
            title: "TierFlat B2B Wholesale Pricing",
            metafields: [
              {
                namespace: "$app:tierflat",
                key: "tiers-config",
                type: "json",
                value: tiersJson,
              },
            ],
          },
        },
        fetchImpl
      );
      const errs = upd?.discountAutomaticAppUpdate?.userErrors || [];
      if (errs.length > 0) result.warnings.push(`Discount update: ${errs.map((e) => e.message).join("; ")}`);
    } else {
      const crt = await shopifyAdminGraphql(
        cleanShop,
        accessToken,
        `mutation CreateTierFlatDiscount($discount: DiscountAutomaticAppInput!) {
          discountAutomaticAppCreate(automaticAppDiscount: $discount) {
            automaticAppDiscount { discountId title status }
            userErrors { field message }
          }
        }`,
        {
          discount: {
            title: "TierFlat B2B Wholesale Pricing",
            functionId: discountFn.id,
            startsAt: new Date().toISOString(),
            discountClasses: ["PRODUCT"],
            combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: true },
            metafields: [
              {
                namespace: "$app:tierflat",
                key: "tiers-config",
                type: "json",
                value: tiersJson,
              },
            ],
          },
        },
        fetchImpl
      );
      const errs = crt?.discountAutomaticAppCreate?.userErrors || [];
      if (errs.length > 0) {
        result.warnings.push(`Discount create: ${errs.map((e) => e.message).join("; ")}`);
      } else {
        result.discountId = crt?.discountAutomaticAppCreate?.automaticAppDiscount?.discountId || null;
      }
    }
  } else {
    result.warnings.push("No deployed TierFlat discount function found on this shop.");
  }

  // 2. Activate or update native Cart & Checkout MOQ Validation Function
  if (validationFn?.id) {
    if (result.validationId) {
      const upd = await shopifyAdminGraphql(
        cleanShop,
        accessToken,
        `mutation UpdateTierFlatValidation($id: ID!, $validation: ValidationUpdateInput!) {
          validationUpdate(id: $id, validation: $validation) {
            validation { id title enabled }
            userErrors { field message }
          }
        }`,
        {
          id: result.validationId,
          validation: {
            title: "TierFlat Wholesale MOQ Validation",
            enable: true,
            blockOnFailure: false,
            metafields: [
              {
                namespace: "$app:tierflat",
                key: "tiers-config",
                type: "json",
                value: tiersJson,
              },
            ],
          },
        },
        fetchImpl
      );
      const errs = upd?.validationUpdate?.userErrors || [];
      if (errs.length > 0) result.warnings.push(`Validation update: ${errs.map((e) => e.message).join("; ")}`);
    } else {
      const crt = await shopifyAdminGraphql(
        cleanShop,
        accessToken,
        `mutation CreateTierFlatValidation($validation: ValidationCreateInput!) {
          validationCreate(validation: $validation) {
            validation { id title enabled }
            userErrors { field message }
          }
        }`,
        {
          validation: {
            functionId: validationFn.id,
            title: "TierFlat Wholesale MOQ Validation",
            enable: true,
            blockOnFailure: false,
            metafields: [
              {
                namespace: "$app:tierflat",
                key: "tiers-config",
                type: "json",
                value: tiersJson,
              },
            ],
          },
        },
        fetchImpl
      );
      const errs = crt?.validationCreate?.userErrors || [];
      if (errs.length > 0) {
        result.warnings.push(`Validation create: ${errs.map((e) => e.message).join("; ")}`);
      } else {
        result.validationId = crt?.validationCreate?.validation?.id || null;
      }
    }
  } else {
    result.warnings.push("No deployed TierFlat MOQ validation function found on this shop.");
  }

  return result;
}
