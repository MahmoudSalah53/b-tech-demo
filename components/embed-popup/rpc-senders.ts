/**
 * Outgoing LiveKit RPC call functions (website -> B.TECH voice assistant نوف).
 * Uses `room.localParticipant.performRpc` exclusively (never data messages).
 *
 * Implements:
 * - `dom_elements`: tells the assistant the current URL, title, and compact elements
 * - `close_session`: tells the assistant to stop speaking and leave the room
 */

import { ParticipantKind, Room, RpcError } from "livekit-client";
import {
  serializerInstance,
  type DOMElementsJSON,
  type InteractiveElementNode,
} from "../../utils/interactiveDomSerializer";
import { collectDOMSnapshot } from "../../utils/regenAndDiff";

declare global {
  interface Window {
    __iframeDOMData: DOMElementsJSON | null;
    __iframeMode: boolean;
    __requestParentDOM: () => void;
  }
}

interface SendDOMElementsOptions {
  room: Room;
  rpcTimeout?: number;
  forceRefresh?: boolean;
}

const MAX_DOM_PAYLOAD_BYTES = 11_500; // safely below LiveKit's 15 KiB RPC limit

function findAgentIdentity(room: Room): string | undefined {
  for (const p of room.remoteParticipants.values()) {
    if (p.kind === ParticipantKind.AGENT || p.isAgent) {
      return p.identity;
    }
  }
  return undefined;
}

/**
 * Normalize absolute URL (e.g. `https://btech.com/ar/p/123?foo=1`) to a clean
 * relative path + query (`/ar/p/123?foo=1`) matching the B.TECH AI RPC spec.
 */
function toRelativeSiteUrl(rawUrl: string | null | undefined): string {
  if (!rawUrl) {
    if (typeof window !== "undefined") {
      const p = window.location.pathname || "/ar";
      return /^\/(?:ar|en)(?:\/|$)/i.test(p) ? p : "/ar";
    }
    return "/ar";
  }
  try {
    const parsed = new URL(rawUrl, "https://btech.com");
    const sp = new URLSearchParams(parsed.search || "");
    sp.delete("__frame");
    const qs = sp.toString() ? `?${sp.toString()}` : "";
    return (parsed.pathname || "/ar") + qs;
  } catch {
    return rawUrl.startsWith("/") ? rawUrl : "/ar";
  }
}

function compactElements(
  nodes: InteractiveElementNode[] | undefined,
  url: string,
  title: string,
): Array<{ jsid: string; tag: string; text: string }> {
  if (!Array.isArray(nodes) || nodes.length === 0) return [];

  const result: Array<{ jsid: string; tag: string; text: string }> = [];
  let bytes = new Blob([JSON.stringify({ url, title, elements: [] })]).size;

  for (const node of nodes) {
    const raw = node as unknown as Record<string, unknown>;
    const jsid = String(raw.jsid || raw.jsId || raw.id || "").trim();
    const tag = String(raw.tag || raw.tagName || "").toLowerCase().trim();
    const text = String(
      raw.text || raw.label || raw.ariaLabel || raw.placeholder || raw.title || "",
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);

    if (!jsid && !text) continue;

    const item = { jsid, tag: tag || "element", text };
    const itemBytes = new Blob([JSON.stringify(item)]).size + 2;
    if (bytes + itemBytes > MAX_DOM_PAYLOAD_BYTES) {
      break;
    }
    result.push(item);
    bytes += itemBytes;
    if (result.length >= 60) break;
  }

  return result;
}

