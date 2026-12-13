// Loads .env.local first (project secrets), then .env as fallback.
// Next.js does this natively for the web app; the standalone scripts
// (tg-bot, x-scout, x-post, run-outreach) need it done explicitly.
// The env files are found from the running script's own folder, walking up, so a launch from Task Scheduler or any
// other working directory loads the repo-root files; the working directory is still tried first, as before.
import { config } from "dotenv";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

const hasEnv = (d: string) => existsSync(resolve(d, ".env.local")) || existsSync(resolve(d, ".env"));
function findRoot(start: string): string | null {
  for (let d = resolve(start), i = 0; i < 8; i++) {
    if (hasEnv(d)) return d;
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return null;
}

export const envRoot: string | null =
  hasEnv(process.cwd()) ? process.cwd() : process.argv[1] ? findRoot(dirname(resolve(process.argv[1]))) : null;

if (envRoot) {
  for (const name of [".env.local", ".env"]) {
    const p = resolve(envRoot, name);
    if (existsSync(p)) config({ path: p, override: false });
  }
}
