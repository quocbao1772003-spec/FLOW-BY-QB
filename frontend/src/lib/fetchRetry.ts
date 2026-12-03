/**
 * Global fetch wrapper: while the server restarts (deploy) the proxy/tunnel
 * may answer 502/503/504 or the connection drops. Retry same-origin API/media
 * calls a few times with backoff before giving up, and turn the final gateway
 * error into a readable Vietnamese message instead of a bare "502".
 *
 * - GET/HEAD: retried on 502/503/504 and network errors.
 * - Other methods: retried only on 503 with X-Flowboard-Restarting (the proxy
 *   says the app never received the request) — never on a plain 502 or a
 *   dropped connection, because the app may already have processed it.
 */
export const RESTART_MESSAGE =
  "Máy chủ đang cập nhật/khởi động lại — thử lại sau vài giây.";

const GATEWAY = new Set([502, 503, 504]);
const DELAYS = [800, 2000, 4000];

function sameOriginPath(input: RequestInfo | URL): string | null {
  try {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(raw, window.location.href);
    if (u.origin !== window.location.origin) return null;
    return u.pathname;
  } catch {
    return null;
  }
}

function friendly(status: number): Response {
  return new Response(JSON.stringify({ detail: RESTART_MESSAGE, restarting: true }), {
    status: status === 504 ? 504 : 503,
    statusText: "Server restarting",
    headers: { "Content-Type": "application/json", "X-Flowboard-Restarting": "1" },
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function installFetchRetry(): void {
  const w = window as unknown as { __fbFetchRetry?: boolean };
  if (w.__fbFetchRetry) return;
  w.__fbFetchRetry = true;
  const orig = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = sameOriginPath(input);
    if (!path || !(path.startsWith("/api/") || path.startsWith("/media/"))) {
      return orig(input, init);
    }
    const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    const idempotent = method === "GET" || method === "HEAD";
    const body = init?.body;
    const replayable = body == null || typeof body === "string" || body instanceof FormData
      || body instanceof Blob || body instanceof URLSearchParams || body instanceof ArrayBuffer;
    // A Request object's body can only be read once.
    const canRetry = !(input instanceof Request && !idempotent) && replayable;

    let lastStatus = 0;
    for (let attempt = 0; ; attempt++) {
      if (init?.signal?.aborted) return orig(input, init);
      let res: Response;
      try {
        res = await orig(input, init);
      } catch (e) {
        // A dropped POST may already have been processed: only retry reads.
        if ((e as Error)?.name === "AbortError" || !canRetry || !idempotent || attempt >= DELAYS.length) throw e;
        await sleep(DELAYS[attempt]);
        continue;
      }
      if (!GATEWAY.has(res.status)) return res;
      lastStatus = res.status;
      const appNeverSawIt = res.status === 503 && res.headers.get("X-Flowboard-Restarting") === "1";
      if (canRetry && (idempotent || appNeverSawIt) && attempt < DELAYS.length) {
        await sleep(DELAYS[attempt]);
        continue;
      }
      // Our own API answers 503 with a JSON detail sometimes — keep it.
      const ct = res.headers.get("content-type") || "";
      if (res.status === 503 && ct.includes("application/json") && !appNeverSawIt) return res;
      return friendly(lastStatus);
    }
  };
}

/** True when an error message comes from a server restart / gateway error. */
export function isRestartError(msg: string): boolean {
  return msg.includes(RESTART_MESSAGE) || /^50[234]\b/.test(msg);
}
