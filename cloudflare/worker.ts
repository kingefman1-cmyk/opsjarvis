/**
 * opsjarvis-tg-bot: the public OpsJarvis Telegram demo as a 24/7 Cloudflare Worker webhook (workers.dev only).
 *   POST /webhook  Telegram updates; the X-Telegram-Bot-Api-Secret-Token header must equal TELEGRAM_WEBHOOK_SECRET
 *   GET  /health   200 OK
 * Same bot as scripts/tg-demo-bot.ts (lib/tg/bot.ts). The daily demo cap is kept in the DEMO_RATE KV namespace instead of
 * data/tg-ratelimit.json: same limit, same per-user per-UTC-day count. Secrets are Worker secrets (wrangler secret put),
 * exposed to lib/llm.ts through process.env by the nodejs_compat flag.
 */
import { webhookCallback } from "grammy";
import { createDemoBot, type DemoEnv, type DemoLimiter } from "../lib/tg/bot";
import { DEMO_LIMIT_PER_DAY } from "../lib/tg/triage";

interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}
export interface Env extends DemoEnv {
  TELEGRAM_WEBHOOK_SECRET?: string;
  DEMO_RATE: KV;
}

/** KV twin of demoAllowed (lib/tg/triage.ts): at most DEMO_LIMIT_PER_DAY runs per user per UTC day. */
export function kvDemoLimiter(kv: KV): DemoLimiter {
  return async (userId) => {
    const day = new Date().toISOString().slice(0, 10);
    const key = `demo:${day}:${userId}`;
    const used = Number(await kv.get(key)) || 0;
    if (used >= DEMO_LIMIT_PER_DAY) return { ok: false, used };
    await kv.put(key, String(used + 1), { expirationTtl: 2 * 86_400 }); // gone the day after: keep only today
    return { ok: true, used: used + 1 };
  };
}

/** Constant-time comparison, so response timing says nothing about how much of a guess was right. */
function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

let handle: ((req: Request) => Promise<Response>) | null = null;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (pathname === "/health" && req.method === "GET") return new Response("OK", { status: 200 });
    if (pathname === "/webhook" && req.method === "POST") {
      const secret = env.TELEGRAM_WEBHOOK_SECRET;
      if (!secret || !sameSecret(req.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "", secret)) return new Response("Unauthorized", { status: 401 });
      if (!env.TELEGRAM_BOT_TOKEN) return new Response("Not configured", { status: 503 });
      // One bot per isolate: grammY fetches getMe once, then every update reuses it.
      handle ??= webhookCallback(createDemoBot(env, { limiter: kvDemoLimiter(env.DEMO_RATE) }), "std/http", {
        secretToken: secret,
        // A triage waits on the LLM (up to its 30 s timeout); answer Telegram well inside its own limit.
        timeoutMilliseconds: 55_000,
        onTimeout: "return",
      });
      return handle(req);
    }
    return new Response("Not found", { status: 404 });
  },
};
