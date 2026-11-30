import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const BTECH_WEB_ORIGIN = "https://btech.com";
const BTECH_API_BASE = "https://retail.btech.com";
const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface BtechAuthSession {
  accessToken: string;
  JWT: string;
  jwtExpiresAt?: string;
  userId?: string;
  expiresAt?: string;
  isGuest?: boolean;
}

interface BtechRegionAreaRaw {
  guid?: string;
  id: number;
  name: string;
}

interface BtechRegionRaw {
  guid?: string;
  region_id: number;
  region_name: string;
  areas?: BtechRegionAreaRaw[];
}

interface CachedRegion {
  id: number;
  nameEn: string;
  nameAr: string;
  aliases: string[];
  areas: Array<{ id: number; nameEn: string; nameAr: string }>;
}

const CITY_EXTRA_ALIASES: Record<string, string[]> = {
  cairo: ["القاهرة", "القاهره", "مصر", "التجمع", "التجمع الخامس", "المعادي", "مدينة نصر", "مصر الجديدة", "الزمالك", "حلوان", "الشروق", "الرحاب", "مدينتي", "new cairo", "maadi", "nasr city", "heliopolis"],
  giza: ["الجيزة", "الجيزه", "الشيخ زايد", "زايد", "6 اكتوبر", "اكتوبر", "السادس من اكتوبر", "المهندسين", "الدقي", "الهرم", "فيصل", "october", "sheikh zayed", "dokki", "mohandessin"],
  alexandria: ["الإسكندرية", "الاسكندرية", "الاسكندريه", "اسكندرية", "اسكندريه", "alex", "alexandria"],
  dakahlia: ["الدقهلية", "الدقهليه", "المنصورة", "المنصوره", "mansoura"],
  sharqia: ["الشرقية", "الشرقيه", "الزقازيق", "العاشر من رمضان", "zagazig"],
  gharbia: ["الغربية", "الغربيه", "طنطا", "المحلة", "tanta"],
  qalyubia: ["القليوبية", "القليوبيه", "بنها", "شبرا الخيمة", "banha"],
  monufia: ["المنوفية", "المنوفيه", "شبين الكوم"],
  beheira: ["البحيرة", "البحيره", "دمنهور"],
  ismailia: ["الإسماعيلية", "الاسماعيليه", "اسماعيلية"],
  suez: ["السويس"],
  "port said": ["بورسعيد", "بور سعيد"],
  damietta: ["دمياط"],
  fayoum: ["الفيوم"],
  "beni suef": ["بني سويف", "بنى سويف"],
  minya: ["المنيا"],
  asyut: ["أسيوط", "اسيوط"],
  sohag: ["سوهاج"],
  qena: ["قنا"],
  luxor: ["الأقصر", "الاقصر"],
  aswan: ["أسوان", "اسوان"],
  "red sea": ["البحر الأحمر", "البحر الاحمر", "الغردقة", "الغردقه", "hurghada"],
  "south sinai": ["جنوب سيناء", "شرم الشيخ", "دهب", "sharm", "sharm el sheikh"],
  "north sinai": ["شمال سيناء", "العريش"],
  matrouh: ["مطروح", "مرسى مطروح", "الساحل الشمالي", "north coast"],
  "kafr el sheikh": ["كفر الشيخ"],
  "new valley": ["الوادي الجديد", "الوادى الجديد"],
};

let cachedRegions: { fetchedAt: number; data: CachedRegion[] } | null = null;
const REGIONS_TTL_MS = 60 * 60 * 1000;

