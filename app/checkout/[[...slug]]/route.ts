import { NextResponse } from "next/server";
import { buildHostShellHtml } from "@/lib/btech-proxy";

export const dynamic = "force-dynamic";

function detectLocaleFromRequest(request: Request): "ar" | "en" {
  const cookie = request.headers.get("cookie") || "";
  const match = cookie.match(/(?:^|;\s*)NEXT_LOCALE=(ar|en)/i);
  if (match?.[1]?.toLowerCase() === "ar") return "ar";
  const referer = request.headers.get("referer") || "";
  if (/\/ar(?:\/|$|\?)/i.test(referer)) return "ar";
  return "en";
}

export async function GET(request: Request) {
  const locale = detectLocaleFromRequest(request);
  const secFetchDest = request.headers.get("sec-fetch-dest");
  const isRsc =
    request.headers.get("rsc") === "1" ||
    request.headers.has("next-router-state-tree");

  if (isRsc) {
    return NextResponse.json(
      { demoBlocked: true, error: "Checkout is disabled in demo mode" },
      { status: 403 },
    );
  }

  if (secFetchDest === "iframe") {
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

  const shellHtml = buildHostShellHtml(locale, `/${locale}`, "?cart=open", true);
  return new NextResponse(shellHtml, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Vary: "Sec-Fetch-Dest",
    },
  });
}

export async function POST() {
  return NextResponse.json(
    { demoBlocked: true, error: "Checkout is disabled in demo mode" },
    { status: 403 },
  );
}