async function getDOMElements({
  forceRefresh = false,
}: {
  forceRefresh?: boolean;
} = {}): Promise<DOMElementsJSON | null> {
  const isIframeMode = typeof window !== "undefined" && window.__iframeMode;

  if (isIframeMode) {
    if (!forceRefresh && window.__iframeDOMData) {
      return window.__iframeDOMData;
    }

    if (forceRefresh) {
      window.__iframeDOMData = null;
    }

    window.__requestParentDOM?.();

    return new Promise((resolve) => {
      let attempts = 0;
      const maxAttempts = 30; // 3 seconds

      const checkData = () => {
        if (window.__iframeDOMData) {
          resolve(window.__iframeDOMData);
          return;
        }
        attempts++;
        if (attempts % 10 === 0) {
          window.__requestParentDOM?.();
        }
        if (attempts < maxAttempts) {
          setTimeout(checkData, 100);
        } else {
          resolve(null);
        }
      };

      checkData();
    });
  }

  if (
    !serializerInstance ||
    typeof serializerInstance.getInteractiveElementsAsJson !== "function"
  ) {
    return null;
  }

  if (!window.document?.body) {
    return null;
  }

  return collectDOMSnapshot();
}

/**
 * Call an assistant LiveKit RPC method (`dom_elements` or `close_session`)
 * with automatic retries on `UNSUPPORTED_METHOD` (since the assistant registers
 * its methods a moment after joining).
 */
export async function callAssistantRpc(
  room: Room,
  method: "dom_elements" | "close_session",
  payload: Record<string, unknown>,
  options: { responseTimeout?: number; maxAttempts?: number } = {},
): Promise<Record<string, unknown> | null> {
  if (room.state !== "connected") return null;

  const destinationIdentity = findAgentIdentity(room);
  if (!destinationIdentity) return null;

  const responseTimeout = options.responseTimeout ?? 5000;
  const maxAttempts = options.maxAttempts ?? 10;
  const payloadStr = JSON.stringify(payload);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (room.state !== "connected") return null;
    try {
      const replyStr = await room.localParticipant.performRpc({
        destinationIdentity,
        method,
        payload: payloadStr,
        responseTimeout,
      });
      try {
        return JSON.parse(replyStr || "{}") as Record<string, unknown>;
      } catch {
        return { raw: replyStr };
      }
    } catch (error) {
      if (
        error instanceof RpcError &&
        error.code === RpcError.ErrorCode.UNSUPPORTED_METHOD &&
        attempt < maxAttempts - 1
      ) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      throw error;
    }
  }

  return null;
}

/**
 * Send `dom_elements` RPC to the B.TECH assistant.
 */
export async function sendDOMElementsRPC({
  room,
  rpcTimeout = 5000,
  forceRefresh = false,
}: SendDOMElementsOptions): Promise<void> {
  if (room.state !== "connected") return;

  const agentId = findAgentIdentity(room);
  if (!agentId) {
    console.log("[DOM ELEMENTS RPC] Agent participant not in room yet");
    return;
  }

  const domElementsJson = await getDOMElements({ forceRefresh });
  const url = toRelativeSiteUrl(domElementsJson?.url);
  const title = (domElementsJson?.title || document.title || "").trim();
  const elements = compactElements(
    domElementsJson?.interactiveElements,
    url,
    title,
  );

  const payload = { url, title, elements };
  console.log(
    `[DOM ELEMENTS RPC] → performRpc("dom_elements") url=${url}, elements=${elements.length}`,
  );

  try {
    const reply = await callAssistantRpc(room, "dom_elements", payload, {
      responseTimeout: rpcTimeout,
      maxAttempts: 10,
    });
    console.log("[DOM ELEMENTS RPC] ← Reply:", reply);
  } catch (error) {
    console.warn(
      "[DOM ELEMENTS RPC] Failed:",
      error instanceof Error ? error.message : String(error),
    );
  }
}

/**
 * Send `close_session` RPC to the B.TECH assistant when the shopper ends the call.
 */
export async function sendCloseSessionRPC({
  room,
  rpcTimeout = 5000,
}: {
  room: Room;
  rpcTimeout?: number;
}): Promise<void> {
  if (room.state !== "connected") return;

  try {
    console.log('[CLOSE SESSION RPC] → performRpc("close_session")');
    const reply = await callAssistantRpc(
      room,
      "close_session",
      {},
      { responseTimeout: rpcTimeout, maxAttempts: 3 },
    );
    console.log("[CLOSE SESSION RPC] ← Reply:", reply);
  } catch (error) {
    console.warn(
      "[CLOSE SESSION RPC] Failed:",
      error instanceof Error ? error.message : String(error),
    );
  }
}