function normalizeText(raw: string): string {
  return String(raw || "")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[إأآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[-_.,/]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function stripArabicAl(norm: string): string {
  return norm.replace(/^ال/, "").trim();
}

function parsePriceNumber(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const cleaned = val.replace(/[^0-9.]/g, "");
    if (!cleaned) return undefined;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function extractOfferingIdFromUrl(url?: unknown): string | null {
  if (typeof url !== "string" || !url) return null;
  try {
    const parsed = new URL(url, BTECH_WEB_ORIGIN);
    const id = parsed.searchParams.get("offering_id");
    return id && id.trim() ? id.trim() : null;
  } catch {
    const m = url.match(/[?&]offering_id=([^&#]+)/i);
    return m?.[1] ? decodeURIComponent(m[1]).trim() : null;
  }
}

function extractProductIdFromUrl(url?: unknown): string | null {
  if (typeof url !== "string" || !url) return null;
  const m = url.match(/\/p\/([^/?#]+)/i);
  return m?.[1] ? decodeURIComponent(m[1]).trim() : null;
}

function parseSessionFromCookie(cookieHeader: string | null): BtechAuthSession | null {
  if (!cookieHeader) return null;
  const m = cookieHeader.match(/(?:^|;\s*)btech-auth-session=([^;]+)/);
  if (!m?.[1]) return null;
  try {
    const decoded = decodeURIComponent(m[1]);
    const parsed = JSON.parse(decoded) as BtechAuthSession;
    if (parsed?.accessToken && parsed?.JWT) {
      return parsed;
    }
  } catch {
    // ignore invalid cookie
  }
  return null;
}

async function ensureBtechSession(
  incomingCookie: string | null,
): Promise<{ session: BtechAuthSession; freshSetCookie?: string }> {
  const existing = parseSessionFromCookie(incomingCookie);
  if (existing) {
    return { session: existing };
  }

  // Bootstrap a fresh guest session from btech.com/en
  const res = await fetch(`${BTECH_WEB_ORIGIN}/en`, {
    headers: {
      "User-Agent": DEFAULT_UA,
      Accept: "text/html,application/xhtml+xml",
    },
    cache: "no-store",
  });

  const setCookies = res.headers.getSetCookie
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie") || ""].filter(Boolean);

  const authCookie = setCookies.find((c) => c.startsWith("btech-auth-session="));
  if (authCookie) {
    const parsed = parseSessionFromCookie(authCookie.split(";")[0]);
    if (parsed) {
      const cleaned = authCookie
        .replace(/;\s*Secure/gi, "")
        .replace(/;\s*SameSite=Strict/gi, "; SameSite=Lax")
        .replace(/;\s*Domain=[^;]+/gi, "");
      return { session: parsed, freshSetCookie: cleaned };
    }
  }

  throw new Error("Unable to acquire B.TECH session");
}

function buildApiHeaders(session: BtechAuthSession): Record<string, string> {
  return {
    "User-Agent": DEFAULT_UA,
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-Platform": "web",
    Origin: BTECH_WEB_ORIGIN,
    Referer: `${BTECH_WEB_ORIGIN}/`,
    Authorization: `Bearer ${session.accessToken}`,
    "X-JWT": session.JWT,
  };
}

async function btechApiFetch(
  path: string,
  session: BtechAuthSession,
  options: {
    method?: string;
    body?: unknown;
    localizationCode?: 0 | 1;
    timeoutMs?: number;
  } = {},
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const lc = options.localizationCode ?? 0;
  const sep = path.includes("?") ? "&" : "?";
  const url = `${BTECH_API_BASE}${path}${sep}localization_code=${lc}`;
  const res = await fetch(url, {
    method: options.method || "GET",
    headers: buildApiHeaders(session),
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    cache: "no-store",
    signal: options.timeoutMs
      ? AbortSignal.timeout(options.timeoutMs)
      : AbortSignal.timeout(8000),
  });

  let data: Record<string, unknown> = {};
  if (res.status !== 204) {
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        data = { message: text };
      }
    }
  }

  return { ok: res.ok, status: res.status, data };
}

function extractErrorMessage(data: Record<string, unknown>): string {
  if (typeof data.message === "string" && data.message) return data.message;
  if (data.message && typeof data.message === "object") {
    const msgObj = data.message as Record<string, unknown>;
    if (typeof msgObj.ar === "string" && msgObj.ar) return msgObj.ar;
    if (typeof msgObj.en === "string" && msgObj.en) return msgObj.en;
  }
  if (typeof data.detail === "string" && data.detail) return data.detail;
  if (Array.isArray(data.detail) && data.detail.length > 0) {
    const first = data.detail[0] as Record<string, unknown> | string;
    if (typeof first === "string") return first;
    if (first && typeof first.msg === "string") return first.msg;
    if (first && typeof first.message === "string") return first.message;
  }
  return "";
}

function classifyCartError(
  status: number,
  data: Record<string, unknown>,
): { reason: string; message?: string } {
  const rawMsg = extractErrorMessage(data);
  const code = String(data.code || "").toUpperCase();
  const details =
    data.details && typeof data.details === "object"
      ? (data.details as Record<string, unknown>)
      : null;
  const maxAllowed =
    details && typeof details.maximum_allowed_stock === "number"
      ? details.maximum_allowed_stock
      : undefined;

  const enMsg =
    data.message && typeof data.message === "object" && typeof (data.message as Record<string, unknown>).en === "string"
      ? String((data.message as Record<string, unknown>).en)
      : "";
  const lower = `${code} ${rawMsg} ${enMsg}`.toLowerCase();

  if (status === 401 || status === 403) {
    return { reason: "login_required", message: rawMsg || undefined };
  }
  if (code === "NOT_ENOUGH_STOCK" || (typeof maxAllowed === "number" && maxAllowed > 0)) {
    const msg =
      typeof maxAllowed === "number" && maxAllowed > 0
        ? `${rawMsg || "الكمية المطلوبة أكبر من المتاح في المخزون"} (الحد الأقصى المتاح: ${maxAllowed})`
        : rawMsg || "الكمية المطلوبة غير متاحة في المخزون";
    return {
      reason: maxAllowed === 0 ? "out_of_stock" : "max_quantity",
      message: msg,
    };
  }
  if (
    lower.includes("maximum") ||
    lower.includes("max") ||
    lower.includes("limit") ||
    lower.includes("exceed") ||
    lower.includes("الحد الأقصى")
  ) {
    return { reason: "max_quantity", message: rawMsg || undefined };
  }
  if (
    lower.includes("out of stock") ||
    lower.includes("unavailable") ||
    lower.includes("not available") ||
    lower.includes("inactive") ||
    lower.includes("stock") ||
    lower.includes("نفد") ||
    lower.includes("غير متوفر")
  ) {
    return { reason: "out_of_stock", message: rawMsg || undefined };
  }
  if (lower.includes("not found") || lower.includes("not in cart")) {
    return { reason: "not_in_cart", message: rawMsg || undefined };
  }
  return { reason: "store_error", message: rawMsg || undefined };
}

interface NormalizedCartItem {
  product_id: string;
  sku: string;
  quantity: number;
  price?: number;
  _offering_id?: string;
}

async function fetchActiveCartAndFavourites(session: BtechAuthSession): Promise<{
  items: Array<{
    product_id: string;
    sku: string;
    quantity: number;
    price?: number;
  }>;
  favourites: Array<{ product_id: string }>;
  rawCartItems: Array<Record<string, unknown>>;
  rawWishlistItems: Array<Record<string, unknown>>;
}> {
  const [cartRes, wishRes] = await Promise.all([
    btechApiFetch("/blackbird/api/v4/carts/active", session, {
      localizationCode: 0,
      timeoutMs: 4500,
    }).catch(() => ({ ok: false, status: 500, data: {} as Record<string, unknown> })),
    btechApiFetch("/blackbird/api/v2/wish-list", session, {
      localizationCode: 0,
      timeoutMs: 4500,
    }).catch(() => ({ ok: false, status: 500, data: {} as Record<string, unknown> })),
  ]);

  const rawCartItems = Array.isArray(cartRes.data?.items)
    ? (cartRes.data.items as Array<Record<string, unknown>>)
    : [];
  const rawWishlistItems = Array.isArray(wishRes.data?.items)
    ? (wishRes.data.items as Array<Record<string, unknown>>)
    : [];

  const items = rawCartItems
    .filter((item) => Number(item.quantity ?? 0) > 0)
    .map((item) => {
      const priceObj =
        item.price && typeof item.price === "object"
          ? (item.price as Record<string, unknown>)
          : {};
      const unitPrice = parsePriceNumber(
        priceObj.final_float_price ?? priceObj.final,
      );
      const productId = String(
        item.variant_id || item.slug || item.offering_id || "",
      );
      const sku = String(item.sku || item.slug || productId);
      const normalized: NormalizedCartItem = {
        product_id: productId,
        sku,
        quantity: Number(item.quantity) || 1,
        ...(unitPrice !== undefined ? { price: unitPrice } : {}),
      };
      return normalized;
    });

  const favourites = rawWishlistItems
    .map((item) => ({
      product_id: String(item.variant_id || item.slug || item.offering_id || ""),
    }))
    .filter((f) => Boolean(f.product_id));

  return { items, favourites, rawCartItems, rawWishlistItems };
}

async function resolveOfferingForProduct(
  session: BtechAuthSession,
  payload: Record<string, unknown>,
  timeoutMs = 4500,
): Promise<{
  offeringId: string | null;
  hasStock: boolean;
  variantData?: Record<string, unknown>;
}> {
  const candidates = Array.from(
    new Set(
      [
        payload.product_id,
        payload.slug,
        extractProductIdFromUrl(payload.url),
        payload.sku,
      ]
        .map((v) => String(v || "").trim())
        .filter(Boolean),
    ),
  );
  const urlOfferingId = extractOfferingIdFromUrl(payload.url);

  for (const candidate of candidates) {
    const vRes = await btechApiFetch(
      `/blackbird/api/v2/product/variant/${encodeURIComponent(candidate)}`,
      session,
      { localizationCode: 0, timeoutMs },
    );
    if (vRes.ok && vRes.data && (vRes.data.offering_id || vRes.data.slug || vRes.data.variant_id)) {
      const offeringId =
        urlOfferingId ||
        (typeof vRes.data.offering_id === "string" ? vRes.data.offering_id : null);
      const hasStock = vRes.data.has_stock !== false;
      return { offeringId, hasStock, variantData: vRes.data };
    }
  }

  if (urlOfferingId) {
    return { offeringId: urlOfferingId, hasStock: true };
  }

  return { offeringId: null, hasStock: false };
}

function findMatchingCartItem(
  rawItems: Array<Record<string, unknown>>,
  payload: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const productId = String(
    payload.product_id || extractProductIdFromUrl(payload.url) || "",
  )
    .trim()
    .toLowerCase();
  const payloadSlug = String(payload.slug || "")
    .trim()
    .toLowerCase();
  const sku = String(payload.sku || "")
    .trim()
    .toLowerCase();
  const urlOfferingId = (extractOfferingIdFromUrl(payload.url) || "").toLowerCase();

  return rawItems.find((item) => {
    const vId = String(item.variant_id || "").toLowerCase();
    const slug = String(item.slug || "").toLowerCase();
    const offId = String(item.offering_id || "").toLowerCase();
    const itemSku = String(item.sku || "").toLowerCase();
    return (
      (productId && (vId === productId || slug === productId || offId === productId)) ||
      (payloadSlug && (slug === payloadSlug || vId === payloadSlug)) ||
      (urlOfferingId && offId === urlOfferingId) ||
      (sku && itemSku && itemSku === sku)
    );
  });
}

async function loadRegions(session: BtechAuthSession): Promise<CachedRegion[]> {
  if (cachedRegions && Date.now() - cachedRegions.fetchedAt < REGIONS_TTL_MS) {
    return cachedRegions.data;
  }

  const [enRes, arRes] = await Promise.all([
    btechApiFetch("/milano/api/v2/regions", session, {
      localizationCode: 0,
      timeoutMs: 6000,
    }),
    btechApiFetch("/milano/api/v2/regions", session, {
      localizationCode: 1,
      timeoutMs: 6000,
    }),
  ]);

  const enRegions = Array.isArray(enRes.data?.regions)
    ? (enRes.data.regions as BtechRegionRaw[])
    : [];
  const arRegions = Array.isArray(arRes.data?.regions)
    ? (arRes.data.regions as BtechRegionRaw[])
    : [];

  const arById = new Map<number, BtechRegionRaw>();
  for (const r of arRegions) {
    arById.set(r.region_id, r);
  }

  const merged: CachedRegion[] = enRegions.map((enReg) => {
    const arReg = arById.get(enReg.region_id);
    const arAreasById = new Map<number, string>();
    for (const a of arReg?.areas || []) {
      arAreasById.set(a.id, a.name);
    }

    const nameEn = enReg.region_name || arReg?.region_name || String(enReg.region_id);
    const nameAr = arReg?.region_name || nameEn;
    const normEn = normalizeText(nameEn);
    const extraAliases = CITY_EXTRA_ALIASES[normEn] || [];

    const areas = (enReg.areas || []).map((a) => ({
      id: a.id,
      nameEn: a.name,
      nameAr: arAreasById.get(a.id) || a.name,
    }));

    return {
      id: enReg.region_id,
      nameEn,
      nameAr,
      aliases: Array.from(new Set(extraAliases)),
      areas,
    };
  });

  if (merged.length > 0) {
    cachedRegions = { fetchedAt: Date.now(), data: merged };
  }
  return merged;
}

function matchRegion(
  regions: CachedRegion[],
  cityIdRaw: unknown,
  cityObj?: Record<string, unknown>,
  areaRaw?: unknown,
): {
  region: CachedRegion;
  district: { id: number; nameEn: string; nameAr: string } | null;
} | null {
  const candidates = [
    cityIdRaw,
    cityObj?.en,
    cityObj?.ar,
  ]
    .map((v) => String(v ?? "").trim())
    .filter(Boolean);

  // 1. Exact numeric region_id match
  if (cityIdRaw !== undefined && cityIdRaw !== null && /^\d+$/.test(String(cityIdRaw).trim())) {
    const numId = Number(String(cityIdRaw).trim());
    const exact = regions.find((r) => r.id === numId);
    if (exact) {
      return { region: exact, district: matchArea(exact, areaRaw) };
    }
  }

  // 2. Normalized exact / alias match across en, ar, aliases
  for (const cand of candidates) {
    const norm = normalizeText(cand);
    const noAl = stripArabicAl(norm);
    const found = regions.find((r) => {
      const pool = [r.nameEn, r.nameAr, ...r.aliases].map(normalizeText);
      return pool.some((p) => {
        const pNoAl = stripArabicAl(p);
        return (
          p === norm ||
          pNoAl === noAl ||
          (norm.length >= 3 && (p.includes(norm) || norm.includes(p))) ||
          (noAl.length >= 3 && (pNoAl.includes(noAl) || noAl.includes(pNoAl)))
        );
      });
    });
    if (found) {
      return { region: found, district: matchArea(found, areaRaw) };
    }
  }

  // 3. Area-only fallback across all regions
  if (typeof areaRaw === "string" && areaRaw.trim()) {
    for (const r of regions) {
      const dist = matchArea(r, areaRaw);
      if (dist) {
        return { region: r, district: dist };
      }
    }
  }

  return null;
}

function matchArea(
  region: CachedRegion,
  areaRaw: unknown,
): { id: number; nameEn: string; nameAr: string } | null {
  if (typeof areaRaw !== "string" || !areaRaw.trim()) return null;
  const norm = normalizeText(areaRaw);
  const noAl = stripArabicAl(norm);
  if (!norm) return null;

  return (
    region.areas.find((a) => {
      const aEn = normalizeText(a.nameEn);
      const aAr = normalizeText(a.nameAr);
      const aArNoAl = stripArabicAl(aAr);
      return (
        aEn === norm ||
        aAr === norm ||
        aArNoAl === noAl ||
        aEn.includes(norm) ||
        aAr.includes(norm) ||
        (noAl.length >= 3 && aArNoAl.includes(noAl))
      );
    }) || null
  );
}

function makeJsonResponse(
  body: Record<string, unknown>,
  freshSetCookie?: string,
  status = 200,
): NextResponse {
  const res = NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
  });
  if (freshSetCookie) {
    res.headers.append("Set-Cookie", freshSetCookie);
  }
  return res;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?: string;
      payload?: Record<string, unknown>;
    };
    const action = String(body.action || "").trim();
    const payload =
      body.payload && typeof body.payload === "object" ? body.payload : {};

    const incomingCookie = request.headers.get("cookie");
    const { session, freshSetCookie } = await ensureBtechSession(incomingCookie);

    switch (action) {
      case "get_cart": {
        const { items, favourites } = await fetchActiveCartAndFavourites(session);
        return makeJsonResponse({ items, favourites }, freshSetCookie);
      }

      case "add_to_cart": {
        const quantity = Math.max(1, Math.min(10, Number(payload.quantity) || 1));
        const resolved = await resolveOfferingForProduct(session, payload);
        if (!resolved.offeringId) {
          return makeJsonResponse(
            { ok: false, reason: "not_found", message: "المنتج غير متاح حالياً" },
            freshSetCookie,
          );
        }
        if (!resolved.hasStock) {
          return makeJsonResponse(
            { ok: false, reason: "out_of_stock" },
            freshSetCookie,
          );
        }

        const addRes = await btechApiFetch("/blink/api/v4/carts/add-to-cart", session, {
          method: "POST",
          body: { offering_guid: resolved.offeringId, quantity },
          localizationCode: 0,
          timeoutMs: 4500,
        });

        if (!addRes.ok) {
          const err = classifyCartError(addRes.status, addRes.data);
          return makeJsonResponse({ ok: false, ...err }, freshSetCookie);
        }

        const { items, favourites } = await fetchActiveCartAndFavourites(session);
        return makeJsonResponse(
          { ok: true, cart: { items, favourites } },
          freshSetCookie,
        );
      }

      case "update_cart_quantity": {
        const { rawCartItems } = await fetchActiveCartAndFavourites(session);
        let matched = findMatchingCartItem(rawCartItems, payload);

        if (!matched) {
          const resolved = await resolveOfferingForProduct(session, payload);
          if (resolved.offeringId) {
            const targetOff = resolved.offeringId.toLowerCase();
            matched = rawCartItems.find(
              (item) => String(item.offering_id || "").toLowerCase() === targetOff,
            );
          }
        }

        if (!matched || typeof matched.offering_id !== "string") {
          console.log("[B.TECH RPC] update_cart_quantity not_in_cart:", {
            payload,
            cartCount: rawCartItems.length,
          });
          return makeJsonResponse(
            { ok: false, reason: "not_in_cart" },
            freshSetCookie,
          );
        }

        const currentQty = Math.max(1, Number(matched.quantity) || 1);
        const hasExplicitQty =
          payload.quantity !== undefined &&
          payload.quantity !== null &&
          payload.quantity !== "" &&
          Number.isFinite(Number(payload.quantity));
        const hasChange =
          payload.change !== undefined &&
          payload.change !== null &&
          Number.isFinite(Number(payload.change));

        const rawTargetQty = hasExplicitQty
          ? Number(payload.quantity)
          : hasChange
            ? currentQty + Number(payload.change)
            : currentQty;
        const newQuantity = Math.max(0, Math.min(10, Math.round(rawTargetQty)));

        const updRes = await btechApiFetch("/blink/api/v4/carts/update", session, {
          method: "PUT",
          body: { offering_guid: matched.offering_id, quantity: newQuantity },
          localizationCode: 0,
          timeoutMs: 4500,
        });

        if (!updRes.ok) {
          const err = classifyCartError(updRes.status, updRes.data);
          console.log("[B.TECH RPC] update_cart_quantity rejected:", {
            offering_id: matched.offering_id,
            newQuantity,
            status: updRes.status,
            err,
          });
          return makeJsonResponse({ ok: false, ...err }, freshSetCookie);
        }

        const { items, favourites } = await fetchActiveCartAndFavourites(session);
        return makeJsonResponse(
          { ok: true, cart: { items, favourites } },
          freshSetCookie,
        );
      }

      case "remove_from_cart": {
        const { rawCartItems } = await fetchActiveCartAndFavourites(session);
        let matched = findMatchingCartItem(rawCartItems, payload);

        if (!matched) {
          const resolved = await resolveOfferingForProduct(session, payload);
          if (resolved.offeringId) {
            const targetOff = resolved.offeringId.toLowerCase();
            matched = rawCartItems.find(
              (item) => String(item.offering_id || "").toLowerCase() === targetOff,
            );
          }
        }

        if (matched && typeof matched.offering_id === "string") {
          const delRes = await btechApiFetch("/blink/api/v4/carts/update", session, {
            method: "PUT",
            body: { offering_guid: matched.offering_id, quantity: 0 },
            localizationCode: 0,
            timeoutMs: 4500,
          });
          if (!delRes.ok) {
            const err = classifyCartError(delRes.status, delRes.data);
            return makeJsonResponse({ ok: false, ...err }, freshSetCookie);
          }
        }

        const { items, favourites } = await fetchActiveCartAndFavourites(session);
        return makeJsonResponse(
          { ok: true, cart: { items, favourites } },
          freshSetCookie,
        );
      }

      case "get_locations": {
        const regions = await loadRegions(session);
        const cities = regions.map((r) => ({
          id: r.id,
          name: { en: r.nameEn, ar: r.nameAr },
          ...(r.aliases.length > 0 ? { aliases: r.aliases } : {}),
        }));
        return makeJsonResponse({ cities }, freshSetCookie);
      }

      case "set_location": {
        const regions = await loadRegions(session);
        const cityObj =
          payload.city && typeof payload.city === "object"
            ? (payload.city as Record<string, unknown>)
            : undefined;
        const matched = matchRegion(regions, payload.city_id, cityObj, payload.area);

        if (!matched) {
          return makeJsonResponse(
            {
              ok: false,
              reason: "unknown_city",
              message: "المدينة المطلوبة غير متاحة ضمن مدن التوصيل",
            },
            freshSetCookie,
          );
        }

        // If authenticated (non-guest), also persist region/district to B.TECH user profile
        if (session.isGuest === false) {
          await btechApiFetch("/charles/api/v1/users", session, {
            method: "PUT",
            body: {
              region: String(matched.region.id),
              region_name: matched.region.nameEn,
              district: matched.district ? String(matched.district.id) : null,
              district_name: matched.district ? matched.district.nameEn : null,
            },
            localizationCode: 0,
            timeoutMs: 3500,
          }).catch(() => {});
        }

        return makeJsonResponse(
          {
            ok: true,
            region: {
              id: matched.region.id,
              nameEn: matched.region.nameEn,
              nameAr: matched.region.nameAr,
            },
            district: matched.district,
          },
          freshSetCookie,
        );
      }

      case "add_to_favourites": {
        const resolved = await resolveOfferingForProduct(session, payload);
        if (!resolved.offeringId) {
          return makeJsonResponse(
            { ok: false, reason: "not_found" },
            freshSetCookie,
          );
        }
        const addWish = await btechApiFetch("/blink/api/v2/wish-list/", session, {
          method: "POST",
          body: { offering_id: resolved.offeringId },
          localizationCode: 0,
          timeoutMs: 4500,
        });
        if (!addWish.ok) {
          const err = classifyCartError(addWish.status, addWish.data);
          return makeJsonResponse({ ok: false, ...err }, freshSetCookie);
        }
        return makeJsonResponse({ ok: true }, freshSetCookie);
      }

      case "remove_from_favourites": {
        const { rawWishlistItems } = await fetchActiveCartAndFavourites(session);
        const matchedWish = findMatchingCartItem(rawWishlistItems, payload);
        let offeringId =
          matchedWish && typeof matchedWish.offering_id === "string"
            ? matchedWish.offering_id
            : null;

        if (!offeringId) {
          const resolved = await resolveOfferingForProduct(session, payload);
          offeringId = resolved.offeringId;
        }

        if (offeringId) {
          const delWish = await btechApiFetch(
            `/blink/api/v2/wish-list/${encodeURIComponent(offeringId)}`,
            session,
            {
              method: "DELETE",
              localizationCode: 0,
              timeoutMs: 4500,
            },
          );
          if (!delWish.ok && delWish.status !== 404) {
            const err = classifyCartError(delWish.status, delWish.data);
            return makeJsonResponse({ ok: false, ...err }, freshSetCookie);
          }
        }
        return makeJsonResponse({ ok: true }, freshSetCookie);
      }

      case "get_prices": {
        const rawIds = Array.isArray(payload.product_ids) ? payload.product_ids : [];
        const productIds = rawIds
          .map((id) => String(id || "").trim())
          .filter(Boolean)
          .slice(0, 10);

        const settled = await Promise.allSettled(
          productIds.map(async (productId) => {
            const vRes = await btechApiFetch(
              `/blackbird/api/v2/product/variant/${encodeURIComponent(productId)}`,
              session,
              { localizationCode: 0, timeoutMs: 2100 },
            );
            if (!vRes.ok || !vRes.data) return null;
            const priceObj =
              vRes.data.price && typeof vRes.data.price === "object"
                ? (vRes.data.price as Record<string, unknown>)
                : {};
            const finalPrice = parsePriceNumber(
              priceObj.final_float_price ?? priceObj.final,
            );
            const basePrice =
              parsePriceNumber(priceObj.base) ?? finalPrice;
            if (finalPrice === undefined) return null;

            const discountPercent =
              basePrice && basePrice > finalPrice
                ? Math.round(((basePrice - finalPrice) / basePrice) * 100)
                : 0;

            return {
              product_id: productId,
              price: finalPrice,
              base_price: basePrice ?? finalPrice,
              discount_percent: discountPercent,
              in_stock: vRes.data.has_stock !== false,
            };
          }),
        );

        const prices = settled
          .filter(
            (r): r is PromiseFulfilledResult<{
              product_id: string;
              price: number;
              base_price: number;
              discount_percent: number;
              in_stock: boolean;
            } | null> => r.status === "fulfilled" && r.value !== null,
          )
          .map((r) => r.value!);

        return makeJsonResponse({ prices }, freshSetCookie);
      }

      case "resolve_product": {
        const resolved = await resolveOfferingForProduct(session, payload, 2400);
        const vData = resolved.variantData;
        const slug =
          vData && typeof vData.slug === "string" && vData.slug.trim()
            ? vData.slug.trim()
            : null;
        const variantId =
          vData && typeof vData.variant_id === "string" && vData.variant_id.trim()
            ? vData.variant_id.trim()
            : null;
        const sku =
          vData && typeof vData.sku === "string" && vData.sku.trim()
            ? vData.sku.trim()
            : null;

        if (!slug && !variantId) {
          return makeJsonResponse({ ok: false, reason: "not_found" }, freshSetCookie);
        }

        return makeJsonResponse(
          {
            ok: true,
            slug: slug || variantId,
            product_id: variantId,
            offering_id: resolved.offeringId,
            sku,
          },
          freshSetCookie,
        );
      }

      default:
        return makeJsonResponse(
          { ok: false, reason: "unsupported_action", message: `Unknown action: ${action}` },
          freshSetCookie,
          400,
        );
    }
  } catch (error) {
    console.error("[B.TECH RPC API] Error:", error);
    return NextResponse.json(
      {
        ok: false,
        reason: "store_error",
        message: error instanceof Error ? error.message : "B.TECH RPC failed",
      },
      { status: 500 },
    );
  }
}
