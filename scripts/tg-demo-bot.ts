/**
 * tg-demo-bot: the public OpsJarvis demo on Telegram, long-polling on this machine.
 * The bot itself (commands, scenarios, approve/reject simulation, paste handler) lives in lib/tg/bot.ts and is shared with
 * the 24/7 webhook Worker (cloudflare/worker.ts). Telegram delivers updates to a webhook OR to polling, never both: while
 * the Worker's webhook is registered, run this only with --dry-run (or deleteWebhook first).
 *
 *   npx tsx scripts/tg-demo-bot.ts            # long-polling
 *   npx tsx scripts/tg-demo-bot.ts --dry-run  # verifies the token + prints the welcome copy, no polling
 *
 * Needs TELEGRAM_BOT_TOKEN (from @BotFather) and one LLM key in .env.local. Live instance: https://t.me/OpsJarvisAI_bot
 */
import "../lib/env";
import { createDemoBot, welcome, DEMO_COMMANDS } from "../lib/tg/bot";
import { demoAllowed } from "../lib/tg/triage";

const DRY = process.argv.includes("--dry-run");
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ENV = { TELEGRAM_BOT_TOKEN: TOKEN, DEMO_URL: process.env.DEMO_URL, HIRE_URL: process.env.HIRE_URL };

const log = (m: string) => console.log(`[tg-demo-bot ${new Date().toISOString()}] ${m}`);

async function main() {
  if (!TOKEN) {
    log("TELEGRAM_BOT_TOKEN missing");
    if (DRY) {
      console.log(welcome(ENV));
      return;
    }
    process.exit(1);
  }
  const bot = createDemoBot(ENV, { limiter: demoAllowed, log });
  const me = await bot.api.getMe();
  log(`bot @${me.username} ok`);
  if (DRY) {
    console.log(welcome(ENV));
    return;
  }

  await bot.api.setMyCommands(DEMO_COMMANDS);
  log("polling…");
  await bot.start();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
