import { checklist, cors, preflight } from "./checklist";
import { player, texture } from "./player";
import { HttpError, error, json } from "./http";
import { lookupStatus, noteFailure } from "./lookups";
import { magicFindPrices, priceStatus, prices, refreshPrices, resale } from "./prices";
import { magicFindProfile, profile, relayUrl, uuid } from "./profile";

export interface Env {
  /** Hypixel API key (Worker secret). Without it /profile answers 503; prices still work. */
  HYPIXEL_API_KEY?: string;
  /** Optional fixed-IP profile relay (the companion in relay mode) and its shared secret; when set, /profile goes there. */
  RELAY_URL?: string;
  RELAY_SECRET?: string;
  PRICES: KVNamespace;
  IP_LIMIT: RateLimit;
  PLAYER_LIMIT: RateLimit;
  HYPIXEL_LIMIT: RateLimit;
  CHECKLIST_LIMIT: RateLimit;
}

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/checklist") {
    // The website's player lookup: the only endpoint pages may call (CORS for skyprogression.dev).
    if (request.method === "OPTIONS") return preflight(request);
    if (request.method !== "POST") throw new HttpError(405, "method", "POST required.");
    cors(request);
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    if (!(await env.IP_LIMIT.limit({ key: ip })).success) throw new HttpError(429, "rate_limited", "Too many requests. Wait a minute.", 60);
    return checklist(request, env, ctx);
  }
  if (url.pathname === "/player" || url.pathname.startsWith("/texture/")) {
    // The website's player pages and the 3D model's textures: GET with CORS for the same pages as /checklist.
    if (request.method !== "GET") throw new HttpError(405, "method", "GET required.");
    cors(request);
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    if (!(await env.IP_LIMIT.limit({ key: ip })).success) throw new HttpError(429, "rate_limited", "Too many requests. Wait a minute.", 60);
    return url.pathname === "/player" ? player(request, env, ctx) : texture(request, ctx);
  }
  if (url.pathname === "/magic-find/prices" || url.pathname === "/magic-find/profile") {
    // The website's Magic Find planner: its item prices from the bundle, and a player's raw profiles. GET with CORS for
    // the same pages; profile lookups also count towards the website's lookup limit.
    if (request.method !== "GET") throw new HttpError(405, "method", "GET required.");
    cors(request);
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    if (!(await env.IP_LIMIT.limit({ key: ip })).success) throw new HttpError(429, "rate_limited", "Too many requests. Wait a minute.", 60);
    if (url.pathname === "/magic-find/prices") return magicFindPrices(env);
    if (!(await env.CHECKLIST_LIMIT.limit({ key: ip })).success) throw new HttpError(429, "rate_limited", "Too many lookups. Wait a minute.", 60);
    return magicFindProfile(url, env, ctx);
  }
  if (request.method !== "GET") throw new HttpError(405, "method", "GET required.");
  if (url.pathname === "/health") {
    // The website asks once per session whether lookups work (CORS for the same pages as /checklist); not rate limited.
    // lookups: the most recent profile or relay outcome this Worker saw ("ok", "bad_key" or "relay"), not a new call.
    cors(request);
    const [prices, status] = await Promise.all([priceStatus(env).catch(() => null), lookupStatus(env)]);
    return json({ ok: true, ready: Boolean(env.HYPIXEL_API_KEY?.trim() || relayUrl(env)), relay: Boolean(relayUrl(env)), prices, ...status });
  }
  // Browsers send Origin on cross-site requests; the mod does not. No CORS: pages cannot use the other endpoints.
  if (request.headers.has("Origin")) throw new HttpError(403, "forbidden", "Browser access is not supported.");
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  if (!(await env.IP_LIMIT.limit({ key: ip })).success) throw new HttpError(429, "rate_limited", "Too many requests. Wait a minute.", 60);
  switch (url.pathname) {
    case "/profile": {
      const id = (url.searchParams.get("uuid") ?? "").replaceAll("-", "").toLowerCase();
      if (!/^[0-9a-f]{32}$/.test(id)) throw new HttpError(400, "bad_request", "uuid must be 32 hex characters.");
      return profile(id, url.searchParams.get("fresh") === "1", env, ctx);
    }
    case "/uuid": {
      const name = url.searchParams.get("name") ?? "";
      if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) throw new HttpError(400, "bad_request", "Enter a valid Minecraft name.");
      return json(await uuid(name, env, ctx));
    }
    case "/prices":
      return prices(env);
    case "/resale":
      return resale(url);
    default:
      throw new HttpError(404, "unknown_endpoint", "Unknown endpoint");
  }
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    let response: Response;
    try {
      response = await route(request, env, ctx);
    } catch (e) {
      // A rejected key or an unreachable relay (from any lookup) is what /health reports as lookups failing.
      noteFailure(e, env, ctx);
      // Never echo upstream bodies or keys; a short generic message is enough for the mod.
      response = error(e instanceof HttpError ? e : new HttpError(502, "upstream", "Data service unavailable. Please try again later."));
    }
    // Allowed pages also need CORS headers on errors, or the browser hides the message.
    const path = new URL(request.url).pathname;
    if (path === "/checklist" || path === "/player" || path === "/health" || path.startsWith("/magic-find/") || path.startsWith("/texture/")) {
      let headers: Record<string, string> = {};
      try { headers = cors(request); } catch { /* Other origins get no CORS headers. */ }
      for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
    }
    return response;
  },
  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(refreshPrices(env).then((r) => console.log(`prices: ${r.step}, ${r.auctions} auction quotes, ${r.prices} prices`)));
  },
} satisfies ExportedHandler<Env>;
