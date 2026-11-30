/**
 * Page Automation Bundle
 * Unified DOM collection and action execution for iframe mode
 * Uses the same utils (interactiveDomSerializer, siteAutomation, changeDetection, regenAndDiff) as popup mode
 *
 * This file serves TWO purposes:
 * 1. As a standalone script tag with data-lk-sandbox-id → Creates iframe + DOM collection
 * 2. Injected by chrome extension → DOM collection only (extension creates iframe)
 */

import serializerInstance, {
  DOMElementsJSON,
  InteractiveElementNode,
} from "./interactiveDomSerializer";
import SiteAutomation from "./siteAutomation";
import {
  selectStations,
  setTripTypeAndDateISO,
  setPassengers,
} from "./custom";
import {
  setChangeDetectionCallback,
  initializeChangeDetection,
} from "./changeDetection";
import {
  setAddedOrRemovedCallback, // ⚠️ CHANGED: Was setAddedOrRemovedCallback, now maps to setDOMChangeCallback
  setUrlChangeCallback,
  collectDOMSnapshot,
  // ⚠️ REMOVED: initializeRegenAndDiffMutationObserver - no longer exists
  // The new regenAndDiff auto-initializes via detector.initialize()
} from "./regenAndDiff";

// ===== Check if running as script tag (has data-lk-sandbox-id) =====
const scriptTag = document.querySelector<HTMLScriptElement>(
  "script[data-lk-sandbox-id]",
);
const sandboxIdAttribute = scriptTag?.dataset.lkSandboxId;
const isScriptTagMode = !!sandboxIdAttribute;

// ===== State Management =====
let lastDOMSnapshot: DOMElementsJSON | null = null;
let iframeWindow: Window | null = null;

// ===== Live B.TECH Iframe DOM Collection (with href + textContent for route learning) =====
function normalizeBtechHref(rawHref: string, baseOrigin: string): string | null {
  const trimmed = String(rawHref || "").trim();
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("javascript:") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:")
  ) {
    return null;
  }
  try {
    const parsed = new URL(trimmed, baseOrigin);
    const host = parsed.hostname.toLowerCase();
    const isInternal =
      parsed.origin === baseOrigin ||
      host === "btech.com" ||
      host === "www.btech.com";
    if (!isInternal) return null;

    const pathname = parsed.pathname || "/";
    if (pathname.startsWith("/_btech/") || pathname.startsWith("/_next/") || pathname.startsWith("/api/")) {
      return null;
    }

    const sp = new URLSearchParams(parsed.search || "");
    sp.delete("__frame");
    // Strip per-listing offering_id from /p/ links so the assistant learns clean /p/<slug> templates
    if (/^\/(?:ar|en)\/p\//i.test(pathname)) {
      sp.delete("offering_id");
    }
    const qs = sp.toString() ? `?${sp.toString()}` : "";
    return pathname + qs;
  } catch {
    return null;
  }
}

