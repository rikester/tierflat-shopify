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
  return "frame-ancestors https://*.myshopify.com https://admin.shopify.com;";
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
