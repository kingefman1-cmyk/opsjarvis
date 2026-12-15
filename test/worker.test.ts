// npm test: the webhook Worker's routes and its KV daily cap. No network: no update ever reaches the bot.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { kvDemoLimiter, type Env } from "../cloudflare/worker";
import { DEMO_LIMIT_PER_DAY } from "../lib/tg/triage";

class MemKV {
  m = new Map<string, string>();
  ttl: number[] = [];
  async get(k: string) { return this.m.get(k) ?? null; }
  async put(k: string, v: string, o?: { expirationTtl?: number }) { this.m.set(k, v); if (o?.expirationTtl) this.ttl.push(o.expirationTtl); }
}
const env = (over: Partial<Env> = {}): Env => ({ DEMO_RATE: new MemKV(), TELEGRAM_WEBHOOK_SECRET: "s3cret-test-value", ...over });
const req = (path: string, init?: RequestInit) => new Request(`https://opsjarvis-tg-bot.example.workers.dev${path}`, init);

test("GET /health answers 200 OK", async () => {
  const r = await worker.fetch(req("/health"), env());
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "OK");
});

test("POST /webhook without the right secret header is refused before the bot runs", async () => {
  const cases: Record<string, string>[] = [{}, { "X-Telegram-Bot-Api-Secret-Token": "wrong" }, { "X-Telegram-Bot-Api-Secret-Token": "s3cret-test-valu" }];
  for (const headers of cases) {
    const r = await worker.fetch(req("/webhook", { method: "POST", headers, body: "{}" }), env());
    assert.equal(r.status, 401);
  }
  // No secret configured on the Worker: every update is refused.
  const r = await worker.fetch(req("/webhook", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "" }, body: "{}" }), env({ TELEGRAM_WEBHOOK_SECRET: undefined }));
  assert.equal(r.status, 401);
});

test("right secret but no bot token: 503, never a crash", async () => {
  const r = await worker.fetch(req("/webhook", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "s3cret-test-value" }, body: "{}" }), env());
  assert.equal(r.status, 503);
});

test("other paths and methods: 404", async () => {
  assert.equal((await worker.fetch(req("/"), env())).status, 404);
  assert.equal((await worker.fetch(req("/webhook"), env())).status, 404);
  assert.equal((await worker.fetch(req("/health", { method: "POST" }), env())).status, 404);
});

test("KV daily cap: same contract as demoAllowed (10 per user per day, counted per user, expires)", async () => {
  const kv = new MemKV();
  const limit = kvDemoLimiter(kv);
  for (let i = 1; i <= DEMO_LIMIT_PER_DAY; i++) assert.deepEqual(await limit(42), { ok: true, used: i });
  assert.deepEqual(await limit(42), { ok: false, used: DEMO_LIMIT_PER_DAY });
  assert.deepEqual(await limit(42), { ok: false, used: DEMO_LIMIT_PER_DAY }, "a refused run is not counted");
  assert.deepEqual(await limit(7), { ok: true, used: 1 }, "another user has their own count");
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(kv.m.get(`demo:${day}:42`), String(DEMO_LIMIT_PER_DAY));
  assert.ok(kv.ttl.every((t) => t === 2 * 86_400));
});
