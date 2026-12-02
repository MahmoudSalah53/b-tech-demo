/**
 * LiveKit RPC method handlers for B.TECH voice assistant (نوف).
 * Registered via `room.registerRpcMethod` in agent-client.tsx.
 * All payloads and replies follow the B.TECH website RPC contract (JSON strings).
 */

import type { RpcInvocationData } from "livekit-client";
import SiteAutomation from "@/utils/siteAutomation";

declare global {
  interface Window {
    __iframeMode: boolean;
    __executeParentAction: (
      action: string,
      data: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
    __btechShowProducts?: (payload: Record<string, unknown>) => boolean;
    __btechOpenCart?: () =>
      | Promise<{ ok: boolean; reason?: string } | boolean>
      | { ok: boolean; reason?: string }
      | boolean;
    __btechClosePanel?: (
      panel: string,
    ) =>
      | Promise<{ ok: boolean; reason?: string } | boolean>
      | { ok: boolean; reason?: string }
      | boolean;
    __btechRefreshStore?: (hint?: { totalQuantity?: number }) => void;
    __btechSetLocation?: (
      region: { id: number; nameEn: string; nameAr: string },
      district: { id: number; nameEn: string; nameAr: string } | null,
    ) => boolean;
    __showEraCodaCheckoutModal?: (lang?: string) => void;
    __btechCurrentUrl?: string;
  }
}

function parsePayload(data: { payload?: string | unknown }): Record<string, unknown> {
  if (!data || data.payload === undefined || data.payload === null || data.payload === "") {
    return {};
  }
  if (typeof data.payload === "string") {
    try {
      const parsed = JSON.parse(data.payload);
      return parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : { value: parsed };
    } catch {
      return { value: data.payload };
    }
  }
  if (typeof data.payload === "object") {
    return data.payload as Record<string, unknown>;
  }
  return {};
}

const isIframeMode = (): boolean =>
  typeof window !== "undefined" && window.__iframeMode === true;

function detectActiveLang(hintUrl?: string): "ar" | "en" {
  // Prefer the shopper's current browsing language first so a catalogue product path
  // like "/en/p/<slug>" doesn't unexpectedly flip an Arabic session to English.
  if (typeof window !== "undefined") {
    const iframeDomUrl = window.__iframeDOMData?.url || "";
    if (/\/en(?:\/|$|\?)/i.test(iframeDomUrl)) return "en";
    if (/\/ar(?:\/|$|\?)/i.test(iframeDomUrl)) return "ar";
    if (/^\/en(?:\/|$)/i.test(window.location.pathname)) return "en";
    if (/^\/ar(?:\/|$)/i.test(window.location.pathname)) return "ar";
  }
  const fromHint = String(hintUrl || "");
  if (/^\/en(?:\/|$|\?)/i.test(fromHint) || /btech\.com\/en(?:\/|$|\?)/i.test(fromHint)) {
    return "en";
  }
  if (/^\/ar(?:\/|$|\?)/i.test(fromHint) || /btech\.com\/ar(?:\/|$|\?)/i.test(fromHint)) {
    return "ar";
  }
  return "ar";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractProductSegmentFromUrl(rawUrl: string): string {
  if (!rawUrl) return "";
  const m = rawUrl.match(/\/p\/([^/?#]+)/i);
  if (!m?.[1]) return "";
  try {
    return decodeURIComponent(m[1]).trim();
  } catch {
    return m[1].trim();
  }
}

function extractCategoryPathFromUrl(rawUrl: string): string {
  if (!rawUrl) return "";
  const m = rawUrl.match(/\/c\/([^?#]+)/i);
  if (!m?.[1]) return "";
  return m[1]
    .split("/")
    .map((seg) => {
      try {
        return decodeURIComponent(seg).trim();
      } catch {
        return seg.trim();
      }
    })
    .filter(Boolean)
    .join("/");
}

function encodePathSegments(pathStr: string): string {
  return pathStr
    .split("/")
    .map((seg) => seg.trim())
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function normalizeCartPayload(rawCart: unknown): {
  items: Array<{ product_id: string; sku: string; quantity: number; price?: number }>;
  favourites: Array<{ product_id: string }>;
} | null {
  if (!rawCart || typeof rawCart !== "object") return null;
  const obj = rawCart as Record<string, unknown>;
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const rawFavs = Array.isArray(obj.favourites) ? obj.favourites : [];

  const items = rawItems
    .map((it) => {
      if (!it || typeof it !== "object") return null;
      const rec = it as Record<string, unknown>;
      const product_id = String(rec.product_id || "").trim();
      const sku = String(rec.sku || product_id).trim();
      const qtyNum = Number(rec.quantity);
      const quantity = Number.isFinite(qtyNum) && qtyNum > 0 ? Math.round(qtyNum) : 1;
      const priceNum = rec.price !== undefined && rec.price !== null ? Number(rec.price) : NaN;
      if (!product_id && !sku) return null;
      return {
        product_id: product_id || sku,
        sku: sku || product_id,
        quantity,
        ...(Number.isFinite(priceNum) ? { price: priceNum } : {}),
      };
    })
    .filter((x): x is { product_id: string; sku: string; quantity: number; price?: number } => x !== null);

  const favourites = rawFavs
    .map((f) => {
      if (!f || typeof f !== "object") return null;
      const pid = String((f as Record<string, unknown>).product_id || "").trim();
      return pid ? { product_id: pid } : null;
    })
    .filter((x): x is { product_id: string } => x !== null);

  return { items, favourites };
}

/**
 * Strictly formats an action RPC reply per the B.TECH assistant contract:
 * - Success MUST be exact boolean `"ok": true` with NO `"error"` field.
 * - Failure MUST be exact boolean `"ok": false` with `"reason"` and optional `"message"`, NO `"error"` field.
 */
function formatActionReply(
  raw: Record<string, unknown> | null | undefined,
  defaultFailReason: string,
  options: { includeCart?: boolean } = {},
): string {
  const rec = raw && typeof raw === "object" ? raw : {};
  const hasErrorKey = typeof rec.error === "string" && rec.error.trim().length > 0;

  if (rec.ok === true && !hasErrorKey) {
    const out: Record<string, unknown> = { ok: true };
    if (options.includeCart && rec.cart) {
      const normalizedCart = normalizeCartPayload(rec.cart);
      if (normalizedCart) {
        out.cart = normalizedCart;
      }
    }
    return JSON.stringify(out);
  }

  const reason = String(rec.reason || defaultFailReason).trim() || defaultFailReason;
  const msg = typeof rec.message === "string" && rec.message.trim() ? rec.message.trim() : undefined;
  return JSON.stringify({
    ok: false,
    reason,
    ...(msg ? { message: msg } : {}),
  });
}

function isCheckoutTarget(page?: string, url?: string): boolean {
  if (String(page || "").toLowerCase() === "checkout") return true;
  return /(?:^|\/)checkout(?:\/|\?|#|$)/i.test(String(url || ""));
}

async function runParentAction(
  action: string,
  data: Record<string, unknown>,
  fallbackExecutor?: () => Promise<Record<string, unknown>> | Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (isIframeMode() && typeof window.__executeParentAction === "function") {
    return window.__executeParentAction(action, data);
  }
  if (fallbackExecutor) {
    return await fallbackExecutor();
  }
  return { ok: false, reason: "bridge_unavailable" };
}

async function callBtechRpcServer(
  action: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  // Always route through the parent Host Shell in iframe mode so cookies, UI refresh,
  // and localStorage updates execute in the same browsing context as #btech-live-frame.
  if (isIframeMode() && typeof window.__executeParentAction === "function") {
    const res = await window.__executeParentAction("btech_rpc", {
      rpcAction: action,
      payload,
    });
    // Strip bridge wrapper keys so the reply matches the AI RPC schema cleanly
    const clean = { ...res };
    if (
      action === "get_cart" ||
      action === "get_locations" ||
      action === "get_prices"
    ) {
      delete clean.success;
      delete clean.ok;
    } else {
      delete clean.success;
    }
    return clean;
  }

  const res = await fetch("/api/btech-rpc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ action, payload }),
  });
  const data = (await res.json()) as Record<string, unknown>;

  if (
    data.ok === true &&
    typeof window !== "undefined" &&
    (action === "add_to_cart" ||
      action === "update_cart_quantity" ||
      action === "remove_from_cart" ||
      action === "add_to_favourites" ||
      action === "remove_from_favourites")
  ) {
    const cartItems = (data.cart as { items?: Array<{ quantity?: number }> } | undefined)?.items;
    const totalQuantity = Array.isArray(cartItems)
      ? cartItems.reduce((sum, it) => sum + (Number(it?.quantity) || 0), 0)
      : undefined;
    const hint = typeof totalQuantity === "number" ? { totalQuantity } : undefined;
    window.__btechRefreshStore?.(hint);
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "btech-refresh-store", hint }, "*");
    }
  }

  if (action === "set_location" && data.ok === true && typeof window !== "undefined") {
    const region = data.region as { id: number; nameEn: string; nameAr: string } | undefined;
    const district =
      (data.district as { id: number; nameEn: string; nameAr: string } | null | undefined) ??
      null;
    if (region) {
      window.__btechSetLocation?.(region, district);
    }
    return { ok: true };
  }

  return data;
}

function resolveBtechNavigateUrl(payload: Record<string, unknown>): {
  mode: "checkout" | "cart" | "url";
  url?: string;
  lang: "ar" | "en";
  needsProductSlugResolve?: boolean;
} {
  const rawUrl = String(payload.url ?? payload.route ?? "").trim();
  const page = String(payload.page ?? "").trim().toLowerCase();
  const lang = detectActiveLang(rawUrl);

  if (isCheckoutTarget(page, rawUrl)) {
    return { mode: "checkout", lang };
  }

  if (page === "cart" || /(?:^|\/)cart(?:\/|\?|#|$)/i.test(rawUrl)) {
    return { mode: "cart", url: `/${lang}?cart=open`, lang };
  }

  if (page === "home") {
    return { mode: "url", url: `/${lang}`, lang };
  }

  if (page === "product" || /\/p\/[^/?#]+/i.test(rawUrl)) {
    const explicitSlug = String(payload.slug || "").trim();
    const urlSeg = extractProductSegmentFromUrl(rawUrl);
    const productId = String(payload.product_id || "").trim();
    const sku = String(payload.sku || "").trim();

    // Preserve any existing ?offering_id= if present on rawUrl
    let offeringQuery = "";
    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl, "https://btech.com");
        const off = parsed.searchParams.get("offering_id");
        if (off) offeringQuery = `?offering_id=${encodeURIComponent(off)}`;
      } catch {
        // ignore
      }
    }

    // B.TECH product pages require the product `slug` (not UUID `product_id`, which 404s for most products).
    if (explicitSlug && !UUID_RE.test(explicitSlug)) {
      return {
        mode: "url",
        url: `/${lang}/p/${encodeURIComponent(explicitSlug)}${offeringQuery}`,
        lang,
      };
    }
    if (urlSeg && !UUID_RE.test(urlSeg)) {
      return {
        mode: "url",
        url: `/${lang}/p/${encodeURIComponent(urlSeg)}${offeringQuery}`,
        lang,
      };
    }

    const fallbackSeg = explicitSlug || urlSeg || productId || sku;
    if (fallbackSeg) {
      return {
        mode: "url",
        url: `/${lang}/p/${encodeURIComponent(fallbackSeg)}${offeringQuery}`,
        lang,
        needsProductSlugResolve: true,
      };
    }
  }

  if (page === "search" || /(?:^|\/)(?:search|s)(?:\/|\?|#|$)/i.test(rawUrl)) {
    let query = String(payload.query || "").trim();
    if (!query && rawUrl) {
      try {
        const u = new URL(rawUrl, "https://btech.com");
        query = (u.searchParams.get("q") || "").trim();
      } catch {
        // ignore
      }
    }
    const target = query
      ? `/${lang}/s?q=${encodeURIComponent(query)}`
      : `/${lang}/s`;
    return { mode: "url", url: target, lang };
  }

  if (page === "category" || /\/c\/[^?#]+/i.test(rawUrl)) {
    const urlCategoryPath = extractCategoryPathFromUrl(rawUrl);
    const payloadCategory = String(payload.category || "").trim();
    // Prefer nested category path from rawUrl (e.g. "large-home-appliances/refrigerators") when available
    const chosenCategory =
      urlCategoryPath && urlCategoryPath.includes("/")
        ? urlCategoryPath
        : payloadCategory || urlCategoryPath;
    if (chosenCategory) {
      return {
        mode: "url",
        url: `/${lang}/c/${encodePathSegments(chosenCategory)}`,
        lang,
      };
    }
  }

  if (
    page === "favourites" ||
    page === "wishlist" ||
    /(?:^|\/)wishlist(?:\/|\?|#|$)/i.test(rawUrl)
  ) {
    return { mode: "url", url: `/${lang}/account/wishlist`, lang };
  }

  if (rawUrl) {
    return { mode: "url", url: rawUrl, lang };
  }

  return { mode: "url", url: `/${lang}`, lang };
}

export const rpcHandlers = {
  // ===== Required B.TECH Voice Assistant RPCs =====

  navigate: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      const resolved = resolveBtechNavigateUrl(payload);
      console.log("[NAVIGATE RPC] Resolved:", resolved, "from payload:", payload);

      if (resolved.mode === "checkout") {
        if (typeof window !== "undefined") {
          try {
            window.parent?.postMessage(
              { type: "btech-demo-checkout-blocked", lang: resolved.lang },
              "*",
            );
            window.__showEraCodaCheckoutModal?.(resolved.lang);
          } catch {
            // ignore
          }
        }
        return JSON.stringify({
          ok: false,
          reason: "demo_mode",
          message:
            resolved.lang === "ar"
              ? "هذه بيئة عرض وتجربة تقنية فقط ولا يمكن إتمام الدفع أو الشراء هنا. لإتمام الطلب يُرجى زيارة موقع بي.تك الرسمي btech.com."
              : "This is a technical demo environment by EraCoda. Real checkout is disabled here — please visit btech.com to complete your order.",
        });
      }

      if (resolved.mode === "cart") {
        const res = await runParentAction("open_cart", { lang: resolved.lang }, async () => {
          if (typeof window.__btechOpenCart === "function") {
            const r = await window.__btechOpenCart();
            return typeof r === "boolean"
              ? { ok: r, ...(r ? {} : { reason: "drawer_did_not_open" }) }
              : r;
          }
          return { ok: false, reason: "cart_unavailable" };
        });
        if (res.ok === true) {
          return JSON.stringify({ ok: true });
        }
        return JSON.stringify({
          ok: false,
          reason: String(res.reason || res.error || "drawer_did_not_open"),
        });
      }

      let targetUrl = resolved.url || `/${resolved.lang}`;

      // When only a UUID product_id (or sku) was provided without a real slug, resolve B.TECH's real slug
      // so we never navigate to a broken /p/<uuid> page.
      if (resolved.needsProductSlugResolve) {
        try {
          const prodInfo = await callBtechRpcServer("resolve_product", payload);
          const resolvedSlug =
            prodInfo && typeof prodInfo.slug === "string" && prodInfo.slug.trim()
              ? prodInfo.slug.trim()
              : "";
          if (resolvedSlug) {
            targetUrl = `/${resolved.lang}/p/${encodeURIComponent(resolvedSlug)}`;
            console.log("[NAVIGATE RPC] Resolved product UUID → slug:", targetUrl);
          }
        } catch (err) {
          console.warn("[NAVIGATE RPC] Product slug resolve fallback failed:", err);
        }
      }

      const res = await runParentAction("navigate", { url: targetUrl }, () => {
        const ok = SiteAutomation.navigate(targetUrl);
        return { ok, success: ok };
      });

      const ok = (res.ok === true || res.success === true) && !res.error;
      if (ok) {
        return JSON.stringify({ ok: true });
      }
      const failMsg = typeof res.message === "string" && res.message.trim() ? res.message.trim() : undefined;
      return JSON.stringify({
        ok: false,
        reason: String(res.reason || "navigation_failed"),
        ...(failMsg ? { message: failMsg } : {}),
      });
    } catch (error) {
      console.error("[NAVIGATE RPC] Error:", error);
      return JSON.stringify({
        ok: false,
        reason: "navigation_failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },

  close_panel: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      const panel = String(payload.panel || "popup").trim().toLowerCase();
      console.log("[CLOSE_PANEL RPC] payload:", payload);
      const res = await runParentAction("close_panel", { panel }, async () => {
        if (typeof window.__btechClosePanel === "function") {
          const r = await window.__btechClosePanel(panel);
          return typeof r === "boolean"
            ? { ok: r, ...(r ? {} : { reason: "not_open" }) }
            : r;
        }
        return { ok: false, reason: "not_open" };
      });
      return formatActionReply(res, "not_open");
    } catch (error) {
      console.error("[CLOSE_PANEL RPC] Error:", error);
      return JSON.stringify({
        ok: false,
        reason: "close_failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },

  add_to_cart: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      console.log("[ADD_TO_CART RPC] payload:", payload);
      const result = await callBtechRpcServer("add_to_cart", payload);
      return formatActionReply(result, "store_error", { includeCart: true });
    } catch (error) {
      console.error("[ADD_TO_CART RPC] Error:", error);
      return JSON.stringify({
        ok: false,
        reason: "store_error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },

  update_cart_quantity: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      console.log("[UPDATE_CART_QUANTITY RPC] payload:", payload);
      const result = await callBtechRpcServer("update_cart_quantity", payload);
      return formatActionReply(result, "store_error", { includeCart: true });
    } catch (error) {
      console.error("[UPDATE_CART_QUANTITY RPC] Error:", error);
      return JSON.stringify({
        ok: false,
        reason: "store_error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },

  remove_from_cart: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      console.log("[REMOVE_FROM_CART RPC] payload:", payload);
      const result = await callBtechRpcServer("remove_from_cart", payload);
      return formatActionReply(result, "store_error", { includeCart: true });
    } catch (error) {
      console.error("[REMOVE_FROM_CART RPC] Error:", error);
      return JSON.stringify({
        ok: false,
        reason: "store_error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },

  get_cart: async (): Promise<string> => {
    try {
      const result = await callBtechRpcServer("get_cart", {});
      const normalized = normalizeCartPayload(result);
      return JSON.stringify(normalized || { items: [], favourites: [] });
    } catch (error) {
      console.error("[GET_CART RPC] Error:", error);
      return JSON.stringify({ items: [], favourites: [] });
    }
  },

  get_locations: async (): Promise<string> => {
    try {
      const result = await callBtechRpcServer("get_locations", {});
      const cities = Array.isArray(result.cities) ? result.cities : [];
      return JSON.stringify({ cities });
    } catch (error) {
      console.error("[GET_LOCATIONS RPC] Error:", error);
      return JSON.stringify({ cities: [] });
    }
  },

  set_location: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      console.log("[SET_LOCATION RPC] payload:", payload);
      const result = await callBtechRpcServer("set_location", payload);
      return formatActionReply(result, "unknown_city");
    } catch (error) {
      console.error("[SET_LOCATION RPC] Error:", error);
      return JSON.stringify({
        ok: false,
        reason: "unknown_city",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },

  show_products: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      console.log(
        "[SHOW_PRODUCTS RPC] layout:",
        payload.layout,
        "count:",
        Array.isArray(payload.products) ? payload.products.length : 0,
      );
      const res = await runParentAction("show_products", payload, () => {
        const ok = window.__btechShowProducts?.(payload) ?? false;
        return { ok };
      });
      return formatActionReply(
        { ok: (res.ok === true || res.success === true) && !res.error, reason: res.reason },
        "render_failed",
      );
    } catch (error) {
      console.error("[SHOW_PRODUCTS RPC] Error:", error);
      return JSON.stringify({
        ok: false,
        reason: "render_failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },

  add_to_favourites: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      console.log("[ADD_TO_FAVOURITES RPC] payload:", payload);
      const result = await callBtechRpcServer("add_to_favourites", payload);
      return formatActionReply(result, "store_error");
    } catch (error) {
      console.error("[ADD_TO_FAVOURITES RPC] Error:", error);
      return JSON.stringify({
        ok: false,
        reason: "store_error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },

  remove_from_favourites: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      console.log("[REMOVE_FROM_FAVOURITES RPC] payload:", payload);
      const result = await callBtechRpcServer("remove_from_favourites", payload);
      return formatActionReply(result, "store_error");
    } catch (error) {
      console.error("[REMOVE_FROM_FAVOURITES RPC] Error:", error);
      return JSON.stringify({
        ok: false,
        reason: "store_error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },

  get_prices: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      console.log("[GET_PRICES RPC] payload:", payload);
      const result = await callBtechRpcServer("get_prices", payload);
      const prices = Array.isArray(result.prices) ? result.prices : [];
      return JSON.stringify({ prices });
    } catch (error) {
      console.error("[GET_PRICES RPC] Error:", error);
      return JSON.stringify({ prices: [] });
    }
  },

  checkout: async (): Promise<string> => {
    const lang = detectActiveLang();
    if (typeof window !== "undefined") {
      try {
        window.parent?.postMessage(
          { type: "btech-demo-checkout-blocked", lang },
          "*",
        );
        window.__showEraCodaCheckoutModal?.(lang);
      } catch {
        // ignore
      }
    }
    return JSON.stringify({
      ok: false,
      reason: "demo_mode",
      message:
        lang === "ar"
          ? "هذا الموقع للعرض والتجربة فقط من EraCoda ولا يمكن إتمام الشراء هنا. لإتمام الطلب يرجى زيارة موقع بي.تك الرسمي btech.com."
          : "This is a technical demo environment by EraCoda. Real checkout is disabled — please visit https://btech.com/en to complete orders.",
    });
  },

  // ===== Generic DOM Automation RPCs (preserved for compatibility) =====

  click_button: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      const rawJsid = payload.jsid ?? payload.jsId ?? payload.value;
      const jsid = typeof rawJsid === "number" ? String(rawJsid) : String(rawJsid || "");
      if (!jsid) return JSON.stringify({ ok: false, reason: "not_found" });

      const res = await runParentAction("click_button", { jsId: jsid }, () => ({
        ok: SiteAutomation.click_button(jsid),
      }));
      const ok = res.ok === true || res.success === true;
      return JSON.stringify(ok ? { ok: true } : { ok: false, reason: "not_found" });
    } catch {
      return JSON.stringify({ ok: false, reason: "not_found" });
    }
  },

  fill_input: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      const jsid = String(payload.jsid || "");
      const text = String(payload.text ?? payload.value ?? "");
      if (!jsid) return JSON.stringify({ ok: false, reason: "invalid_jsid" });

      const res = await runParentAction(
        "fill_input",
        { jsId: jsid, value: text },
        () => ({ ok: SiteAutomation.fill_input(jsid, text) }),
      );
      const ok = res.ok === true || res.success === true;
      return JSON.stringify(ok ? { ok: true } : { ok: false, reason: "not_found" });
    } catch {
      return JSON.stringify({ ok: false, reason: "fill_failed" });
    }
  },

  set_radio: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      const jsid = String(payload.jsid || "");
      if (!jsid) return JSON.stringify({ ok: false, reason: "invalid_jsid" });
      const res = await runParentAction(
        "set_radio",
        { jsId: jsid, checked: true },
        () => ({ ok: SiteAutomation.set_radio(jsid, String(payload.value || "")) }),
      );
      const ok = res.ok === true || res.success === true;
      return JSON.stringify(ok ? { ok: true } : { ok: false, reason: "not_found" });
    } catch {
      return JSON.stringify({ ok: false, reason: "radio_failed" });
    }
  },

  set_checkbox: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      const jsid = String(payload.jsid || "");
      const checked = typeof payload.checked === "boolean" ? payload.checked : undefined;
      if (!jsid) return JSON.stringify({ ok: false, reason: "invalid_jsid" });
      const res = await runParentAction(
        "set_checkbox",
        { jsId: jsid, checked: checked !== false },
        () => ({ ok: SiteAutomation.set_checkbox(jsid, checked) }),
      );
      const ok = res.ok === true || res.success === true;
      return JSON.stringify(ok ? { ok: true } : { ok: false, reason: "not_found" });
    } catch {
      return JSON.stringify({ ok: false, reason: "checkbox_failed" });
    }
  },

  select_option: async (data: RpcInvocationData): Promise<string> => {
    try {
      const payload = parsePayload(data);
      const jsid = String(payload.jsid || "");
      const valueOrText = String(payload.value ?? payload.text ?? payload.valueOrText ?? "");
      if (!jsid || !valueOrText) {
        return JSON.stringify({ ok: false, reason: "invalid_params" });
      }
      const res = await runParentAction(
        "select_option",
        { jsId: jsid, optionText: valueOrText, optionValue: valueOrText },
        () => ({ ok: SiteAutomation.select_option(jsid, valueOrText) }),
      );
      const ok = res.ok === true || res.success === true;
      return JSON.stringify(ok ? { ok: true } : { ok: false, reason: "not_found" });
    } catch {
      return JSON.stringify({ ok: false, reason: "select_failed" });
    }
  },
};
