/**
 * The public OpsJarvis demo bot, shared by both runtimes:
 *   - scripts/tg-demo-bot.ts: long-polling on this machine (file-backed daily limit)
 *   - cloudflare/worker.ts: Telegram webhook on a Cloudflare Worker (KV-backed daily limit)
 * Anyone can pick a scenario (or paste a message); the LLM triages it and shows Approve / Reject buttons
 * that only SIMULATE the action. 10 runs per user per day. Nothing here touches a real system.
 */
import { Bot, InlineKeyboard, type Context } from "grammy";
import { triage, DEMO_LIMIT_PER_DAY, type Triage } from "./triage";

export type DemoEnv = { TELEGRAM_BOT_TOKEN?: string; DEMO_URL?: string; HIRE_URL?: string };
/** Per-user daily cap: returns whether this run is allowed and the count including it (same contract as demoAllowed). */
export type DemoLimiter = (userId: number) => { ok: boolean; used: number } | Promise<{ ok: boolean; used: number }>;

export const DEMO_COMMANDS = [
  { command: "start", description: "Try the OpsJarvis demo" },
  { command: "demo", description: "Pick a scenario to triage" },
];

const SCENARIOS: Record<string, { label: string; text: string; source: string }> = {
  stripe: {
    label: "Duplicate Stripe charge",
    source: "email from dana@northwind-supply.example",
    text: "Hi, we were billed twice for October (invoice 4471, $1,240). Can you refund the duplicate before Friday? Our finance team closes the books then.",
  },
  vip: {
    label: "Urgent VIP lead",
    source: "slack #sales",
    text: "Heads up: the COO of Brightpath Dental just replied to our proposal. They want a 12-seat plan and a call today before 4pm or they go with the other vendor.",
  },
  sched: {
    label: "Reschedule request",
    source: "telegram @marcus_bell",
    text: "Something came up on our side. Could we move Thursday's onboarding call to Tuesday at 2pm instead?",
  },
};

const esc = (s: string) => s.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c] as string));
const dot: Record<Triage["priority"], string> = { urgent: "🔴", normal: "🔵", low: "⚪" };

export const demoUrls = (env: DemoEnv) => ({
  DEMO_URL: env.DEMO_URL ?? "https://opsjarvis.vercel.app",
  HIRE_URL: env.HIRE_URL ?? "https://www.fiverr.com/king12fx",
});

export function welcome(env: DemoEnv) {
  const { DEMO_URL, HIRE_URL } = demoUrls(env);
  return (
    `<b>OpsJarvis by Kineto Studio</b>\n\n` +
    `An AI-powered operations desk for small teams. It reads your inbox (email, Slack, Telegram), flags what is urgent, drafts the next step, and waits for a human to approve anything that writes to Stripe, HubSpot or a customer.\n\n` +
    `Try it: pick a scenario or paste any message your team might receive.\n\n` +
    `Live dashboard: ${DEMO_URL}\nWork with Kineto Studio: ${HIRE_URL}`
  );
}

function scenarioKeyboard() {
  const kb = new InlineKeyboard();
  Object.entries(SCENARIOS).forEach(([k, v]) => kb.text(v.label, `demo:${k}`).row());
  kb.text("Paste any sample message", "demo:paste");
  return kb;
}

/** Builds the demo bot with every handler registered; the caller starts it (polling) or feeds it updates (webhook). */
export function createDemoBot(env: DemoEnv, opts: { limiter: DemoLimiter; log?: (m: string) => void }): Bot {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN missing");
  const { DEMO_URL } = demoUrls(env);
  const log = opts.log ?? ((m: string) => console.log(m));
  const bot = new Bot(env.TELEGRAM_BOT_TOKEN);

  async function runDemo(ctx: Context, text: string, source: string) {
    const uid = ctx.from?.id ?? 0;
    const lim = await opts.limiter(uid);
    if (!lim.ok) {
      await ctx.reply(`You have used today's ${DEMO_LIMIT_PER_DAY} demo runs. The full dashboard is always open: ${DEMO_URL}`);
      return;
    }
    const thinking = await ctx.reply("Triaging…");
    const t = await triage(text, source);
    const kb = new InlineKeyboard().text(`Approve: ${t.action_label}`.slice(0, 60), `sim:approve`).text("Reject", `sim:reject`);
    await ctx.api.editMessageText(
      thinking.chat.id,
      thinking.message_id,
      `${dot[t.priority]} <b>${t.priority.toUpperCase()}</b> · ${esc(source)}\n\n<b>Summary:</b> ${esc(t.summary)}\n<b>Suggested next step:</b> ${esc(t.next_step)}\n<b>Tool:</b> ${esc(t.tool)}\n\n<i>Demo run ${lim.used}/${DEMO_LIMIT_PER_DAY}. Nothing here touches a real system.</i>`,
      { parse_mode: "HTML", reply_markup: kb }
    );
  }

  bot.command(["start", "demo"], async (ctx) => {
    await ctx.reply(welcome(env), { parse_mode: "HTML", reply_markup: scenarioKeyboard(), link_preview_options: { is_disabled: true } });
  });
  bot.callbackQuery(/^demo:(\w+)$/, async (ctx) => {
    const k = ctx.match[1];
    await ctx.answerCallbackQuery();
    if (k === "paste") return ctx.reply("Paste any customer email, Slack message or Telegram text and I will triage it.");
    const s = SCENARIOS[k];
    if (s) await runDemo(ctx, s.text, s.source);
  });
  bot.callbackQuery(/^sim:(approve|reject)$/, async (ctx) => {
    await ctx.answerCallbackQuery({ text: ctx.match[1] === "approve" ? "Simulated: action queued and logged." : "Simulated: rejected and logged." });
    await ctx.editMessageReplyMarkup({ reply_markup: undefined });
    await ctx.reply(
      ctx.match[1] === "approve"
        ? `✅ Logged: <i>human approved · action executed by OpsJarvis (simulated)</i>\n\nIn a real build this is where Stripe / HubSpot / Gmail would be called server-side with your own keys.\n\nSee it live: ${DEMO_URL}`
        : `⛔ Logged: <i>human rejected · nothing executed</i>\n\nThat is the whole point: the model proposes, a person decides.\n\n${DEMO_URL}`,
      { parse_mode: "HTML", link_preview_options: { is_disabled: true } }
    );
  });
  bot.on("message:text", async (ctx) => {
    await runDemo(ctx, ctx.message.text, `telegram @${ctx.from.username ?? ctx.from.first_name}`);
  });

  bot.catch((err) => log(`error: ${err.message}`));
  return bot;
}
