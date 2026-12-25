const ORIGIN_HTTP = "https://origin.hdticaret.com:8443";
const ORIGIN_WS = "wss://origin.hdticaret.com:8443";

function safeDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(String(value));
  } catch {
    return null;
  }
}

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ ok: false, error }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-cache, no-store, must-revalidate",
      "Access-Control-Allow-Origin": "*",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export default async function handler(request: Request, context: { next: () => Promise<Response> }): Promise<Response> {
  const url = new URL(request.url);
  const p = url.pathname;
  const isWebSocket = (request.headers.get("upgrade") || "").toLowerCase() === "websocket";

  // WebSocket VLESS relay (/api/v2/feed, /api/v2/tr, /vless-ws)
  if (isWebSocket && (p.startsWith("/api/v2/") || p === "/vless-ws")) {
    const { socket: client, response } = Deno.upgradeWebSocket(request);
    client.binaryType = "arraybuffer";
    const upstream = new WebSocket(`${ORIGIN_WS}${p}${url.search}`);
    upstream.binaryType = "arraybuffer";

    const queue: (string | ArrayBuffer)[] = [];
    let closed = false;
    const closeBoth = () => {
      if (closed) return;
      closed = true;
      queue.length = 0;
      try { if (client.readyState <= 1) client.close(); } catch {}
      try { if (upstream.readyState <= 1) upstream.close(); } catch {}
    };

    upstream.onopen = () => {
      for (const chunk of queue) {
        try { upstream.send(chunk); } catch { closeBoth(); return; }
      }
      queue.length = 0;
    };
    client.onmessage = (ev) => {
      if (closed) return;
      if (upstream.readyState === WebSocket.OPEN) {
        try { upstream.send(ev.data); } catch { closeBoth(); }
      } else if (upstream.readyState === WebSocket.CONNECTING && queue.length < 64) {
        queue.push(ev.data);
      }
    };
    upstream.onmessage = (ev) => {
      if (closed) return;
      if (client.readyState === WebSocket.OPEN) {
        try { client.send(ev.data); } catch { closeBoth(); }
      }
    };
    client.onclose = closeBoth;
    client.onerror = closeBoth;
    upstream.onclose = closeBoth;
    upstream.onerror = closeBoth;
    return response;
  }

  let targetPath: string | null = null;
  if (p === "/manifest.json") {
    targetPath = "/public/updates/manifest";
  } else if (p === "/sub" || p === "/happ" || p === "/singbox" || p === "/profiles/unlock" || p === "/api/time") {
    targetPath = p + url.search;
  } else if (p.startsWith("/sub/")) {
    const decoded = safeDecodeURIComponent(p.slice(5));
    if (!decoded || !decoded.trim()) return jsonError(400, "invalid_token_encoding");
    const q = new URLSearchParams(url.search);
    q.set("k", decoded);
    targetPath = "/sub?" + q.toString();
  } else if (p.startsWith("/happ/")) {
    const decoded = safeDecodeURIComponent(p.slice(6));
    if (!decoded || !decoded.trim()) return jsonError(400, "invalid_token_encoding");
    const q = new URLSearchParams(url.search);
    q.set("k", decoded);
    targetPath = "/happ?" + q.toString();
  } else if (
    p.startsWith("/api/access/") ||
    p.startsWith("/admin/") ||
    p.startsWith("/keyubu-proxy/") ||
    p.startsWith("/public/updates/") ||
    p.startsWith("/maxen-api/") ||
    p.startsWith("/api/v2/")
  ) {
    targetPath = p + url.search;
  }

  if (targetPath !== null) {
    const headers = new Headers(request.headers);
    headers.delete("host");
    const init: RequestInit = {
      method: request.method,
      headers,
      redirect: "manual",
    };
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = request.body;
    }
    try {
      const resp = await fetch(ORIGIN_HTTP + targetPath, init);
      const outHeaders = new Headers(resp.headers);
      outHeaders.set("Referrer-Policy", "no-referrer");
      outHeaders.set("X-Content-Type-Options", "nosniff");
      return new Response(resp.body, {
        status: resp.status,
        statusText: resp.statusText,
        headers: outHeaders,
      });
    } catch {
      return jsonError(502, "upstream_unreachable");
    }
  }

  return context.next();
}

export const config = { path: "/*", excludedPath: ["/api/v2/sync", "/api/v2/sync/*"] };
