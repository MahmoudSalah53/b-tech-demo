import { NextResponse } from "next/server";

const BTECH_UPSTREAM = "https://btech.com";
const BTECH_NEXT_PREFIX = "/_btech/_next/";
const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function rewriteNextPaths(text: string): string {
  return text.replace(/(?<!\/_btech)\/_next\//g, BTECH_NEXT_PREFIX);
}

/**
 * Safely rewrites `/_next/` -> `/_btech/_next/` in React Flight (`text/x-component`)
 * streams while preserving exact byte lengths for length-prefixed Flight rows (`T`, binary tags).
 */
function rewriteFlightNextPaths(rawBuf: Buffer): Buffer {
  const outChunks: Buffer[] = [];
  let pos = 0;
  const len = rawBuf.length;

  while (pos < len) {
    // Look ahead up to 48 bytes for row header `id:TAGhexLen,`
    const headerSlice = rawBuf.subarray(pos, Math.min(len, pos + 48)).toString("latin1");
    const lenRowMatch = headerSlice.match(/^([0-9a-f]*:[TAOoUuSsLlGgMmVb])([0-9a-f]+),/);
    if (lenRowMatch) {
      const prefix = lenRowMatch[1];
      const byteLen = parseInt(lenRowMatch[2], 16);
      const headerBytes = Buffer.byteLength(lenRowMatch[0], "latin1");
      const payloadStart = pos + headerBytes;
      const payloadEnd = Math.min(len, payloadStart + byteLen);

      if (prefix.endsWith(":T") && payloadEnd === payloadStart + byteLen) {
        const chunkStr = rawBuf.subarray(payloadStart, payloadEnd).toString("utf8");
        if (chunkStr.includes("/_next/")) {
          const rewrittenBuf = Buffer.from(rewriteNextPaths(chunkStr), "utf8");
          outChunks.push(
            Buffer.from(`${prefix}${rewrittenBuf.length.toString(16)},`, "latin1"),
            rewrittenBuf,
          );
        } else {
          outChunks.push(rawBuf.subarray(pos, payloadEnd));
        }
      } else {
        outChunks.push(rawBuf.subarray(pos, payloadEnd));
      }
      pos = payloadEnd;
      continue;
    }

    // Standard newline-delimited Flight row (JSON, module refs, hints :HL[...], etc.)
    const nlIdx = rawBuf.indexOf(0x0a, pos);
    const lineEnd = nlIdx === -1 ? len : nlIdx + 1;
    const lineStr = rawBuf.subarray(pos, lineEnd).toString("utf8");
    if (lineStr.includes("/_next/")) {
      outChunks.push(Buffer.from(rewriteNextPaths(lineStr), "utf8"));
    } else {
      outChunks.push(rawBuf.subarray(pos, lineEnd));
    }
    pos = lineEnd;
  }

  return Buffer.concat(outChunks);
}

function isCheckoutPathServer(pathStr: string): boolean {
  return /(?:^|\/)checkout(?:\/|\?|#|$)/i.test(pathStr || "");
}

function cleanSetCookieHeader(rawCookie: string): string {
  return rawCookie
    .replace(/;\s*Secure/gi, "")
    .replace(/;\s*SameSite=Strict/gi, "; SameSite=Lax")
    .replace(/;\s*Domain=[^;]+/gi, "");
}

function appendUpstreamCookies(target: Headers, upstreamRes: Response): void {
  const upstreamCookies = upstreamRes.headers.getSetCookie
    ? upstreamRes.headers.getSetCookie()
    : [upstreamRes.headers.get("set-cookie") || ""].filter(Boolean);

  for (const rawCookie of upstreamCookies) {
    if (!rawCookie) continue;
    target.append("Set-Cookie", cleanSetCookieHeader(rawCookie));
  }
}

function normalizeUpstreamCookieForLocale(
  incomingCookie: string | null,
  locale: "ar" | "en",
): string {
  if (!incomingCookie) {
    return `NEXT_LOCALE=${locale}`;
  }
  if (/(?:^|;\s*)NEXT_LOCALE=/.test(incomingCookie)) {
    return incomingCookie.replace(
      /(^|;\s*)NEXT_LOCALE=[^;]*/,
      `$1NEXT_LOCALE=${locale}`,
    );
  }
  return `${incomingCookie}; NEXT_LOCALE=${locale}`;
}

function rewriteUpstreamLocation(
  rawLocation: string,
  addFrameParam: boolean,
): string {
  let loc = rawLocation.trim();
  try {
    if (/^https?:\/\/(?:www\.)?btech\.com(?:\/|$)/i.test(loc)) {
      const parsed = new URL(loc);
      loc = parsed.pathname + parsed.search + parsed.hash;
    }
  } catch {
    // keep as-is
  }
  if (addFrameParam && loc.startsWith("/") && !loc.startsWith("//")) {
    try {
      const u = new URL(loc, "http://localhost");
      u.searchParams.set("__frame", "1");
      loc = u.pathname + (u.search || "") + (u.hash || "");
    } catch {
      // ignore
    }
  }
  return loc;
}

export function buildHostShellHtml(
  locale: "ar" | "en",
  localPath: string,
  search: string,
  showCheckoutNoticeOnLoad = false,
): string {
  const params = new URLSearchParams(search || "");
  params.set("__frame", "1");
  const initialFrameSrc = `${localPath}?${params.toString()}`;
  const defaultTitle =
    locale === "ar"
      ? "بي.تك | B.TECH مصر - تسوق أجهزة منزلية وإلكترونيات"
      : "B.TECH | Egypt's Leading Appliances & Electronics Store";

  return `<!DOCTYPE html>
<html lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no" />
  <meta name="robots" content="noindex, nofollow, noarchive" />
  <title>${defaultTitle}</title>
  <link rel="icon" href="https://btech.com/favicon.ico" sizes="32x32" />
  <style id="ep-tab-guard-style">html { visibility: hidden; }</style>
  <script>
    (function () {
      try {
        if (window.sessionStorage.getItem("__ep_tab_verified") !== "1") {
          var nextTarget = window.location.pathname + window.location.search + window.location.hash;
          window.location.replace("/__auth/reenter?next=" + encodeURIComponent(nextTarget));
          return;
        }
      } catch (e) {}
      window.__epTabAuthorized = true;
      var gs = document.getElementById("ep-tab-guard-style");
      if (gs) gs.remove();
    })();
  </script>
  <style>
    :root {
      --ep-bar-h: 38px;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: #ffffff;
    }
    #eracoda-top-disclaimer {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      min-height: 38px;
      z-index: 2147483640;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      padding: 6px 14px;
      background: linear-gradient(90deg, #0b1424 0%, #101c33 50%, #0b1424 100%);
      border-bottom: 1px solid rgba(240, 165, 40, 0.35);
      color: #cbd5e1;
      font-family: system-ui, -apple-system, "Segoe UI", Tahoma, Roboto, sans-serif;
      font-size: 12.5px;
      line-height: 1.45;
      text-align: center;
      box-sizing: border-box;
      flex-wrap: wrap;
    }
    #eracoda-top-disclaimer .ep-top-logo {
      height: 13px;
      width: auto;
      display: block;
      flex: 0 0 auto;
    }
    #eracoda-top-disclaimer .ep-top-sep {
      width: 1px;
      height: 14px;
      background: rgba(255, 255, 255, 0.16);
      flex: 0 0 auto;
    }
    #eracoda-top-disclaimer strong {
      color: #ffffff;
      font-weight: 600;
    }
    #eracoda-top-disclaimer a {
      color: #f0a528;
      font-weight: 600;
      text-decoration: none;
      direction: ltr;
      unicode-bidi: isolate;
      margin-inline-start: 4px;
    }
    #eracoda-top-disclaimer a:hover {
      text-decoration: underline;
    }
    #btech-live-frame {
      position: fixed;
      top: var(--ep-bar-h);
      left: 0;
      right: 0;
      bottom: 0;
      width: 100vw;
      height: calc(100vh - var(--ep-bar-h));
      border: none;
      margin: 0;
      padding: 0;
      z-index: 1;
      background: #ffffff;
    }
    #lk-iframe-embed-wrapper {
      bottom: 0 !important;
      right: 0 !important;
    }
    #eracoda-demo-checkout-overlay {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      display: none;
      align-items: center;
      justify-content: center;
      padding: 20px;
      background: rgba(7, 12, 22, 0.76);
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      font-family: system-ui, -apple-system, "Segoe UI", Tahoma, Roboto, sans-serif;
    }
    #eracoda-demo-checkout-overlay.open {
      display: flex;
    }
    #eracoda-demo-checkout-card {
      position: relative;
      width: 100%;
      max-width: 440px;
      background: linear-gradient(180deg, #101c33 0%, #0b1424 100%);
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 16px;
      padding: 28px 24px 24px;
      color: #e2e8f0;
      text-align: center;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
    }
    #eracoda-demo-checkout-close {
      position: absolute;
      top: 12px;
      inset-inline-end: 12px;
      width: 32px;
      height: 32px;
      border: 0;
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.06);
      color: #94a3b8;
      font-size: 20px;
      line-height: 1;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: background .15s, color .15s;
    }
    #eracoda-demo-checkout-close:hover {
      background: rgba(255, 255, 255, 0.14);
      color: #ffffff;
    }
    #eracoda-demo-checkout-logo {
      height: 28px;
      width: auto;
      display: block;
      margin: 0 auto 16px;
    }
    #eracoda-demo-checkout-title {
      margin: 0 0 10px;
      font-size: 18px;
      font-weight: 700;
      color: #ffffff;
    }
    #eracoda-demo-checkout-body {
      margin: 0 0 22px;
      font-size: 14px;
      line-height: 1.8;
      color: #cbd5e1;
    }
    #eracoda-demo-checkout-body strong {
      color: #f0a528;
      font-weight: 600;
    }
    .eracoda-demo-actions {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    #eracoda-demo-checkout-go {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      width: 100%;
      height: 44px;
      border-radius: 10px;
      background: #f0a528;
      color: #0b1424;
      font-size: 14.5px;
      font-weight: 700;
      text-decoration: none;
      transition: background .15s;
    }
    #eracoda-demo-checkout-go:hover {
      background: #f5b942;
    }
    #eracoda-demo-checkout-back {
      width: 100%;
      height: 42px;
      border-radius: 10px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.04);
      color: #cbd5e1;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
      transition: background .15s, color .15s;
    }
    #eracoda-demo-checkout-back:hover {
      background: rgba(255, 255, 255, 0.1);
      color: #ffffff;
    }
    /* AI Voice Assistant show_products overlay (grid + side-by-side compare) */
    #eracoda-products-overlay {
      position: fixed;
      inset: 0;
      top: var(--ep-bar-h);
      z-index: 2147483645;
      display: none;
      align-items: flex-end;
      justify-content: center;
      padding: 20px;
      background: rgba(15, 23, 42, 0.56);
      backdrop-filter: blur(4px);
      -webkit-backdrop-filter: blur(4px);
      font-family: system-ui, -apple-system, "Segoe UI", Tahoma, Roboto, sans-serif;
      box-sizing: border-box;
    }
    #eracoda-products-overlay.open {
      display: flex;
    }
    #eracoda-products-panel {
      width: 100%;
      max-width: 1080px;
      max-height: calc(100vh - var(--ep-bar-h) - 44px);
      background: #ffffff;
      border-radius: 18px;
      box-shadow: 0 24px 64px rgba(15, 23, 42, 0.35);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: #0f172a;
    }
    .ep-prod-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 16px 20px;
      border-bottom: 1px solid #e2e8f0;
      background: #f8fafc;
    }
    .ep-prod-title-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .ep-prod-badge {
      background: #ff6a00;
      color: #ffffff;
      font-size: 11.5px;
      font-weight: 700;
      padding: 3px 9px;
      border-radius: 999px;
      flex: 0 0 auto;
    }
    .ep-prod-title {
      margin: 0;
      font-size: 16px;
      font-weight: 700;
      color: #0f172a;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .ep-prod-close {
      width: 34px;
      height: 34px;
      border: 0;
      border-radius: 999px;
      background: #e2e8f0;
      color: #334155;
      font-size: 20px;
      line-height: 1;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
    }
    .ep-prod-close:hover {
      background: #cbd5e1;
      color: #0f172a;
    }
    .ep-prod-body {
      padding: 18px 20px 24px;
      overflow-y: auto;
      flex: 1 1 auto;
    }
    .ep-prod-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(225px, 1fr));
      gap: 14px;
    }
    .ep-prod-card {
      position: relative;
      display: flex;
      flex-direction: column;
      border: 1px solid #e2e8f0;
      border-radius: 14px;
      padding: 12px;
      background: #ffffff;
      cursor: pointer;
      transition: transform .15s, box-shadow .15s, border-color .15s;
      text-align: start;
    }
    .ep-prod-card:hover {
      transform: translateY(-2px);
      border-color: #ff6a00;
      box-shadow: 0 10px 24px rgba(15, 23, 42, 0.1);
    }
    .ep-prod-index {
      position: absolute;
      top: 10px;
      inset-inline-start: 10px;
      z-index: 2;
      min-width: 24px;
      height: 24px;
      padding: 0 6px;
      border-radius: 999px;
      background: #0f172a;
      color: #ffffff;
      font-size: 12px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .ep-prod-img-wrap {
      position: relative;
      width: 100%;
      height: 155px;
      border-radius: 10px;
      background: #f8fafc;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      margin-bottom: 10px;
    }
    .ep-prod-img-wrap img {
      max-width: 90%;
      max-height: 90%;
      object-fit: contain;
    }
    .ep-prod-pills {
      position: absolute;
      top: 8px;
      inset-inline-end: 8px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      align-items: flex-end;
    }
    .ep-pill {
      font-size: 10.5px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 999px;
    }
    .ep-pill-disc { background: #dc2626; color: #ffffff; }
    .ep-pill-best { background: #fef3c7; color: #92400e; }
    .ep-pill-oos { background: #f1f5f9; color: #64748b; }
    .ep-prod-brand {
      font-size: 11.5px;
      font-weight: 600;
      color: #64748b;
      margin-bottom: 4px;
    }
    .ep-prod-name {
      font-size: 13.5px;
      font-weight: 600;
      color: #0f172a;
      line-height: 1.45;
      margin-bottom: 8px;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .ep-prod-price-row {
      display: flex;
      align-items: baseline;
      gap: 8px;
      margin-top: auto;
      margin-bottom: 8px;
      flex-wrap: wrap;
    }
    .ep-prod-price {
      font-size: 16px;
      font-weight: 800;
      color: #0f172a;
    }
    .ep-prod-base {
      font-size: 12px;
      color: #94a3b8;
      text-decoration: line-through;
    }
    .ep-prod-attrs {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .ep-attr-chip {
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 6px;
      background: #f1f5f9;
      color: #475569;
    }
    .ep-compare-wrap {
      overflow-x: auto;
    }
    .ep-compare-table {
      width: 100%;
      border-collapse: collapse;
      min-width: 520px;
    }
    .ep-compare-table th,
    .ep-compare-table td {
      border: 1px solid #e2e8f0;
      padding: 10px 12px;
      vertical-align: top;
      font-size: 13px;
    }
    .ep-compare-table th {
      background: #f8fafc;
      font-weight: 700;
      color: #334155;
      width: 150px;
      text-align: start;
    }
    .ep-compare-btn {
      margin-top: 8px;
      width: 100%;
      height: 36px;
      border: 0;
      border-radius: 8px;
      background: #ff6a00;
      color: #ffffff;
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
    }
    .ep-compare-btn:hover {
      background: #e55f00;
    }
  </style>
</head>
<body>
  <div id="eracoda-top-disclaimer" dir="${locale === "ar" ? "rtl" : "ltr"}">
    <img class="ep-top-logo" src="/eracoda-logo-dark.png" alt="EraCoda" />
    <span class="ep-top-sep" aria-hidden="true"></span>
    <span id="eracoda-top-disclaimer-text"></span>
  </div>

  <iframe
    id="btech-live-frame"
    src="about:blank"
    allow="fullscreen *; geolocation *; autoplay *; clipboard-write *"
  ></iframe>

  <div id="eracoda-products-overlay" role="dialog" aria-modal="true" aria-labelledby="eracoda-products-title">
    <div id="eracoda-products-panel">
      <div class="ep-prod-header">
        <div class="ep-prod-title-wrap">
          <span class="ep-prod-badge" id="eracoda-products-count"></span>
          <h2 class="ep-prod-title" id="eracoda-products-title"></h2>
        </div>
        <button type="button" class="ep-prod-close" id="eracoda-products-close" aria-label="Close">&times;</button>
      </div>
      <div class="ep-prod-body" id="eracoda-products-body"></div>
    </div>
  </div>

  <div id="eracoda-demo-checkout-overlay" role="dialog" aria-modal="true" aria-labelledby="eracoda-demo-checkout-title">
    <div id="eracoda-demo-checkout-card">
      <button type="button" id="eracoda-demo-checkout-close" aria-label="Close">&times;</button>
      <img id="eracoda-demo-checkout-logo" src="/eracoda-logo-dark.png" alt="EraCoda" />
      <h2 id="eracoda-demo-checkout-title">هذا الموقع للعرض والتجربة فقط</h2>
      <p id="eracoda-demo-checkout-body"></p>
      <div class="eracoda-demo-actions">
        <a id="eracoda-demo-checkout-go" href="https://btech.com/${locale}" target="_blank" rel="noopener noreferrer"></a>
        <button type="button" id="eracoda-demo-checkout-back"></button>
      </div>
    </div>
  </div>

  <script>
    (function () {
      if (!window.__epTabAuthorized) return;
      var INITIAL_FRAME_SRC = ${JSON.stringify(initialFrameSrc)};
      var frame = document.getElementById("btech-live-frame");
      var topBar = document.getElementById("eracoda-top-disclaimer");
      var topBarText = document.getElementById("eracoda-top-disclaimer-text");
      var checkoutOverlay = document.getElementById("eracoda-demo-checkout-overlay");
      var checkoutCard = document.getElementById("eracoda-demo-checkout-card");
      var checkoutTitle = document.getElementById("eracoda-demo-checkout-title");
      var checkoutBody = document.getElementById("eracoda-demo-checkout-body");
      var checkoutGo = document.getElementById("eracoda-demo-checkout-go");
      var checkoutBack = document.getElementById("eracoda-demo-checkout-back");
      var checkoutClose = document.getElementById("eracoda-demo-checkout-close");

      function syncTopBarHeight() {
        if (!topBar) return;
        var h = topBar.offsetHeight || 38;
        document.documentElement.style.setProperty("--ep-bar-h", h + "px");
      }

      function detectLangFromPath(pathStr) {
        if (/^\\/ar(?:\\/|$)/i.test(pathStr || "")) return "ar";
        if (/^\\/en(?:\\/|$)/i.test(pathStr || "")) return "en";
        return ${JSON.stringify(locale)};
      }

      function updateTopDisclaimerBar(langHint) {
        if (!topBar || !topBarText) return;
        var activeLang =
          langHint === "ar" || langHint === "en"
            ? langHint
            : detectLangFromPath(window.location.pathname);
        if (activeLang === "en") {
          document.documentElement.lang = "en";
          document.documentElement.dir = "ltr";
          topBar.setAttribute("dir", "ltr");
          topBarText.innerHTML =
            '<strong>Technical Demo</strong> by EraCoda for AI voice assistant preview — Not the official B.TECH store. For real shopping visit <a href="https://btech.com/en" target="_blank" rel="noopener noreferrer">btech.com</a>';
        } else {
          document.documentElement.lang = "ar";
          document.documentElement.dir = "rtl";
          topBar.setAttribute("dir", "rtl");
          topBarText.innerHTML =
            'هذه <strong>بيئة عرض وتجربة تقنية</strong> من EraCoda لاستعراض المساعد الصوتي، وليست الموقع الرسمي لبي.تك — للتسوق الفعلي: <a href="https://btech.com/ar" target="_blank" rel="noopener noreferrer">btech.com</a>';
        }
        syncTopBarHeight();
      }

      updateTopDisclaimerBar(${JSON.stringify(locale)});
      window.addEventListener("resize", syncTopBarHeight);

      if (frame) {
        frame.src = INITIAL_FRAME_SRC;
      }

      function isCheckoutPath(pathStr) {
        return /(?:^|\\/)checkout(?:\\/|\\?|#|$)/i.test(String(pathStr || ""));
      }

      window.__showEraCodaCheckoutModal = function (preferredLang) {
        if (!checkoutOverlay || !checkoutCard) return;
        var activeLang =
          preferredLang === "ar" || preferredLang === "en"
            ? preferredLang
            : detectLangFromPath(window.location.pathname);

        if (activeLang === "en") {
          checkoutCard.setAttribute("dir", "ltr");
          checkoutTitle.textContent = "Demo Environment Only";
          checkoutBody.innerHTML =
            "This site is a technical demo by <strong>EraCoda</strong> to showcase the AI voice assistant. Checkout and real orders are disabled here. To complete your purchase, please visit the official B.TECH store.";
          checkoutGo.textContent = "Go to Official B.TECH Store (btech.com)";
          checkoutGo.setAttribute("href", "https://btech.com/en");
          checkoutBack.textContent = "Continue Browsing";
        } else {
          checkoutCard.setAttribute("dir", "rtl");
          checkoutTitle.textContent = "هذا الموقع للعرض والتجربة فقط";
          checkoutBody.innerHTML =
            "هذه بيئة عرض تقنية مقدّمة من <strong>EraCoda</strong> لتجربة المساعد الصوتي الذكي، ولا يمكن إتمام عمليات الشراء أو الدفع من خلالها. لإتمام طلبك والتسوق الفعلي يُرجى التوجه إلى الموقع الرسمي لمتجر بي.تك (B.TECH).";
          checkoutGo.textContent = "التوجه إلى موقع بي.تك الرسمي (btech.com)";
          checkoutGo.setAttribute("href", "https://btech.com/ar");
          checkoutBack.textContent = "العودة للتصفح";
        }
        checkoutOverlay.classList.add("open");
      };

      function closeCheckoutModal() {
        if (checkoutOverlay) checkoutOverlay.classList.remove("open");
      }

      if (checkoutClose) checkoutClose.addEventListener("click", closeCheckoutModal);
      if (checkoutBack) checkoutBack.addEventListener("click", closeCheckoutModal);
      if (checkoutOverlay) {
        checkoutOverlay.addEventListener("click", function (ev) {
          if (ev.target === checkoutOverlay) closeCheckoutModal();
        });
      }
      window.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape") {
          closeCheckoutModal();
          if (typeof window.__btechCloseProducts === "function") {
            window.__btechCloseProducts();
          }
        }
      });

      // Product results & side-by-side comparison overlay (for show_products RPC)
      var productsOverlay = document.getElementById("eracoda-products-overlay");
      var productsPanel = document.getElementById("eracoda-products-panel");
      var productsTitle = document.getElementById("eracoda-products-title");
      var productsCount = document.getElementById("eracoda-products-count");
      var productsBody = document.getElementById("eracoda-products-body");
      var productsClose = document.getElementById("eracoda-products-close");

      function escapeHtml(str) {
        return String(str == null ? "" : str)
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
      }

      function pickLocalized(val, lang) {
        if (!val) return "";
        if (typeof val === "string") return val;
        return val[lang] || val.ar || val.en || "";
      }

      function formatEgp(amount, lang) {
        var num = Number(amount);
        if (!isFinite(num)) return "";
        var formatted = num.toLocaleString(lang === "ar" ? "en-US" : "en-US");
        return lang === "ar" ? formatted + " ج.م" : formatted + " EGP";
      }

      window.__btechCloseProducts = function () {
        if (productsOverlay) productsOverlay.classList.remove("open");
      };

      if (productsClose) productsClose.addEventListener("click", window.__btechCloseProducts);
      if (productsOverlay) {
        productsOverlay.addEventListener("click", function (ev) {
          if (ev.target === productsOverlay) window.__btechCloseProducts();
        });
      }

      window.__btechShowProducts = function (payload) {
        if (!productsOverlay || !productsPanel || !productsBody) return false;
        var data = payload && typeof payload === "object" ? payload : {};
        var products = Array.isArray(data.products) ? data.products : [];
        var layout = data.layout === "compare" ? "compare" : "grid";
        var activeLang = detectLangFromPath(window.location.pathname);

        productsPanel.setAttribute("dir", activeLang === "ar" ? "rtl" : "ltr");
        if (productsTitle) {
          productsTitle.textContent =
            data.title ||
            (layout === "compare"
              ? activeLang === "ar" ? "مقارنة المنتجات" : "Product Comparison"
              : activeLang === "ar" ? "نتائج البحث" : "Search Results");
        }
        if (productsCount) {
          var totalNum = typeof data.total === "number" ? data.total : products.length;
          productsCount.textContent =
            activeLang === "ar" ? totalNum + " منتج" : totalNum + " items";
        }

        if (products.length === 0) {
          productsBody.innerHTML =
            '<div style="text-align:center;padding:36px 12px;color:#64748b;font-size:14px;">' +
            (activeLang === "ar" ? "لا توجد منتجات مطابقة حالياً." : "No matching products found.") +
            "</div>";
          productsOverlay.classList.add("open");
          return true;
        }

        if (layout === "compare") {
          var attrKeysMap = {};
          var attrKeys = [];
          for (var i = 0; i < products.length; i++) {
            var attrs = products[i] && products[i].attributes;
            if (attrs && typeof attrs === "object") {
              var ks = Object.keys(attrs);
              for (var k = 0; k < ks.length; k++) {
                if (!attrKeysMap[ks[k]]) {
                  attrKeysMap[ks[k]] = true;
                  attrKeys.push(ks[k]);
                }
              }
            }
          }

          var html = '<div class="ep-compare-wrap"><table class="ep-compare-table"><thead><tr><th></th>';
          for (var c = 0; c < products.length; c++) {
            var p = products[c] || {};
            var pName = pickLocalized(p.name, activeLang);
            var pBrand = pickLocalized(p.brand, activeLang);
            var pUrl = pickLocalized(p.url, activeLang) || ("/" + activeLang + "/p/" + (p.slug || p.id || p.productId || ""));
            var thumb = p.thumbnail || "";
            html +=
              '<td style="min-width:190px;">' +
              '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">' +
              '<span style="background:#0f172a;color:#fff;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;">#' + (c + 1) + "</span>" +
              (p.inStock === false
                ? '<span class="ep-pill ep-pill-oos">' + (activeLang === "ar" ? "غير متوفر" : "Out of stock") + "</span>"
                : "") +
              "</div>" +
              (thumb ? '<div class="ep-prod-img-wrap" style="height:120px;"><img src="' + escapeHtml(thumb) + '" alt="' + escapeHtml(pName) + '" /></div>' : "") +
              '<div class="ep-prod-brand">' + escapeHtml(pBrand) + "</div>" +
              '<div class="ep-prod-name">' + escapeHtml(pName) + "</div>" +
              '<button type="button" class="ep-compare-btn" data-ep-open-url="' + escapeHtml(pUrl) + '">' +
              (activeLang === "ar" ? "عرض المنتج" : "View Product") +
              "</button></td>";
          }
          html += "</tr></thead><tbody>";

          // Price row
          html += "<tr><th>" + (activeLang === "ar" ? "السعر" : "Price") + "</th>";
          for (var c2 = 0; c2 < products.length; c2++) {
            var pr = (products[c2] && products[c2].price) || {};
            var finalStr = formatEgp(pr.final, activeLang);
            var baseStr = pr.base && pr.base > pr.final ? formatEgp(pr.base, activeLang) : "";
            html +=
              '<td><div class="ep-prod-price">' + escapeHtml(finalStr) + "</div>" +
              (baseStr ? '<div class="ep-prod-base">' + escapeHtml(baseStr) + "</div>" : "") +
              "</td>";
          }
          html += "</tr>";

          // Attribute rows
          for (var a = 0; a < attrKeys.length; a++) {
            var aKey = attrKeys[a];
            html += "<tr><th>" + escapeHtml(aKey) + "</th>";
            for (var c3 = 0; c3 < products.length; c3++) {
              var aVal = products[c3] && products[c3].attributes ? products[c3].attributes[aKey] : "—";
              html += "<td>" + escapeHtml(aVal || "—") + "</td>";
            }
            html += "</tr>";
          }
          html += "</tbody></table></div>";
          productsBody.innerHTML = html;
        } else {
          var gridHtml = '<div class="ep-prod-grid">';
          for (var g = 0; g < products.length; g++) {
            var item = products[g] || {};
            var name = pickLocalized(item.name, activeLang);
            var brand = pickLocalized(item.brand, activeLang);
            var url = pickLocalized(item.url, activeLang) || ("/" + activeLang + "/p/" + (item.slug || item.id || item.productId || ""));
            var priceObj = item.price || {};
            var disc = Number(priceObj.discountPercent) || 0;
            var finalTxt = formatEgp(priceObj.final, activeLang);
            var baseTxt = priceObj.base && priceObj.base > priceObj.final ? formatEgp(priceObj.base, activeLang) : "";
            var attrsObj = item.attributes && typeof item.attributes === "object" ? item.attributes : {};
            var attrEntries = Object.entries(attrsObj).slice(0, 3);

            gridHtml +=
              '<div class="ep-prod-card" role="button" tabindex="0" data-ep-open-url="' + escapeHtml(url) + '">' +
              '<span class="ep-prod-index">' + (g + 1) + "</span>" +
              '<div class="ep-prod-img-wrap">' +
              (item.thumbnail ? '<img src="' + escapeHtml(item.thumbnail) + '" alt="' + escapeHtml(name) + '" loading="lazy" />' : "") +
              '<div class="ep-prod-pills">' +
              (disc > 0 ? '<span class="ep-pill ep-pill-disc">-' + disc + "%</span>" : "") +
              (item.isBestSeller ? '<span class="ep-pill ep-pill-best">' + (activeLang === "ar" ? "الأكثر مبيعاً" : "Best Seller") + "</span>" : "") +
              (item.inStock === false ? '<span class="ep-pill ep-pill-oos">' + (activeLang === "ar" ? "غير متوفر" : "Out of stock") + "</span>" : "") +
              "</div></div>" +
              '<div class="ep-prod-brand">' + escapeHtml(brand) + "</div>" +
              '<div class="ep-prod-name">' + escapeHtml(name) + "</div>" +
              '<div class="ep-prod-price-row">' +
              '<span class="ep-prod-price">' + escapeHtml(finalTxt) + "</span>" +
              (baseTxt ? '<span class="ep-prod-base">' + escapeHtml(baseTxt) + "</span>" : "") +
              "</div>" +
              (attrEntries.length
                ? '<div class="ep-prod-attrs">' +
                  attrEntries.map(function (kv) {
                    return '<span class="ep-attr-chip">' + escapeHtml(kv[1]) + "</span>";
                  }).join("") +
                  "</div>"
                : "") +
              "</div>";
          }
          gridHtml += "</div>";
          productsBody.innerHTML = gridHtml;
        }

        // Bind card/button clicks to navigate live B.TECH iframe and close overlay
        var openTargets = productsBody.querySelectorAll("[data-ep-open-url]");
        for (var t = 0; t < openTargets.length; t++) {
          openTargets[t].addEventListener("click", function () {
            var targetUrl = this.getAttribute("data-ep-open-url");
            window.__btechCloseProducts();
            if (targetUrl && typeof window.__btechLiveNavigate === "function") {
              window.__btechLiveNavigate(targetUrl);
            }
          });
        }

        productsOverlay.classList.add("open");
        return true;
      };
      if (${showCheckoutNoticeOnLoad ? "true" : "false"}) {
        setTimeout(function () {
          window.__showEraCodaCheckoutModal(${JSON.stringify(locale)});
        }, 250);
      }

      function toFrameUrl(pathname, search, hash) {
        var params = new URLSearchParams(search || "");
        params.set("__frame", "1");
        var qs = params.toString();
        return pathname + (qs ? "?" + qs : "") + (hash || "");
      }

      // Clean any leftover __frame param from the top-level browser URL bar
      try {
        var topUrl = new URL(window.location.href);
        if (topUrl.searchParams.has("__frame")) {
          topUrl.searchParams.delete("__frame");
          var cleanTop =
            topUrl.pathname +
            (topUrl.searchParams.toString() ? "?" + topUrl.searchParams.toString() : "") +
            topUrl.hash;
          window.history.replaceState(null, "", cleanTop);
        }
      } catch (e) {}

      if (window.location.hash && frame) {
        frame.src = toFrameUrl(window.location.pathname, window.location.search, window.location.hash);
      }

      window.__btechCurrentUrl =
        "https://btech.com" + window.location.pathname + window.location.search + window.location.hash;

      function isPanelElementVisible(el, win) {
        if (!el || !el.isConnected) return false;
        if (el.getAttribute("aria-hidden") === "true") return false;
        if (el.getAttribute("data-state") === "closed") return false;
        try {
          var st = (win || window).getComputedStyle(el);
          if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") {
            return false;
          }
        } catch (e) {}
        return el.getClientRects().length > 0;
      }

      function getLiveFrameContext() {
        try {
          var fWin = frame && frame.contentWindow;
          var fDoc = frame && (frame.contentDocument || (fWin && fWin.document));
          return { frameWin: fWin || null, frameDoc: fDoc || null };
        } catch (e) {
          return { frameWin: null, frameDoc: null };
        }
      }

      function isCartDrawerOpen() {
        var ctx = getLiveFrameContext();
        if (!ctx.frameDoc) return false;
        var drawer = ctx.frameDoc.querySelector('[data-testid="cart-drawer"]');
        return Boolean(drawer && isPanelElementVisible(drawer, ctx.frameWin));
      }

      function waitUntil(predicate, timeoutMs, intervalMs) {
        return new Promise(function (resolve) {
          var start = Date.now();
          function check() {
            var ok = false;
            try {
              ok = Boolean(predicate());
            } catch (e) {}
            if (ok) {
              resolve(true);
              return;
            }
            if (Date.now() - start >= timeoutMs) {
              resolve(false);
              return;
            }
            setTimeout(check, intervalMs || 50);
          }
          check();
        });
      }

      function isReactHydratedEl(el) {
        if (!el) return false;
        try {
          var ks = Object.keys(el);
          for (var i = 0; i < ks.length; i++) {
            if (ks[i].indexOf("__reactFiber$") === 0 || ks[i].indexOf("__reactProps$") === 0) {
              return true;
            }
          }
        } catch (e) {}
        return false;
      }

      window.__btechOpenCart = function () {
        if (typeof window.__btechCloseProducts === "function") {
          window.__btechCloseProducts();
        }
        closeCheckoutModal();

        // Already open: refresh active cart and confirm immediately (never click trigger which could toggle it closed)
        if (isCartDrawerOpen()) {
          if (typeof window.__btechRefreshStore === "function") {
            window.__btechRefreshStore({ forceActiveCartRefetch: true });
          }
          return Promise.resolve({ ok: true });
        }

        // Wait until cart-trigger exists AND React has hydrated its click handler before clicking
        return waitUntil(function () {
          var ctx = getLiveFrameContext();
          var btn = ctx.frameDoc && ctx.frameDoc.querySelector('[data-testid="cart-trigger"]');
          return Boolean(btn && isReactHydratedEl(btn));
        }, 2000, 60).then(function () {
          var ctx = getLiveFrameContext();
          var cartBtn = ctx.frameDoc ? ctx.frameDoc.querySelector('[data-testid="cart-trigger"]') : null;
          if (!cartBtn || typeof cartBtn.click !== "function") {
            return { ok: false, reason: "cart_unavailable" };
          }
          try {
            cartBtn.click();
          } catch (e) {
            return { ok: false, reason: "cart_click_failed" };
          }
          return waitUntil(isCartDrawerOpen, 900, 50).then(function (openedFirst) {
            if (openedFirst) {
              if (typeof window.__btechRefreshStore === "function") {
                window.__btechRefreshStore({ forceActiveCartRefetch: true });
              }
              return { ok: true };
            }
            // Retry click once in case React attached listeners right after the first click
            var ctx2 = getLiveFrameContext();
            var retryBtn = ctx2.frameDoc ? ctx2.frameDoc.querySelector('[data-testid="cart-trigger"]') : null;
            if (retryBtn && typeof retryBtn.click === "function") {
              try {
                retryBtn.click();
              } catch (e) {}
            }
            return waitUntil(isCartDrawerOpen, 1400, 50).then(function (openedSecond) {
              if (!openedSecond) {
                return { ok: false, reason: "drawer_did_not_open" };
              }
              if (typeof window.__btechRefreshStore === "function") {
                window.__btechRefreshStore({ forceActiveCartRefetch: true });
              }
              return { ok: true };
            });
          });
        });
      };

      window.__btechClosePanel = function (panel) {
        var kind = String(panel || "popup").trim().toLowerCase();

        // 1. Close Cart Drawer
        if (kind === "cart") {
          if (!isCartDrawerOpen()) {
            return Promise.resolve({ ok: false, reason: "not_open" });
          }
          var ctx = getLiveFrameContext();
          var drawer = ctx.frameDoc && ctx.frameDoc.querySelector('[data-testid="cart-drawer"]');
          var closeBtn =
            drawer &&
            (drawer.querySelector('[data-testid="drawer-header-close-button"]') ||
              drawer.querySelector('button[aria-label="Close"], button[aria-label*="close" i], button[aria-label*="إغلاق"]'));

          if (closeBtn && typeof closeBtn.click === "function") {
            try {
              closeBtn.click();
            } catch (e) {}
          } else if (ctx.frameDoc && ctx.frameWin) {
            try {
              var escEv = new ctx.frameWin.KeyboardEvent("keydown", {
                key: "Escape",
                code: "Escape",
                keyCode: 27,
                which: 27,
                bubbles: true,
                cancelable: true,
              });
              (drawer || ctx.frameDoc.body).dispatchEvent(escEv);
            } catch (e) {}
          }

          return waitUntil(function () { return !isCartDrawerOpen(); }, 500, 50).then(function (closedFirst) {
            if (closedFirst) return { ok: true };
            // Fallback: dispatch Escape + click Radix backdrop if still open
            var ctx2 = getLiveFrameContext();
            if (ctx2.frameDoc && ctx2.frameWin) {
              try {
                var esc2 = new ctx2.frameWin.KeyboardEvent("keydown", {
                  key: "Escape",
                  code: "Escape",
                  keyCode: 27,
                  which: 27,
                  bubbles: true,
                  cancelable: true,
                });
                ctx2.frameDoc.dispatchEvent(esc2);
                ctx2.frameDoc.body.dispatchEvent(esc2);
              } catch (e) {}
              try {
                var backdrop = ctx2.frameDoc.querySelector('[data-state="open"][aria-hidden="true"]');
                if (backdrop && typeof backdrop.click === "function") backdrop.click();
              } catch (e) {}
            }
            return waitUntil(function () { return !isCartDrawerOpen(); }, 1200, 50).then(function (closed) {
              return closed ? { ok: true } : { ok: false, reason: "close_failed" };
            });
          });
        }

        // 2. Close topmost popup (Host Shell overlays first, then B.TECH iframe popups/banners)
        if (checkoutOverlay && checkoutOverlay.classList.contains("open")) {
          closeCheckoutModal();
          return Promise.resolve({ ok: true });
        }

        if (productsOverlay && productsOverlay.classList.contains("open")) {
          if (typeof window.__btechCloseProducts === "function") {
            window.__btechCloseProducts();
          } else {
            productsOverlay.classList.remove("open");
          }
          return Promise.resolve({ ok: true });
        }

        var pCtx = getLiveFrameContext();
        if (!pCtx.frameDoc || !pCtx.frameWin) {
          return Promise.resolve({ ok: false, reason: "not_open" });
        }

        var popupSelectors = [
          '[role="dialog"]:not([data-testid="cart-drawer"])',
          '[role="alertdialog"]',
          '[aria-modal="true"]:not([data-testid="cart-drawer"])',
          '[data-testid*="modal" i]',
          '[data-testid*="popup" i]',
          '[data-testid*="cookie" i]',
          '[id*="cookie" i]',
          '[class*="cookie" i]',
          '[class*="newsletter" i]',
        ].join(", ");

        var rawCandidates = Array.prototype.slice.call(pCtx.frameDoc.querySelectorAll(popupSelectors));
        var visiblePopups = rawCandidates.filter(function (el) {
          if (!isPanelElementVisible(el, pCtx.frameWin)) return false;
          if (el.getAttribute("data-testid") === "cart-drawer") return false;
          if (el.closest && el.closest('[data-testid="cart-drawer"]')) return false;
          return true;
        });

        if (visiblePopups.length === 0) {
          return Promise.resolve({ ok: false, reason: "not_open" });
        }

        // Pick topmost popup (highest z-index, breaking ties by last in DOM)
        var topPopup = visiblePopups[visiblePopups.length - 1];
        var topZ = -1;
        for (var vp = 0; vp < visiblePopups.length; vp++) {
          try {
            var z = parseInt(pCtx.frameWin.getComputedStyle(visiblePopups[vp]).zIndex || "0", 10);
            if (!isNaN(z) && z >= topZ) {
              topZ = z;
              topPopup = visiblePopups[vp];
            }
          } catch (e) {}
        }

        var popupCloseBtn =
          topPopup.querySelector(
            'button[aria-label="Close"], button[aria-label*="close" i], button[aria-label*="إغلاق"], button[aria-label*="dismiss" i], [data-testid*="close" i], button[title*="close" i]'
          );

        if (!popupCloseBtn) {
          var innerBtns = topPopup.querySelectorAll("button, [role='button']");
          for (var ib = 0; ib < innerBtns.length; ib++) {
            var bTxt = (innerBtns[ib].innerText || innerBtns[ib].textContent || "").trim().toLowerCase();
            if (
              bTxt === "×" ||
              bTxt === "✕" ||
              bTxt === "x" ||
              bTxt === "close" ||
              bTxt === "إغلاق" ||
              bTxt === "اغلاق" ||
              bTxt === "no thanks" ||
              bTxt === "لا شكراً" ||
              bTxt === "لا شكرا" ||
              bTxt === "reject" ||
              bTxt === "رفض"
            ) {
              popupCloseBtn = innerBtns[ib];
              break;
            }
          }
        }

        if (popupCloseBtn && typeof popupCloseBtn.click === "function") {
          try {
            popupCloseBtn.click();
          } catch (e) {}
        } else {
          try {
            var escPop = new pCtx.frameWin.KeyboardEvent("keydown", {
              key: "Escape",
              code: "Escape",
              keyCode: 27,
              which: 27,
              bubbles: true,
              cancelable: true,
            });
            topPopup.dispatchEvent(escPop);
            pCtx.frameDoc.dispatchEvent(escPop);
          } catch (e) {}
        }

        return waitUntil(function () { return !isPanelElementVisible(topPopup, pCtx.frameWin); }, 450, 50).then(function (closed1) {
          if (closed1) return { ok: true };
          try {
            var escPop2 = new pCtx.frameWin.KeyboardEvent("keydown", {
              key: "Escape",
              code: "Escape",
              keyCode: 27,
              which: 27,
              bubbles: true,
              cancelable: true,
            });
            topPopup.dispatchEvent(escPop2);
            pCtx.frameDoc.dispatchEvent(escPop2);
            pCtx.frameDoc.body.dispatchEvent(escPop2);
          } catch (e) {}
          return waitUntil(function () { return !isPanelElementVisible(topPopup, pCtx.frameWin); }, 1000, 50).then(function (closed2) {
            return closed2 ? { ok: true } : { ok: false, reason: "close_failed" };
          });
        });
      };

      window.__btechRefreshStore = function (hint) {
        try {
          if (frame && frame.contentWindow) {
            if (typeof frame.contentWindow.__btechRefreshStore === "function") {
              return Boolean(frame.contentWindow.__btechRefreshStore(hint));
            }
            frame.contentWindow.postMessage({ type: "btech-refresh-store", hint: hint || null }, "*");
            return true;
          }
        } catch (e) {}
        return false;
      };

      window.__btechSetLocation = function (region, district) {
        try {
          var activeLang = detectLangFromPath(window.location.pathname);
          var storage = (frame && frame.contentWindow && frame.contentWindow.localStorage) || window.localStorage;
          var raw = storage.getItem("user");
          var parsed = raw ? JSON.parse(raw) : { state: { user: { id: "", firstName: "", lastName: "", mobileNumber: "", region: { id: 31, name: "Cairo" }, district: null, isGuest: true }, hasChangedLocation: false }, version: 0 };
          if (!parsed.state) parsed.state = {};
          if (!parsed.state.user) parsed.state.user = { id: "", firstName: "", lastName: "", mobileNumber: "", isGuest: true };
          var regionName = activeLang === "ar" ? (region.nameAr || region.nameEn) : (region.nameEn || region.nameAr);
          parsed.state.user.region = { id: Number(region.id), name: regionName };
          if (district && district.id) {
            var distName = activeLang === "ar" ? (district.nameAr || district.nameEn) : (district.nameEn || district.nameAr);
            parsed.state.user.district = { id: Number(district.id), name: distName };
          } else {
            parsed.state.user.district = null;
          }
          parsed.state.hasChangedLocation = true;
          storage.setItem("user", JSON.stringify(parsed));

          // Reload the live frame cleanly at the current route so B.TECH's header pin & delivery dates refresh
          if (frame) {
            frame.src = toFrameUrl(window.location.pathname, window.location.search, window.location.hash);
          }
          return true;
        } catch (err) {
          console.error("[B.TECH Live Proxy] setLocation error:", err);
          return false;
        }
      };

      window.__btechLiveNavigate = function (rawUrl, forceReload) {
        try {
          if (typeof window.__btechCloseProducts === "function") {
            window.__btechCloseProducts();
          }

          var parsed = new URL(rawUrl, window.location.origin);

          var isBtechHost =
            parsed.hostname === "btech.com" ||
            parsed.hostname === "www.btech.com" ||
            parsed.origin === window.location.origin;

          if (!isBtechHost) {
            return false;
          }

          var targetPath = parsed.pathname || "/${locale}";
          if (targetPath === "/") targetPath = "/${locale}";
          if (!/^\\/(?:en|ar)(?:\\/|$)/i.test(targetPath)) {
            if (isCheckoutPath(targetPath)) {
              window.__showEraCodaCheckoutModal(detectLangFromPath(window.location.pathname));
              return true;
            }
            targetPath = "/" + detectLangFromPath(window.location.pathname) + targetPath;
          }

          var targetLang = detectLangFromPath(targetPath);
          var currentLang = detectLangFromPath(window.location.pathname);

          // Normalize AI conventional paths to B.TECH's real routes
          if (/^\\/(?:en|ar)\\/search(?:\\/|$)/i.test(targetPath)) {
            targetPath = "/" + targetLang + "/s";
          } else if (/^\\/(?:en|ar)\\/wishlist(?:\\/|$)/i.test(targetPath)) {
            targetPath = "/" + targetLang + "/account/wishlist";
          } else if (/^\\/(?:en|ar)\\/cart(?:\\/|$)/i.test(targetPath)) {
            return window.__btechOpenCart();
          }

          if (isCheckoutPath(targetPath)) {
            window.__showEraCodaCheckoutModal(targetLang);
            return true;
          }

          var targetSearchParams = new URLSearchParams(parsed.search || "");
          targetSearchParams.delete("__frame");
          var targetSearch = targetSearchParams.toString()
            ? "?" + targetSearchParams.toString()
            : "";
          var targetHash = parsed.hash || "";
          var cleanUrl = targetPath + targetSearch + targetHash;

          // Keep NEXT_LOCALE cookie synchronized before loading the frame
          try {
            document.cookie =
              "NEXT_LOCALE=" + targetLang + "; path=/; max-age=31536000; SameSite=Lax";
          } catch (e) {}

          window.history.pushState(null, "", cleanUrl);
          window.__btechCurrentUrl = "https://btech.com" + cleanUrl;
          updateTopDisclaimerBar(targetLang);

          if (frame) {
            try {
              var currentFrameLoc = frame.contentWindow && frame.contentWindow.location;
              if (
                !forceReload &&
                currentLang === targetLang &&
                currentFrameLoc &&
                currentFrameLoc.origin === window.location.origin &&
                currentFrameLoc.pathname === targetPath &&
                currentFrameLoc.search === targetSearch &&
                targetHash
              ) {
                currentFrameLoc.hash = targetHash;
                return true;
              }
            } catch (e) {}

            frame.src = toFrameUrl(targetPath, targetSearch, targetHash);
          }
          return true;
        } catch (err) {
          console.error("[B.TECH Live Proxy] Navigation error:", err);
          return false;
        }
      };

      window.__alawalyLiveNavigate = window.__btechLiveNavigate;

      window.addEventListener("message", function (event) {
        if (!event.data || !event.data.type) return;

        if (event.data.type === "btech-frame-load") {
          var path = event.data.path || "/${locale}";
          var searchParams = new URLSearchParams(event.data.search || "");
          searchParams.delete("__frame");
          var search = searchParams.toString() ? "?" + searchParams.toString() : "";
          var hash = event.data.hash || "";
          var title = event.data.title;
          var cleanUrl = path + search + hash;

          if (
            window.location.pathname + window.location.search + window.location.hash !==
            cleanUrl
          ) {
            window.history.replaceState(null, "", cleanUrl);
          }
          if (title) {
            document.title = title;
          }
          window.__btechCurrentUrl = "https://btech.com" + cleanUrl;
          updateTopDisclaimerBar(detectLangFromPath(path));
        }

        if (event.data.type === "btech-frame-navigate" && event.data.url) {
          window.__btechLiveNavigate(event.data.url, Boolean(event.data.forceReload));
        }

        if (event.data.type === "btech-demo-checkout-blocked") {
          window.__showEraCodaCheckoutModal(event.data.lang);
        }

        if (event.data.type === "btech-refresh-store") {
          if (typeof window.__btechRefreshStore === "function") {
            window.__btechRefreshStore(event.data.hint || null);
          }
        }
      });

      window.addEventListener("popstate", function () {
        if (!frame) return;
        var nextLang = detectLangFromPath(window.location.pathname);
        updateTopDisclaimerBar(nextLang);
        try {
          document.cookie =
            "NEXT_LOCALE=" + nextLang + "; path=/; max-age=31536000; SameSite=Lax";
        } catch (e) {}
        var nextUrl = toFrameUrl(
          window.location.pathname,
          window.location.search,
          window.location.hash
        );
        frame.src = nextUrl;
      });
    })();
  </script>

  <script>
    (function () {
      if (!window.__epTabAuthorized) return;
      var s = document.createElement("script");
      s.src = "/page-automation.js?v=4";
      s.setAttribute("data-lk-sandbox-id", window.location.origin);
      document.body.appendChild(s);
    })();
  </script>
</body>
</html>`;
}

function transformBtechHtml(html: string, locale: "ar" | "en"): string {
  let output = html;

  // 1. Neutralize Cloudflare Rocket Loader mangled script types so Next.js scripts run natively
  output = output.replace(
    /\s+type=(["'])[a-f0-9]+-text\/javascript\1/gi,
    "",
  );

  // 2. Remove Cloudflare Rocket Loader, Insights beacon, and CF challenge scripts
  output = output.replace(
    /<script\b[^>]*rocket-loader\.min\.js[^>]*>\s*<\/script>/gi,
    "",
  );
  output = output.replace(
    /<script\b[^>]*cloudflareinsights\.com\/beacon\.min\.js[^>]*>\s*<\/script>/gi,
    "",
  );
  output = output.replace(
    /<script>\(function\(\)\{[\s\S]*?__CF\$cv\$params[\s\S]*?\}\)\(\);<\/script>/gi,
    "",
  );

  // 3. Isolate B.TECH's Next.js assets under /_btech/_next/ so Next.js getAssetPrefix()
  //    finds "/_next/" natively while never colliding with our own Next.js app's /_next/ chunks
  output = rewriteNextPaths(output);

  // 4. Rewrite absolute btech.com links to same-origin relative paths
  output = output.replace(
    /href=(["'])https?:\/\/(?:www\.)?btech\.com(\/[^"']*)?\1/gi,
    (_match, quote, path) => `href=${quote}${path || `/${locale}`}${quote}`,
  );

  const bridgeScript = `
<style id="eracoda-hide-promo-bar">
  main > a:has(.animate-campaign-strip),
  main > div:has(.animate-campaign-strip),
  a:has(.animate-campaign-strip),
  a[href*="/collection/black-friday"],
  .animate-campaign-strip {
    display: none !important;
  }
</style>
<script>
  var TURBOPACK_CHUNK_BASE_PATH = "/_btech/_next/";
  window.TURBOPACK_CHUNK_BASE_PATH = "/_btech/_next/";
  (function () {
    // 1. Sync NEXT_LOCALE cookie with the current route locale before Next.js hydrates
    try {
      document.cookie = "NEXT_LOCALE=" + ${JSON.stringify(locale)} + "; path=/; max-age=31536000; SameSite=Lax";
    } catch (e) {}

    // 2. Strip internal __frame=1 query param before Next.js App Router initializes
    try {
      var initUrl = new URL(window.location.href);
      if (initUrl.searchParams.has("__frame")) {
        initUrl.searchParams.delete("__frame");
        var cleanInit =
          initUrl.pathname +
          (initUrl.searchParams.toString() ? "?" + initUrl.searchParams.toString() : "") +
          initUrl.hash;
        window.history.replaceState(null, "", cleanInit);
      }
    } catch (e) {}

    // 3. Helper functions for locale & demo checkout guard
    function isCheckoutPath(urlStr) {
      return /(?:^|\\/)checkout(?:\\/|\\?|#|$)/i.test(String(urlStr || ""));
    }

    function detectCurrentLang() {
      if (/^\\/ar(?:\\/|$)/i.test(window.location.pathname)) return "ar";
      if (/^\\/en(?:\\/|$)/i.test(window.location.pathname)) return "en";
      return ${JSON.stringify(locale)};
    }

    function detectLangFromPathname(pathname) {
      if (/^\\/ar(?:\\/|$)/i.test(pathname || "")) return "ar";
      if (/^\\/en(?:\\/|$)/i.test(pathname || "")) return "en";
      return "";
    }

    function normalizeBtnText(raw) {
      return String(raw || "")
        .replace(/[\\u064B-\\u065F\\u0670\\u0640]/g, "")
        .replace(/[إأآ]/g, "ا")
        .replace(/ة/g, "ه")
        .replace(/ى/g, "ي")
        .replace(/\\s+/g, " ")
        .trim()
        .toLowerCase();
    }

    function notifyCheckoutBlocked() {
      var lang = detectCurrentLang();
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(
          { type: "btech-demo-checkout-blocked", lang: lang },
          "*"
        );
      } else {
        window.alert(
          lang === "en"
            ? "Demo environment only by EraCoda. Please visit https://btech.com/en to complete real orders."
            : "هذا الموقع للعرض والتجربة فقط من EraCoda. لإتمام الطلبات الفعلية يرجى زيارة الموقع الرسمي https://btech.com/ar"
        );
      }
    }

    // 4. Intercept fetch & XMLHttpRequest so B.TECH backend APIs bypass CORS via /api/btech-upstream
    var PROXY_API_HOSTS = {
      "retail.btech.com": true,
      "gateway.btechlabs.io": true,
      "retail-online-prod.btech.com": true,
      "adserver.btechads.com": true,
      "mylo-prod-offers.s3.eu-west-1.amazonaws.com": true,
    };

    function rewriteNetworkUrl(rawUrl) {
      if (typeof rawUrl !== "string" || !rawUrl) return rawUrl;
      if (rawUrl.startsWith("/_next/")) {
        return "/_btech" + rawUrl;
      }
      if (rawUrl.startsWith("/api/btech-upstream") || rawUrl.startsWith("/_btech/")) {
        return rawUrl;
      }
      try {
        var u = new URL(rawUrl, window.location.origin);
        if (PROXY_API_HOSTS[u.hostname]) {
          return "/api/btech-upstream?url=" + encodeURIComponent(u.toString());
        }
        if (u.hostname === "btech.com" || u.hostname === "www.btech.com") {
          if (u.pathname.startsWith("/_next/")) {
            return "/_btech" + u.pathname + u.search;
          }
          if (u.pathname.startsWith("/api/")) {
            return "/api/btech-upstream?url=" + encodeURIComponent(u.toString());
          }
          return u.pathname + u.search + u.hash;
        }
      } catch (e) {}
      return rawUrl;
    }

    var origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments);
      if (typeof url === "string") {
        args[1] = rewriteNetworkUrl(url);
      } else if (url && typeof url.toString === "function") {
        args[1] = rewriteNetworkUrl(url.toString());
      }
      return origOpen.apply(this, args);
    };

    var origFetch = window.fetch;
    if (origFetch) {
      window.fetch = function (input, init) {
        try {
          var targetStr =
            typeof input === "string"
              ? input
              : input && typeof input === "object" && typeof input.url === "string"
                ? input.url
                : "";
          if (targetStr) {
            var parsedTarget = new URL(targetStr, window.location.origin);
            if (
              parsedTarget.origin === window.location.origin &&
              isCheckoutPath(parsedTarget.pathname)
            ) {
              notifyCheckoutBlocked();
              return Promise.resolve(
                new Response(JSON.stringify({ demoBlocked: true }), {
                  status: 403,
                  headers: { "Content-Type": "application/json" },
                })
              );
            }
          }
          if (typeof input === "string") {
            input = rewriteNetworkUrl(input);
          } else if (input && typeof input === "object" && typeof input.url === "string") {
            var newUrl = rewriteNetworkUrl(input.url);
            if (newUrl !== input.url) {
              input = new Request(newUrl, input);
            }
          }
        } catch (e) {}
        return origFetch.call(this, input, init);
      };
    }

    // 5. Demo Checkout Guard for buttons & links (including B.TECH Cart Drawer "price + Checkout / متابعة الشراء")
    var CHECKOUT_EXACT_TEXTS = {
      "checkout": true,
      "secure checkout": true,
      "continue to checkout": true,
      "proceed to checkout": true,
      "go to checkout": true,
      "complete order": true,
      "place order": true,
      "continue to payment": true,
      "review order": true,
      "buy now": true,
      "متابعه الشراء": true,
      "اتمام الطلب": true,
      "اتمام الشراء": true,
      "اتمام عمليه الشراء": true,
      "المتابعه للدفع": true,
      "متابعه للدفع": true,
      "تابع عمليه الدفع": true,
      "انهاء التسوق": true,
      "اكمل الطلب": true,
      "الانتقال للدفع": true,
      "تابع للدفع": true,
      "تاكيد الطلب": true,
      "مراجعه الطلب": true,
      "اشتري الان": true,
      "اشتري دلوقتي": true,
      "اشتر الان": true,
    };

    var SAFE_CART_BUTTON_TEXTS = {
      "add to cart": true,
      "اضف الي السله": true,
      "اضف للسله": true,
      "view cart": true,
      "عرض السله": true,
      "continue shopping": true,
      "متابعه التسوق": true,
      "keep my cart": true,
      "احتفظ بالسله": true,
      "remove": true,
      "حذف": true,
      "ازاله": true,
      "close": true,
      "اغلاق": true,
      "تحديث السله": true,
      "update cart": true,
    };

    function isCheckoutTriggerElement(el) {
      if (!el) return false;

      var href = (el.getAttribute && el.getAttribute("href")) || "";
      if (href && isCheckoutPath(href)) return true;

      var testId = ((el.getAttribute && el.getAttribute("data-testid")) || "").toLowerCase();
      if (testId === "cart-trigger") return false;

      var meta = (
        testId +
        " " +
        ((el.getAttribute && el.getAttribute("aria-label")) || "") +
        " " +
        (el.id || "")
      ).toLowerCase();
      if (
        meta.indexOf("checkout") !== -1 ||
        meta.indexOf("place-order") !== -1 ||
        meta.indexOf("place_order") !== -1 ||
        meta.indexOf("buy-now") !== -1 ||
        meta.indexOf("buy_now") !== -1
      ) {
        return true;
      }

      var txt = normalizeBtnText(el.innerText || el.textContent || "");
      if (!txt || txt.length > 120) return false;
      if (SAFE_CART_BUTTON_TEXTS[txt]) return false;
      if (CHECKOUT_EXACT_TEXTS[txt]) return true;

      // Inside B.TECH Cart Drawer or Cart page, the primary checkout button includes the subtotal price + "Checkout" / "متابعة الشراء"
      var inCartContext =
        Boolean(el.closest && el.closest('[data-testid="cart-drawer"], [role="dialog"]')) ||
        /(?:^|\\/)cart(?:\\/|\\?|#|$)/i.test(window.location.pathname) ||
        window.location.search.indexOf("cart=open") !== -1;

      if (inCartContext) {
        if (
          txt.indexOf("checkout") !== -1 ||
          txt.indexOf("place order") !== -1 ||
          txt.indexOf("continue to payment") !== -1 ||
          txt.indexOf("pay now") !== -1 ||
          txt.indexOf("متابعه الشراء") !== -1 ||
          txt.indexOf("اتمام الطلب") !== -1 ||
          txt.indexOf("اتمام الشراء") !== -1 ||
          txt.indexOf("المتابعه للدفع") !== -1 ||
          txt.indexOf("تابع عمليه الدفع") !== -1 ||
          txt.indexOf("انهاء التسوق") !== -1 ||
          txt.indexOf("تاكيد الطلب") !== -1
        ) {
          return true;
        }
      }

      return false;
    }

    // 6. Sync navigation state with parent Host Shell
    var notifyTimer = null;
    function notifyParent() {
      if (!window.parent || window.parent === window) return;
      if (notifyTimer) clearTimeout(notifyTimer);
      notifyTimer = setTimeout(function () {
        notifyTimer = null;
        var sp = new URLSearchParams(window.location.search || "");
        sp.delete("__frame");
        var cleanSearch = sp.toString() ? "?" + sp.toString() : "";
        window.parent.postMessage(
          {
            type: "btech-frame-load",
            path: window.location.pathname,
            search: cleanSearch,
            hash: window.location.hash || "",
            title: document.title || "",
          },
          "*"
        );
      }, 120);
    }

    var origPushState = history.pushState;
    history.pushState = function (_state, _title, url) {
      if (url && isCheckoutPath(url)) {
        notifyCheckoutBlocked();
        return;
      }
      var ret = origPushState.apply(this, arguments);
      setTimeout(notifyParent, 60);
      return ret;
    };

    var origReplaceState = history.replaceState;
    history.replaceState = function (_state, _title, url) {
      if (url && isCheckoutPath(url)) {
        notifyCheckoutBlocked();
        return;
      }
      var ret = origReplaceState.apply(this, arguments);
      setTimeout(notifyParent, 60);
      return ret;
    };

    document.addEventListener("DOMContentLoaded", function () {
      notifyParent();
      // Keep parent title synced on Next.js App Router soft navigations
      try {
        var titleEl = document.querySelector("title");
        if (titleEl && typeof MutationObserver !== "undefined") {
          new MutationObserver(notifyParent).observe(titleEl, {
            childList: true,
            characterData: true,
            subtree: true,
          });
        }
      } catch (e) {}
    });
    window.addEventListener("load", notifyParent);
    window.addEventListener("hashchange", notifyParent);
    window.addEventListener("popstate", notifyParent);

    // 6b. Live TanStack QueryClient discovery & cache invalidation (syncs Cart Badge, Cart Drawer, PDP counter & Wishlist with ZERO page reload)
    var cachedQueryClients = [];

    function isQueryClientLike(obj) {
      return (
        obj &&
        typeof obj === "object" &&
        typeof obj.invalidateQueries === "function" &&
        typeof obj.refetchQueries === "function" &&
        typeof obj.getQueryCache === "function"
      );
    }

    function discoverQueryClients() {
      var found = [];
      function addUnique(qc) {
        if (!isQueryClientLike(qc)) return;
        for (var i = 0; i < found.length; i++) {
          if (found[i] === qc) return;
        }
        found.push(qc);
      }

      var seeds = [];
      var selectors = [
        '[data-testid="cart-trigger"]',
        '[data-testid="cart-drawer"]',
        "header",
        "main",
        "body",
      ];
      for (var s = 0; s < selectors.length; s++) {
        var el = document.querySelector(selectors[s]);
        if (el) seeds.push(el);
      }
      if (document.body && document.body.children) {
        for (var c = 0; c < Math.min(document.body.children.length, 6); c++) {
          seeds.push(document.body.children[c]);
        }
      }

      for (var idx = 0; idx < seeds.length; idx++) {
        var node = seeds[idx];
        var keys = Object.keys(node);
        var fiberKey = null;
        for (var k = 0; k < keys.length; k++) {
          if (keys[k].indexOf("__reactFiber$") === 0 || keys[k].indexOf("__reactInternalInstance$") === 0) {
            fiberKey = keys[k];
            break;
          }
        }
        if (!fiberKey) continue;

        var fiber = node[fiberKey];
        var steps = 0;
        while (fiber && steps < 250) {
          steps++;
          var props = fiber.memoizedProps;
          if (props && typeof props === "object") {
            if (isQueryClientLike(props.value)) addUnique(props.value);
            if (isQueryClientLike(props.client)) addUnique(props.client);
          }
          var st = fiber.memoizedState;
          var stSteps = 0;
          while (st && stSteps < 20) {
            stSteps++;
            var sv = st.memoizedState;
            if (isQueryClientLike(sv)) addUnique(sv);
            if (sv && typeof sv === "object" && isQueryClientLike(sv.current)) addUnique(sv.current);
            st = st.next;
          }
          fiber = fiber.return;
        }
      }

      if (found.length > 0) {
        cachedQueryClients = found;
      }
      return cachedQueryClients;
    }

    var verifyRefetchTimer = null;

    window.__btechRefreshStore = function (hint) {
      try {
        var clients = cachedQueryClients.length > 0 ? cachedQueryClients : discoverQueryClients();
        if (!clients || clients.length === 0) {
          clients = discoverQueryClients();
        }
        if (!clients || clients.length === 0) return false;

        var info = hint && typeof hint === "object" ? hint : {};
        var hasTotalQty = typeof info.totalQuantity === "number" && isFinite(info.totalQuantity);
        var isDrawerOpen = Boolean(document.querySelector('[data-testid="cart-drawer"]'));

        for (var i = 0; i < clients.length; i++) {
          var qc = clients[i];

          // 1. Immediately set exact badge count in React Query cache (0ms UI update, zero replica race)
          if (hasTotalQty) {
            try {
              qc.cancelQueries && qc.cancelQueries({ queryKey: ["cart-items-count"] });
              if (typeof qc.setQueriesData === "function") {
                qc.setQueriesData({ queryKey: ["cart-items-count"] }, { total_quantity: info.totalQuantity });
              }
              if (typeof qc.setQueryData === "function") {
                qc.setQueryData(["cart-items-count"], { total_quantity: info.totalQuantity });
              }
            } catch (e) {}
          }

          // 2. Handle ["cart"] cleanly for both closed and open Cart Drawer:
          //    - When Cart Drawer is CLOSED: remove cached ["cart"] so reopening ALWAYS fetches fresh data (never stale removed items!)
          //    - When Cart Drawer is OPEN: immediately clear items if totalQuantity===0, and trigger ONE clean active refetch!
          try {
            if (!isDrawerOpen) {
              if (typeof qc.removeQueries === "function") {
                qc.removeQueries({ queryKey: ["cart"] });
              } else {
                qc.invalidateQueries({ queryKey: ["cart"], refetchType: "all" });
              }
            } else {
              if (hasTotalQty && info.totalQuantity === 0) {
                var clearCartFn = function (oldCart) {
                  if (!oldCart || typeof oldCart !== "object") return oldCart;
                  return Object.assign({}, oldCart, {
                    items: [],
                    price: Object.assign({}, oldCart.price || {}, { subtotal: "0" }),
                  });
                };
                if (typeof qc.setQueriesData === "function") {
                  qc.setQueriesData({ queryKey: ["cart"] }, clearCartFn);
                } else if (typeof qc.setQueryData === "function") {
                  qc.setQueryData(["cart"], clearCartFn);
                }
              }
              qc.invalidateQueries({ queryKey: ["cart"], refetchType: "active" });
            }
          } catch (e) {}

          // 3. Refresh active PDP offering-count & wishlist queries once
          try {
            qc.invalidateQueries({ queryKey: ["offering-count"], refetchType: "active" });
            qc.invalidateQueries({ queryKey: ["wishlist"], refetchType: "active" });
            if (!hasTotalQty) {
              qc.invalidateQueries({ queryKey: ["cart-items-count"], refetchType: "active" });
            }
          } catch (e) {}
        }

        // 4. Single debounced server verification refetch after 650ms (lets write propagate cleanly, never clobbers authoritative totalQuantity)
        if (verifyRefetchTimer) clearTimeout(verifyRefetchTimer);
        verifyRefetchTimer = setTimeout(function () {
          verifyRefetchTimer = null;
          var activeClients = cachedQueryClients.length > 0 ? cachedQueryClients : discoverQueryClients();
          var drawerNowOpen = Boolean(document.querySelector('[data-testid="cart-drawer"]'));
          for (var c = 0; c < activeClients.length; c++) {
            var qClient = activeClients[c];
            try {
              if (!hasTotalQty) {
                qClient.invalidateQueries({ queryKey: ["cart-items-count"], refetchType: "active" });
              }
              if (drawerNowOpen) {
                qClient.invalidateQueries({ queryKey: ["cart"], refetchType: "active" });
              } else if (typeof qClient.removeQueries === "function") {
                qClient.removeQueries({ queryKey: ["cart"] });
              }
            } catch (e) {}
          }
        }, 650);

        return true;
      } catch (e) {}
      return false;
    };

    window.addEventListener("message", function (ev) {
      if (ev.data && ev.data.type === "btech-refresh-store") {
        window.__btechRefreshStore(ev.data.hint || null);
      }
    });

    // Fallback: if this page is ever rendered at top-level directly, ensure Voice Agent is injected
    if (window.self === window.top) {
      window.addEventListener("DOMContentLoaded", function () {
        if (!document.querySelector('script[src^="/page-automation.js"]')) {
          var s = document.createElement("script");
          s.src = "/page-automation.js?v=4";
          s.setAttribute("data-lk-sandbox-id", window.location.origin);
          document.body.appendChild(s);
        }
      });
    }

    // 7. Capture-phase click interceptor for Checkout Guard + AR/EN Language Switcher + same-origin links
    document.addEventListener(
      "click",
      function (e) {
        var target = e.target;
        if (!target || typeof target.closest !== "function") return;

        // A0. Whenever user manually clicks the header Cart button, make sure open Cart Drawer revalidates cleanly
        var cartTrigger = target.closest('[data-testid="cart-trigger"]');
        if (cartTrigger) {
          setTimeout(function () {
            if (!document.querySelector('[data-testid="cart-drawer"]')) return;
            var clients = cachedQueryClients.length > 0 ? cachedQueryClients : discoverQueryClients();
            for (var ci = 0; ci < clients.length; ci++) {
              try {
                clients[ci].invalidateQueries({ queryKey: ["cart"], refetchType: "active" });
              } catch (err) {}
            }
          }, 150);
        }

        // A. Intercept any Checkout button or link before B.TECH login/checkout handles it
        var clickable = target.closest("button, a, [role='button']");
        if (clickable && isCheckoutTriggerElement(clickable)) {
          e.preventDefault();
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === "function") {
            e.stopImmediatePropagation();
          }
          notifyCheckoutBlocked();
          return;
        }

        var link = target.closest("a[href]");
        if (!link) return;
        var rawHref = link.getAttribute("href") || "";
        if (
          !rawHref ||
          rawHref.startsWith("#") ||
          rawHref.startsWith("mailto:") ||
          rawHref.startsWith("tel:") ||
          rawHref.startsWith("javascript:")
        ) {
          return;
        }

        try {
          var parsed = new URL(rawHref, window.location.origin);

          // B. Block any checkout navigation link
          if (isCheckoutPath(parsed.pathname)) {
            e.preventDefault();
            e.stopPropagation();
            if (typeof e.stopImmediatePropagation === "function") {
              e.stopImmediatePropagation();
            }
            notifyCheckoutBlocked();
            return;
          }

          var isSameOrBtech =
            parsed.origin === window.location.origin ||
            parsed.hostname === "btech.com" ||
            parsed.hostname === "www.btech.com";

          if (!isSameOrBtech) return;

          var curLang = detectCurrentLang();
          var targetLang = detectLangFromPathname(parsed.pathname);

          // C. Cross-locale AR <-> EN language switcher: perform a clean full locale reload via Host Shell
          //    so html[dir], fonts, B.TECH logo, translations, and the top EraCoda disclaimer bar all switch cleanly
          if (targetLang && curLang && targetLang !== curLang) {
            e.preventDefault();
            e.stopPropagation();
            if (typeof e.stopImmediatePropagation === "function") {
              e.stopImmediatePropagation();
            }
            var langSp = new URLSearchParams(parsed.search || "");
            langSp.delete("__frame");
            var langQs = langSp.toString() ? "?" + langSp.toString() : "";
            var localLangTarget = parsed.pathname + langQs + (parsed.hash || "");

            try {
              document.cookie =
                "NEXT_LOCALE=" + targetLang + "; path=/; max-age=31536000; SameSite=Lax";
            } catch (err) {}

            if (window.parent && window.parent !== window) {
              window.parent.postMessage(
                {
                  type: "btech-frame-navigate",
                  url: localLangTarget,
                  forceReload: true,
                },
                "*"
              );
            } else {
              window.location.href = localLangTarget;
            }
            return;
          }

          // D. Keep any absolute btech.com links inside the proxy frame
          if (parsed.hostname === "btech.com" || parsed.hostname === "www.btech.com") {
            e.preventDefault();
            e.stopPropagation();
            var sp = new URLSearchParams(parsed.search || "");
            sp.delete("__frame");
            var qs = sp.toString() ? "?" + sp.toString() : "";
            var localTarget = (parsed.pathname || "/${locale}") + qs + (parsed.hash || "");
            if (window.parent && window.parent !== window) {
              window.parent.postMessage(
                { type: "btech-frame-navigate", url: localTarget },
                "*"
              );
            } else {
              window.location.href = localTarget;
            }
          }
        } catch (err) {}
      },
      true
    );
  })();
</script>`;

  if (/<head[^>]*>/i.test(output)) {
    output = output.replace(/<head[^>]*>/i, (match) => `${match}${bridgeScript}`);
  } else {
    output = bridgeScript + output;
  }

  return output;
}

export async function handleBtechProxyRequest(
  request: Request,
  locale: "ar" | "en",
  slug?: string[],
): Promise<Response> {
  const requestUrl = new URL(request.url);
  const slugPath = slug && slug.length > 0 ? "/" + slug.join("/") : "";
  const localPath = `/${locale}${slugPath}`;

  const isRscRequest =
    request.headers.get("rsc") === "1" ||
    request.headers.has("next-router-state-tree") ||
    request.headers.has("next-router-prefetch") ||
    request.headers.has("next-router-segment-prefetch") ||
    requestUrl.searchParams.has("_rsc");

  const isServerAction =
    request.method.toUpperCase() === "POST" &&
    request.headers.has("next-action");

  const upstreamSearchParams = new URLSearchParams(requestUrl.searchParams);
  upstreamSearchParams.delete("__frame");
  const cleanSearch = upstreamSearchParams.toString()
    ? `?${upstreamSearchParams.toString()}`
    : "";

  const upstreamUrl = `${BTECH_UPSTREAM}${localPath}${cleanSearch}`;
  const normalizedCookie = normalizeUpstreamCookieForLocale(
    request.headers.get("cookie"),
    locale,
  );

  // 1. Next.js App Router RSC & Server Action proxy passthrough (keeps SPA navigation working inside iframe)
  if (isRscRequest || isServerAction) {
    if (isCheckoutPathServer(localPath)) {
      return NextResponse.json(
        { demoBlocked: true, error: "Checkout is disabled in demo mode" },
        {
          status: 403,
          headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
        },
      );
    }

    try {
      const forwardHeaders: Record<string, string> = {
        "User-Agent": request.headers.get("user-agent") || DEFAULT_UA,
        Accept: request.headers.get("accept") || "text/x-component, */*",
        "Accept-Language":
          locale === "ar"
            ? "ar,en-US;q=0.9,en;q=0.8"
            : "en-US,en;q=0.9,ar;q=0.8",
        Cookie: normalizedCookie,
        Origin: BTECH_UPSTREAM,
        Referer: `${BTECH_UPSTREAM}/${locale}`,
      };

      for (const h of [
        "rsc",
        "next-router-state-tree",
        "next-router-prefetch",
        "next-router-segment-prefetch",
        "next-url",
        "next-action",
        "content-type",
      ]) {
        const val = request.headers.get(h);
        if (val) forwardHeaders[h] = val;
      }

      const method = request.method.toUpperCase();
      const bodyBuffer =
        method !== "GET" && method !== "HEAD"
          ? await request.arrayBuffer()
          : undefined;

      const upstreamRes = await fetch(upstreamUrl, {
        method,
        headers: forwardHeaders,
        body: bodyBuffer && bodyBuffer.byteLength > 0 ? bodyBuffer : undefined,
        redirect: "manual",
        cache: "no-store",
      });

      const resHeaders = new Headers({
        "Cache-Control": "no-store, no-cache, must-revalidate",
      });
      appendUpstreamCookies(resHeaders, upstreamRes);

      // Handle redirects (e.g. canonical _rsc query hash or /cart -> ?cart=open)
      if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
        const rawLoc = upstreamRes.headers.get("location");
        if (rawLoc) {
          if (isCheckoutPathServer(rawLoc)) {
            return NextResponse.json(
              { demoBlocked: true },
              { status: 403, headers: resHeaders },
            );
          }
          resHeaders.set("Location", rewriteUpstreamLocation(rawLoc, false));
        }
        return new NextResponse(null, {
          status: upstreamRes.status,
          headers: resHeaders,
        });
      }

      const contentType =
        upstreamRes.headers.get("content-type") || "text/x-component; charset=utf-8";
      resHeaders.set("Content-Type", contentType);

      for (const passthrough of [
        "vary",
        "x-nextjs-redirect",
        "x-action-redirect",
        "x-action-revalidated",
      ]) {
        const val = upstreamRes.headers.get(passthrough);
        if (val) {
          resHeaders.set(
            passthrough,
            val.replace(/https?:\/\/(?:www\.)?btech\.com/gi, ""),
          );
        }
      }

      if (contentType.includes("text/x-component")) {
        const rawBuf = Buffer.from(await upstreamRes.arrayBuffer());
        const rewrittenBuf = rewriteFlightNextPaths(rawBuf);
        return new NextResponse(new Uint8Array(rewrittenBuf), {
          status: upstreamRes.status,
          headers: resHeaders,
        });
      }

      if (
        contentType.includes("text/html") ||
        contentType.includes("application/json")
      ) {
        const textBody = rewriteNextPaths(await upstreamRes.text());
        return new NextResponse(textBody, {
          status: upstreamRes.status,
          headers: resHeaders,
        });
      }

      const buf = await upstreamRes.arrayBuffer();
      return new NextResponse(buf, {
        status: upstreamRes.status,
        headers: resHeaders,
      });
    } catch (error) {
      console.error("[B.TECH Proxy] RSC/Action error:", upstreamUrl, error);
      return NextResponse.json({ error: "Upstream RSC failed" }, { status: 502 });
    }
  }

  // 2. Top-level browser navigation -> Serve persistent Host Shell with fixed EraCoda bar + Voice Agent
  const secFetchDest = request.headers.get("sec-fetch-dest");
  const isFrameRequest =
    secFetchDest === "iframe" ||
    (secFetchDest !== "document" && requestUrl.searchParams.get("__frame") === "1");

  if (!isFrameRequest) {
    const isCheckoutRoute = isCheckoutPathServer(localPath);
    const effectivePath = isCheckoutRoute ? `/${locale}` : localPath;
    const effectiveSearch = isCheckoutRoute ? "?cart=open" : cleanSearch;
    const shellHtml = buildHostShellHtml(
      locale,
      effectivePath,
      effectiveSearch,
      isCheckoutRoute,
    );
    return new NextResponse(shellHtml, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store, no-cache, must-revalidate",
        Vary: "Sec-Fetch-Dest",
      },
    });
  }

  // 3. Never proxy B.TECH checkout pages inside the frame either
  if (isCheckoutPathServer(localPath)) {
    return new NextResponse(
      `<!DOCTYPE html><html><body><script>try{window.parent.postMessage({type:"btech-demo-checkout-blocked",lang:${JSON.stringify(locale)}},"*");history.back();}catch(e){window.location.replace(${JSON.stringify(`/${locale}?cart=open&__frame=1`)});}</script></body></html>`,
      {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      },
    );
  }

  // 4. Inside iframe: fetch live SSR page from btech.com and transform it cleanly
  try {
    const upstreamRes = await fetch(upstreamUrl, {
      method: request.method,
      headers: {
        "User-Agent": request.headers.get("user-agent") || DEFAULT_UA,
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language":
          locale === "ar"
            ? "ar,en-US;q=0.9,en;q=0.8"
            : "en-US,en;q=0.9,ar;q=0.8",
        Cookie: normalizedCookie,
      },
      redirect: "manual",
      cache: "no-store",
    });

    const responseHeaders = new Headers({
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Vary: "Sec-Fetch-Dest",
    });
    appendUpstreamCookies(responseHeaders, upstreamRes);
    responseHeaders.append(
      "Set-Cookie",
      `NEXT_LOCALE=${locale}; Path=/; Max-Age=31536000; SameSite=Lax`,
    );

    if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
      const rawLoc = upstreamRes.headers.get("location");
      if (rawLoc) {
        if (isCheckoutPathServer(rawLoc)) {
          return new NextResponse(
            `<!DOCTYPE html><html><body><script>try{window.parent.postMessage({type:"btech-demo-checkout-blocked",lang:${JSON.stringify(locale)}},"*");}catch(e){}window.location.replace(${JSON.stringify(`/${locale}?cart=open&__frame=1`)});</script></body></html>`,
            {
              status: 200,
              headers: {
                "Content-Type": "text/html; charset=utf-8",
                "Cache-Control": "no-store, no-cache, must-revalidate",
              },
            },
          );
        }
        responseHeaders.set("Location", rewriteUpstreamLocation(rawLoc, true));
      }
      return new NextResponse(null, {
        status: upstreamRes.status,
        headers: responseHeaders,
      });
    }

    const rawHtml = await upstreamRes.text();
    const transformedHtml = transformBtechHtml(rawHtml, locale);
    responseHeaders.set("Content-Type", "text/html; charset=utf-8");

    return new NextResponse(transformedHtml, {
      status: upstreamRes.status,
      headers: responseHeaders,
    });
  } catch (error) {
    console.error("[B.TECH Proxy] Error fetching upstream:", upstreamUrl, error);
    return new NextResponse(
      `<!DOCTYPE html><html lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}"><body style="background:#ffffff;color:#111;font-family:sans-serif;display:grid;place-items:center;height:100vh;margin:0;"><div>${
        locale === "ar"
          ? "تعذر الاتصال بموقع بي.تك حالياً، يرجى المحاولة مرة أخرى."
          : "Unable to connect to B.TECH right now. Please try again."
      }</div></body></html>`,
      {
        status: 502,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      },
    );
  }
}
