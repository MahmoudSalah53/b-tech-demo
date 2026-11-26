import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const ALLOWED_HOSTS = new Set([
  "btech.com",
  "www.btech.com",
  "retail.btech.com",
  "gateway.btechlabs.io",
  "retail-online-prod.btech.com",
  "adserver.btechads.com",
  "media.btech.com",
  "green-be-assets.btech.com",
  "mylo-prod-offers.s3.eu-west-1.amazonaws.com",
]);

const SKIP_REQUEST_HEADERS = new Set([
  "host",
  "origin",
  "referer",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "accept-encoding",
  "upgrade-insecure-requests",
]);

async function handleProxy(request: Request): Promise<Response> {
  const reqUrl = new URL(request.url);
  const rawTarget = reqUrl.searchParams.get("url");

  if (!rawTarget) {
    return NextResponse.json(
      { error: "Missing url parameter" },
      { status: 400 },
    );
  }

  let targetUrl: URL;
  try {
    targetUrl = new URL(rawTarget);
  } catch {
    return NextResponse.json(
      { error: "Invalid url parameter" },
      { status: 400 },
    );
  }

  if (
    (targetUrl.protocol !== "https:" && targetUrl.protocol !== "http:") ||
    !ALLOWED_HOSTS.has(targetUrl.hostname)
  ) {
    return NextResponse.json({ error: "Host not allowed" }, { status: 403 });
  }

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  const bodyBuffer = hasBody ? await request.arrayBuffer() : undefined;

  const headers = new Headers();
  request.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (
      SKIP_REQUEST_HEADERS.has(lower) ||
      lower.startsWith("sec-") ||
      lower.startsWith("x-forwarded-") ||
      lower.startsWith("x-vercel-")
    ) {
      return;
    }
    headers.set(key, value);
  });

  headers.set("Origin", "https://btech.com");
  headers.set("Referer", "https://btech.com/");
  if (!headers.has("user-agent")) {
    headers.set(
      "User-Agent",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    );
  }
  if (!headers.has("accept")) {
    headers.set("Accept", "application/json, text/plain, */*");
  }

  try {
    const upstreamRes = await fetch(targetUrl.toString(), {
      method,
      headers,
      body: bodyBuffer && bodyBuffer.byteLength > 0 ? bodyBuffer : undefined,
      cache: "no-store",
    });

    const resBody = await upstreamRes.arrayBuffer();
    const resHeaders = new Headers({
      "Content-Type":
        upstreamRes.headers.get("content-type") ||
        "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
    });

    const upstreamCookies = upstreamRes.headers.getSetCookie
      ? upstreamRes.headers.getSetCookie()
      : [upstreamRes.headers.get("set-cookie") || ""].filter(Boolean);

    for (const rawCookie of upstreamCookies) {
      if (!rawCookie) continue;
      const cleaned = rawCookie
        .replace(/;\s*Secure/gi, "")
        .replace(/;\s*SameSite=Strict/gi, "; SameSite=Lax")
        .replace(/;\s*Domain=[^;]+/gi, "");
      resHeaders.append("Set-Cookie", cleaned);
    }

    return new NextResponse(resBody, {
      status: upstreamRes.status,
      headers: resHeaders,
    });
  } catch (error) {
    console.error("[B.TECH Upstream Proxy] Error:", targetUrl.toString(), error);
    return NextResponse.json(
      { error: "Upstream request failed" },
      { status: 502 },
    );
  }
}

export const GET = handleProxy;
export const POST = handleProxy;
export const PUT = handleProxy;
export const DELETE = handleProxy;
export const PATCH = handleProxy;

export async function OPTIONS() {
  return new NextResponse(null, { status: 204 });
}