function getElementLabel(el: HTMLElement): string {
  const direct = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  if (direct) return direct.slice(0, 100);
  const aria = (el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
  if (aria) return aria.slice(0, 100);
  const title = (el.getAttribute("title") || "").replace(/\s+/g, " ").trim();
  if (title) return title.slice(0, 100);
  const imgAlt = (el.querySelector("img[alt]")?.getAttribute("alt") || "")
    .replace(/\s+/g, " ")
    .trim();
  if (imgAlt) return imgAlt.slice(0, 100);
  const placeholder = ((el as HTMLInputElement).placeholder || "").replace(/\s+/g, " ").trim();
  if (placeholder) return placeholder.slice(0, 100);
  return "";
}

function isRenderedVisible(el: HTMLElement, view: Window): boolean {
  if (!el.isConnected) return false;
  if (el.getAttribute("aria-hidden") === "true") return false;
  try {
    const style = view.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
  } catch {
    // ignore
  }
  return el.getClientRects().length > 0;
}

function classifyLinkPriority(href: string): number {
  if (
    /^\/(?:ar|en)\/?$/i.test(href) ||
    /^\/(?:ar|en)\/(?:cart|s|search|wishlist|account(?:\/wishlist)?)(?:\/|\?|$)/i.test(href)
  ) {
    return 0;
  }
  if (/^\/(?:ar|en)\/c\//i.test(href)) return 1;
  if (/^\/(?:ar|en)\/p\//i.test(href)) return 2;
  return 4;
}

function collectLiveBtechDOM(): DOMElementsJSON | null {
  try {
    const liveFrame = document.getElementById("btech-live-frame") as HTMLIFrameElement | null;
    if (!liveFrame) return null;
    const frameDoc = liveFrame.contentDocument;
    const frameWin = liveFrame.contentWindow;
    if (!frameDoc || !frameDoc.body || !frameWin) return null;

    const framePath = frameWin.location?.pathname || "";
    const useFrameLoc = /^\/(?:ar|en)(?:\/|$)/i.test(framePath);
    const rawPath = useFrameLoc ? framePath : window.location.pathname || "/ar";
    const rawSearch = useFrameLoc ? frameWin.location.search || "" : window.location.search || "";
    const sp = new URLSearchParams(rawSearch);
    sp.delete("__frame");
    const cleanUrl = rawPath + (sp.toString() ? `?${sp.toString()}` : "");
    const title = (frameDoc.title || document.title || "").trim();
    const baseOrigin = frameWin.location.origin || window.location.origin;

    const linkByHref = new Map<
      string,
      { priority: number; node: InteractiveElementNode; visible: boolean }
    >();
    const controls: InteractiveElementNode[] = [];
    let counter = 0;

    const ensureJsId = (el: HTMLElement, prefix: string): string => {
      const existing = el.getAttribute("data-js-id");
      if (existing) return existing;
      counter++;
      const id = `${prefix}${counter}`;
      try {
        el.setAttribute("data-js-id", id);
      } catch {
        // ignore
      }
      return id;
    };

    // 1. Collect links across the entire live B.TECH page (including header/nav/main/footer)
    const anchors = frameDoc.body.querySelectorAll<HTMLAnchorElement>("a[href]");
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      const rawHref = a.getAttribute("href") || "";
      const normHref = normalizeBtechHref(rawHref, baseOrigin);
      if (!normHref) continue;

      const visible = isRenderedVisible(a, frameWin);
      const priority = classifyLinkPriority(normHref);
      // Keep collapsed nav category/core links and offscreen carousel product links so route learning discovers them immediately
      if (!visible && priority > 2) continue;

      const textContent = getElementLabel(a);
      const prev = linkByHref.get(normHref);
      if (prev) {
        // Prefer visible link or richer label for the same href
        if (
          (!prev.visible && visible) ||
          (textContent.length > (prev.node.textContent || "").length && prev.visible === visible)
        ) {
          prev.visible = visible;
          prev.node = {
            jsId: ensureJsId(a, "a"),
            tag: "a",
            textContent: textContent || normHref,
            href: normHref,
          };
        }
        continue;
      }

      linkByHref.set(normHref, {
        priority,
        visible,
        node: {
          jsId: ensureJsId(a, "a"),
          tag: "a",
          textContent: textContent || normHref,
          href: normHref,
        },
      });
    }

    // 2. Collect visible interactive controls (buttons, inputs, selects) on the active page
    const ctrlEls = frameDoc.body.querySelectorAll<HTMLElement>(
      'button, input:not([type="hidden"]), select, textarea, [role="button"]',
    );
    for (let i = 0; i < ctrlEls.length && controls.length < 40; i++) {
      const el = ctrlEls[i];
      if (!isRenderedVisible(el, frameWin)) continue;
      const tag = el.tagName.toLowerCase();
      const label = getElementLabel(el);
      const testId = el.getAttribute("data-testid") || "";
      if (!label && !testId) continue;

      controls.push({
        jsId: ensureJsId(el, tag === "button" ? "btn" : "el"),
        tag,
        textContent: label || testId,
      });
    }

    const sortedLinks = Array.from(linkByHref.values())
      .sort((a, b) => a.priority - b.priority)
      .map((entry) => entry.node);

    // Combine: Tier 0/1 nav & category links, Tier 2 product links, visible controls, then remaining links
    const tier01 = sortedLinks.filter((n) => classifyLinkPriority(n.href || "") <= 1);
    const tier2 = sortedLinks.filter((n) => classifyLinkPriority(n.href || "") === 2).slice(0, 60);
    const tier4 = sortedLinks.filter((n) => classifyLinkPriority(n.href || "") > 2).slice(0, 25);

    const interactiveElements: InteractiveElementNode[] = [
      ...tier01,
      ...tier2,
      ...controls,
      ...tier4,
    ].slice(0, 180);

    return {
      ts: String(Date.now()),
      url: cleanUrl,
      title,
      nIntr: interactiveElements.length,
      interactiveElements,
    };
  } catch (err) {
    console.warn("[Page Automation] collectLiveBtechDOM fallback:", err);
    return null;
  }
}

// ===== DOM Collection (live B.TECH iframe first, fallback to generic serializer) =====
function collectDOM(): DOMElementsJSON {
  return collectLiveBtechDOM() || collectDOMSnapshot();
}

// ===== Action Execution (using siteAutomation) =====
interface ActionResult {
  success: boolean;
  error?: string;
  [key: string]: unknown;
}

async function executeAction(
  action: string,
  data: Record<string, unknown>,
): Promise<ActionResult> {
  try {
    switch (action) {
      case "click_button": {
        const jsId = data.jsId as string;
        const success = SiteAutomation.click_button(jsId);
        if (success) return { success: true };
        const lastErr = (
          SiteAutomation as unknown as { lastError?: string }
        ).lastError;
        return {
          success: false,
          error:
            lastErr === "Button is disabled"
              ? "Button is disabled"
              : "Element not found",
        };
      }

      case "btech_rpc": {
        const rpcAction = String(data.rpcAction || "").trim();
        const rpcPayload =
          data.payload && typeof data.payload === "object"
            ? (data.payload as Record<string, unknown>)
            : {};
        if (!rpcAction) {
          return { success: false, ok: false, reason: "missing_action" };
        }

        const res = await fetch("/api/btech-rpc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ action: rpcAction, payload: rpcPayload }),
        });
        const rpcResult = (await res.json()) as Record<string, unknown>;

        const win = window as unknown as {
          __btechRefreshStore?: (hint?: { totalQuantity?: number }) => void;
          __btechSetLocation?: (
            region: { id: number; nameEn: string; nameAr: string },
            district: { id: number; nameEn: string; nameAr: string } | null,
          ) => boolean;
        };

        const computeCartQty = (cartObj: unknown): number | undefined => {
          if (!cartObj || typeof cartObj !== "object") return undefined;
          const items = (cartObj as { items?: Array<{ quantity?: number }> }).items;
          if (!Array.isArray(items)) return undefined;
          return items.reduce((sum, it) => sum + (Number(it?.quantity) || 0), 0);
        };

        if (
          rpcResult.ok === true &&
          (rpcAction === "add_to_cart" ||
            rpcAction === "update_cart_quantity" ||
            rpcAction === "remove_from_cart" ||
            rpcAction === "add_to_favourites" ||
            rpcAction === "remove_from_favourites")
        ) {
          const totalQuantity = computeCartQty(rpcResult.cart);
          win.__btechRefreshStore?.(
            typeof totalQuantity === "number" ? { totalQuantity } : undefined,
          );
        } else if (rpcAction === "get_cart" && Array.isArray(rpcResult.items)) {
          // Self-heal UI if backend cart count differs from the live header badge
          try {
            const totalQty = (rpcResult.items as Array<{ quantity?: number }>).reduce(
              (sum, it) => sum + (Number(it?.quantity) || 0),
              0,
            );
            const liveFrame = document.getElementById("btech-live-frame") as HTMLIFrameElement | null;
            const badgeText =
              liveFrame?.contentDocument
                ?.querySelector('[data-testid="cart-trigger"]')
                ?.textContent?.replace(/[^0-9]/g, "") || "0";
            if (Number(badgeText) !== totalQty) {
              win.__btechRefreshStore?.({ totalQuantity: totalQty });
            }
          } catch {
            // ignore
          }
        }

        if (rpcAction === "set_location" && rpcResult.ok === true) {
          const region = rpcResult.region as
            | { id: number; nameEn: string; nameAr: string }
            | undefined;
          const district =
            (rpcResult.district as
              | { id: number; nameEn: string; nameAr: string }
              | null
              | undefined) ?? null;
          if (region) {
            win.__btechSetLocation?.(region, district);
          }
          return { success: true, ok: true };
        }

        return {
          success: rpcResult.ok !== false,
          ...rpcResult,
        };
      }

      case "open_cart": {
        const win = window as unknown as {
          __btechOpenCart?: () =>
            | Promise<{ ok: boolean; reason?: string } | boolean>
            | { ok: boolean; reason?: string }
            | boolean;
        };
        if (typeof win.__btechOpenCart !== "function") {
          return { success: false, ok: false, reason: "cart_unavailable" };
        }
        const rawRes = await win.__btechOpenCart();
        if (typeof rawRes === "boolean") {
          return {
            success: rawRes,
            ok: rawRes,
            ...(rawRes ? {} : { reason: "drawer_did_not_open" }),
          };
        }
        const ok = rawRes?.ok === true;
        return {
          success: ok,
          ok,
          ...(!ok && rawRes?.reason ? { reason: rawRes.reason } : {}),
        };
      }

      case "close_panel": {
        const panel = String(data.panel || "popup").trim().toLowerCase();
        const win = window as unknown as {
          __btechClosePanel?: (
            panel: string,
          ) =>
            | Promise<{ ok: boolean; reason?: string } | boolean>
            | { ok: boolean; reason?: string }
            | boolean;
        };
        if (typeof win.__btechClosePanel !== "function") {
          return { success: false, ok: false, reason: "not_open" };
        }
        const rawRes = await win.__btechClosePanel(panel);
        if (typeof rawRes === "boolean") {
          return {
            success: rawRes,
            ok: rawRes,
            ...(rawRes ? {} : { reason: "not_open" }),
          };
        }
        const ok = rawRes?.ok === true;
        return {
          success: ok,
          ok,
          ...(!ok ? { reason: rawRes?.reason || "not_open" } : {}),
        };
      }

      case "show_products": {
        const win = window as unknown as {
          __btechShowProducts?: (payload: Record<string, unknown>) => boolean;
        };
        const ok = win.__btechShowProducts
          ? win.__btechShowProducts(data)
          : false;
        return { success: ok, ok };
      }

      case "fill_input": {
        const success = SiteAutomation.fill_input(
          data.jsId as string,
          (data.value as string) || "",
        );
        return { success, error: success ? undefined : "Element not found" };
      }

      case "select_option": {
        const success = SiteAutomation.select_option(
          data.jsId as string,
          (data.optionText as string) || (data.optionValue as string) || "",
        );
        return { success, error: success ? undefined : "Option not found" };
      }

      case "set_checkbox": {
        const success = SiteAutomation.set_checkbox(
          data.jsId as string,
          data.checked as boolean | undefined,
        );
        return { success, error: success ? undefined : "Element not found" };
      }

      case "set_radio": {
        const success = SiteAutomation.set_radio(
          data.jsId as string,
          data.value as string | undefined,
        );
        return { success, error: success ? undefined : "Element not found" };
      }

      case "navigate": {
        if (data.url) {
          const success = SiteAutomation.navigate(data.url as string);
          return { success, error: success ? undefined : "Navigation failed" };
        }
        return { success: false, error: "No URL provided" };
      }

      case "open_mat_select": {
        const success = SiteAutomation.open_mat_select(data.jsId as string);
        return { success, error: success ? undefined : "Element not found" };
      }

      case "select_mat_option": {
        // Try by jsId first
        if (data.jsId) {
          const success = SiteAutomation.select_mat_option(data.jsId as string);
          if (success) return { success: true };
        }

        // Fallback: find mat-option by text
        if (data.optionText) {
          const options = document.querySelectorAll("mat-option");
          for (const opt of Array.from(options)) {
            if ((opt as HTMLElement).textContent?.trim() === data.optionText) {
              (opt as HTMLElement).click();
              return { success: true };
            }
          }
        }
        return { success: false, error: "Mat-option not found" };
      }

      case "add_to_cart": {
        if (typeof SiteAutomation.add_to_cart !== "function") {
          return { success: false, error: "add_to_cart not available" };
        }
        const qty = (data.quantity as string) ?? "1";
        const warrantyIdx =
          typeof data.warranty_index === "number" ? data.warranty_index : -1;
        const success = SiteAutomation.add_to_cart(qty, warrantyIdx);
        return { success, error: success ? undefined : "add_to_cart failed" };
      }

      case "checkout": {
        if (typeof SiteAutomation.checkout !== "function") {
          return { success: false, error: "checkout not available" };
        }
        const country = data.country as string;
        const phoneOrEmail = data.phoneOrEmail as string;
        if (!country || typeof country !== "string") {
          return { success: false, error: "country required" };
        }
        if (!phoneOrEmail || typeof phoneOrEmail !== "string") {
          return { success: false, error: "phoneOrEmail (phone_number or email) required" };
        }
        const success = SiteAutomation.checkout(
          country.trim(),
          phoneOrEmail.trim(),
        );
        return { success, error: success ? undefined : "checkout failed" };
      }

      case "select_stations": {
        const departureName = data.departureName as string;
        const arrivalName = data.arrivalName as string;
        if (!departureName || !arrivalName) {
          return {
            success: false,
            error: "departureName and arrivalName required",
          };
        }
        const ok = selectStations(departureName, arrivalName);
        return {
          success: ok,
          error: ok ? undefined : "select_stations failed",
        };
      }

      case "set_trip_type_and_date": {
        const tripType = data.tripType as string;
        const departureDateISO = data.departureDateISO as string;
        const returnDateISO = data.returnDateISO as string | undefined;
        if (!tripType || !departureDateISO) {
          return {
            success: false,
            error: "tripType and departureDateISO required",
          };
        }
        const ok = setTripTypeAndDateISO(
          tripType,
          departureDateISO,
          returnDateISO,
        );
        return {
          success: ok,
          error: ok ? undefined : "set_trip_type_and_date failed",
        };
      }

      case "set_passengers": {
        const adults = typeof data.adults === "number" ? data.adults : 0;
        const children = typeof data.children === "number" ? data.children : 0;
        const infants = typeof data.infants === "number" ? data.infants : 0;
        const ok = setPassengers(
          Math.max(1, adults),
          Math.max(0, children),
          Math.max(0, infants),
        );
        return {
          success: ok,
          error: ok ? undefined : "set_passengers failed",
        };
      }

      default:
        return { success: false, error: `Unknown action: ${action}` };
    }
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
}

// ===== Send DOM to Content Script =====
function sendDOM(domData: DOMElementsJSON): void {
  window.postMessage(
    {
      type: "voice-agent-dom-result",
      data: domData,
    },
    "*",
  );
  console.log("[Page Automation] DOM sent:", domData.nIntr, "elements");
}

// ===== Callback Functions for changeDetection and regenAndDiff =====
// These callbacks send postMessage instead of RPC (since we're in iframe mode)

function handleChangeDetection(data: {
  jsid: string;
  tag: string;
  type?: string | null;
  eventType: "click" | "change";
  value?: string | null;
  checked?: boolean | null;
  selectedOption?: string | null;
}): void {
  // Forward change detection events to content script
  window.postMessage(
    {
      type: "voice-agent-element-changed",
      data,
    },
    "*",
  );

  // Also send updated DOM after a short delay
  setTimeout(() => {
    const newDOM = collectDOM();
    lastDOMSnapshot = newDOM;
    sendDOM(newDOM);
  }, 200);
}

// ⚠️ CHANGED: This now handles BOTH added/removed AND general DOM changes
// The new regenAndDiff only has setDOMChangeCallback (not separate setAddedOrRemovedCallback)
function handleDOMChange(): void {
  // Send full DOM when elements change (added/removed/updated)
  console.log("[Page Automation] DOM changed, sending full DOM...");
  const newDOM = collectDOM();
  lastDOMSnapshot = newDOM;
  sendDOM(newDOM);
}

function handleUrlChange(): void {
  // Send full DOM when URL changes
  console.log("[Page Automation] URL changed, sending full DOM...");
  const newDOM = collectDOM();
  lastDOMSnapshot = newDOM;
  sendDOM(newDOM);
}

// ===== Message Handler =====
function handleMessage(event: MessageEvent): void {
  if (event.source !== window) return;
  if (!event.data || !event.data.type) return;

  // Handle DOM collection request
  if (event.data.type === "voice-agent-collect-dom") {
    console.log("[Page Automation] Collecting DOM...");
    const domData = collectDOM();
    lastDOMSnapshot = domData;
    sendDOM(domData);
  }

  // Handle action execution request
  if (event.data.type === "voice-agent-execute-action") {
    const { action, data, requestId } = event.data;
    console.log("[Page Automation] Executing action:", action);
    executeAction(action, data || {})
      .then((result) => {
        window.postMessage(
          {
            type: "voice-agent-action-result",
            requestId,
            ...result,
          },
          "*",
        );
      })
      .catch((err) => {
        window.postMessage(
          {
            type: "voice-agent-action-result",
            requestId,
            success: false,
            error: err instanceof Error ? err.message : String(err),
          },
          "*",
        );
      });
  }
}

// ⚠️ NOTE: MutationObserver and Navigation Detection are now AUTO-INITIALIZED
// by regenAndDiff.ts via detector.initialize() - no manual call needed!

// ===== Expose Globals (for debugging) =====
declare global {
  interface Window {
    __voiceAgentPageAutomation: {
      collectDOM: typeof collectDOM;
      executeAction: typeof executeAction;
    };
  }
}

window.__voiceAgentPageAutomation = {
  collectDOM,
  executeAction,
};

// ===== Iframe Creation (for script tag mode) =====
function createIframeEmbed(): void {
  if (!sandboxIdAttribute) return;

  // Check if already injected
  if (document.getElementById("lk-iframe-embed-wrapper")) {
    console.warn(
      "[Page Automation] Wrapper already exists, skipping iframe creation",
    );
    return;
  }

  console.log("[Page Automation] Creating iframe embed...");

  // Create wrapper div - anchored at bottom-right corner so inner .svw-fab at right:16px/bottom:16px matches viewport
  const wrapper = document.createElement("div");
  wrapper.id = "lk-iframe-embed-wrapper";
  let shrinkTimer: number | null = null;
  const SHRINK_DELAY_MS = 600;
  wrapper.style.cssText = `
    position: fixed !important;
    bottom: 0px !important;
    right: 0px !important;
    z-index: 2147483647 !important;
    width: 104px !important;
    height: 104px !important;
    border: none !important;
    background: transparent !important;
    pointer-events: auto !important;  /* ⚠️ عادي - بيستقبل clicks */
  `;

  // Create iframe
  const iframe = document.createElement("iframe");
  iframe.id = "lk-embed-iframe";

  // Build iframe src URL from sandboxId - use /embed-popup to get the rounded popup design
  try {
    const embedUrl = new URL("/embed-popup", sandboxIdAttribute);
    iframe.src = embedUrl.toString();
  } catch (e) {
    console.error("[Page Automation] Invalid sandbox ID:", sandboxIdAttribute);
    return;
  }

  iframe.style.cssText = `
    width: 100% !important;
    height: 100% !important;
    border: none !important;
    background: transparent !important;
    overflow: visible !important;
    pointer-events: auto !important;
  `;

  // Required permissions for microphone access
  iframe.allow = "microphone *; autoplay *";
  iframe.setAttribute("allowtransparency", "true");

  // Handle messages from iframe
  window.addEventListener("message", (event) => {
    // Verify origin matches sandboxId
    try {
      const serverOrigin = new URL(sandboxIdAttribute).origin;
      if (event.origin !== serverOrigin) {
        return;
      }
    } catch (e) {
      return;
    }

    if (!event.data || !event.data.type) {
      return;
    }

    const messageType = event.data.type;

    // Handle resize requests from iframe
    if (messageType === "lk-embed-resize") {
      const { width, height } = event.data;
      if (typeof width === "number" && typeof height === "number") {
        const currentWidth = wrapper.offsetWidth;
        const currentHeight = wrapper.offsetHeight;
        const isShrinking = width < currentWidth || height < currentHeight;
        const applyResize = (): void => {
          wrapper.style.width = `${width}px`;
          wrapper.style.height = `${height}px`;
        };

        if (shrinkTimer !== null) {
          window.clearTimeout(shrinkTimer);
          shrinkTimer = null;
        }

        console.log("[Page Automation] Resizing to:", width, "x", height);

        // Match sera behavior: grow immediately, delay shrink until close animation settles.
        if (isShrinking) {
          shrinkTimer = window.setTimeout(() => {
            applyResize();
            shrinkTimer = null;
          }, SHRINK_DELAY_MS);
        } else {
          applyResize();
        }
      }
    }

    // Handle ready signal - send initial DOM (plus a hydrated follow-up in case #btech-live-frame loads after #lk-embed-iframe)
    if (messageType === "lk-embed-ready") {
      console.log("[Page Automation] ✅ Iframe ready! Sending DOM...");
      iframeWindow = iframe.contentWindow;
      const pushSnapshot = () => {
        const domData = collectDOM();
        lastDOMSnapshot = domData;
        sendDOMToIframe(domData);
        return domData;
      };
      setTimeout(() => {
        const first = pushSnapshot();
        setTimeout(() => {
          const second = pushSnapshot();
          if ((first.nIntr || 0) === 0 && (second.nIntr || 0) === 0) {
            setTimeout(pushSnapshot, 1800);
          }
        }, 1400);
      }, 300);
    }

    // Handle DOM request from iframe
    if (messageType === "lk-request-dom") {
      console.log("[Page Automation] DOM requested by iframe");
      const domData = collectDOM();
      lastDOMSnapshot = domData;
      sendDOMToIframe(domData);
    }

    // Handle action execution request from iframe
    if (messageType === "lk-execute-action") {
      const { action, data, requestId } = event.data;
      console.log("[Page Automation] Action requested:", action);
      executeAction(action, data || {})
        .then((result) => {
          if (iframeWindow) {
            iframeWindow.postMessage(
              {
                type: "lk-action-result",
                requestId,
                ...result,
              },
              "*",
            );
          }

          if (action === "open_cart" || action === "close_panel") {
            // Drawer/popup open & close do not change the URL; avoid unnecessary dom_elements pushes
          } else if (action === "navigate") {
            // Let btech-frame-load / frame load push the real loaded page DOM; keep a fallback safety pass
            setTimeout(() => {
              const domData = collectDOM();
              lastDOMSnapshot = domData;
              sendDOMToIframe(domData);
            }, 1800);
          } else {
            setTimeout(() => {
              const domData = collectDOM();
              lastDOMSnapshot = domData;
              sendDOMToIframe(domData);
            }, 450);
            if (action === "click_button") {
              setTimeout(() => {
                const domData = collectDOM();
                lastDOMSnapshot = domData;
                sendDOMToIframe(domData);
              }, 1400);
            }
          }
        })
        .catch((err) => {
          if (iframeWindow) {
            iframeWindow.postMessage(
              {
                type: "lk-action-result",
                requestId,
                success: false,
                error: err instanceof Error ? err.message : String(err),
              },
              "*",
            );
          }
        });
    }

    // Handle popup open request from iframe (for script tag mode - trigger is in iframe)
    // This allows the iframe to request popup toggle from parent
    if (messageType === "lk-request-open-popup") {
      console.log("[Page Automation] Popup toggle requested from iframe");
      if (iframeWindow) {
        iframeWindow.postMessage({ type: "lk-open-popup" }, "*");
      }
    }
  });

  iframe.onload = () => {
    console.log("[Page Automation] Iframe loaded successfully");
    iframeWindow = iframe.contentWindow;
  };

  iframe.onerror = (e) => {
    console.error("[Page Automation] Iframe failed to load:", e);
  };

  wrapper.appendChild(iframe);
  document.body.appendChild(wrapper);
  console.log("[Page Automation] Iframe wrapper added to body");
}

// ===== Send DOM to iframe (script tag mode) =====
function sendDOMToIframe(domData: DOMElementsJSON): void {
  if (iframeWindow) {
    iframeWindow.postMessage(
      {
        type: "lk-dom-data",
        data: domData,
      },
      "*",
    );
    console.log(
      "[Page Automation] DOM sent to iframe:",
      domData.nIntr,
      "elements",
    );
  }
}

// ===== Main Initialization =====
function init(): void {
  console.log("[Page Automation] Initializing...");
  console.log(
    "[Page Automation] Mode:",
    isScriptTagMode
      ? "Script Tag (with iframe)"
      : "Extension (DOM collector only)",
  );

  // Initialize change detection (uses same utils as popup mode)
  console.log("[Page Automation] Initializing change detection...");
  initializeChangeDetection();

  // ⚠️ REMOVED: initializeRegenAndDiffMutationObserver() call
  // The new regenAndDiff auto-initializes via detector.initialize() when module loads
  console.log("[Page Automation] RegenAndDiff auto-initialized (class-based)");

  // Set up callbacks
  console.log("[Page Automation] Setting up callbacks...");

  if (isScriptTagMode) {
    let domSyncTimerA: number | null = null;
    let domSyncTimerB: number | null = null;

    const scheduleIframeDOMSync = (delayMs: number, secondPassMs?: number) => {
      if (domSyncTimerA !== null) {
        window.clearTimeout(domSyncTimerA);
        domSyncTimerA = null;
      }
      if (domSyncTimerB !== null) {
        window.clearTimeout(domSyncTimerB);
        domSyncTimerB = null;
      }
      domSyncTimerA = window.setTimeout(() => {
        domSyncTimerA = null;
        const newDOM = collectDOM();
        lastDOMSnapshot = newDOM;
        sendDOMToIframe(newDOM);
      }, delayMs);
      if (typeof secondPassMs === "number") {
        domSyncTimerB = window.setTimeout(() => {
          domSyncTimerB = null;
          const newDOM = collectDOM();
          lastDOMSnapshot = newDOM;
          sendDOMToIframe(newDOM);
        }, secondPassMs);
      }
    };

    // Script tag mode: send debounced DOM updates to iframe (avoid duplicate back-to-back DOM walks)
    setChangeDetectionCallback((data) => {
      window.postMessage(
        {
          type: "voice-agent-element-changed",
          data,
        },
        "*",
      );
      scheduleIframeDOMSync(250);
    });

    setAddedOrRemovedCallback(() => {
      scheduleIframeDOMSync(300);
    });

    setUrlChangeCallback(() => {
      scheduleIframeDOMSync(350);
    });

    // Listen for btech-frame-load updates (and direct iframe load) with debouncing
    window.addEventListener("message", (event: MessageEvent) => {
      if (event.data && event.data.type === "btech-frame-load") {
        scheduleIframeDOMSync(300, 1200);
      }
    });

    const liveFrameEl = document.getElementById("btech-live-frame");
    if (liveFrameEl) {
      liveFrameEl.addEventListener("load", () => {
        scheduleIframeDOMSync(350, 1300);
      });
    }

    // Create iframe
    createIframeEmbed();
  } else {
    // Extension mode: send DOM updates via postMessage to content script
    setChangeDetectionCallback(handleChangeDetection);
    setAddedOrRemovedCallback(handleDOMChange); // ⚠️ CHANGED: Now maps to setDOMChangeCallback
    setUrlChangeCallback(handleUrlChange);
  }

  // Initialize message handler (for extension mode communication)
  window.addEventListener("message", handleMessage);

  // Get initial DOM snapshot
  lastDOMSnapshot = collectDOM();

  // Notify content script that we're ready (extension mode)
  if (!isScriptTagMode) {
    window.postMessage({ type: "voice-agent-dom-collector-ready" }, "*");
  }

  console.log("[Page Automation] Initialized and listening for messages");
  console.log(
    "[Page Automation] Using unified utils: changeDetection, regenAndDiff (class-based), interactiveDomSerializer, siteAutomation",
  );
}

// Start when DOM is ready
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
