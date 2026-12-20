// `pnpm dev`: the server in watch mode behind a Cloudflare quick tunnel, with the dev bot's
// webhook pointed at it (D40). This process owns the tunnel, the secret and the webhook, so a
// server restart on a code change keeps all three. Development only.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { loadConfig } from "@ai-chat/core";
import { Api } from "grammy";

const TUNNEL_TIMEOUT_MS = 30_000;
const WEBHOOK_ATTEMPTS = 20;
const WEBHOOK_RETRY_MS = 3_000;

/** The quick tunnel's public address, as cloudflared prints it. */
export function tunnelUrlFrom(output: string): string | null {
  return output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? null;
}

async function main() {
  const config = loadConfig();
  if (config.NODE_ENV === "production") throw new Error("pnpm dev is for development only");

  const children: ChildProcess[] = [];
  const stop = () => {
    for (const child of children) child.kill("SIGTERM");
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  const token = config.TELEGRAM_BOT_TOKEN;
  if (!token || !config.DATABASE_URL) {
    console.log(
      "dev: no TELEGRAM_BOT_TOKEN or DATABASE_URL in .env.local, starting without the bot",
    );
    children.push(server({}));
    return;
  }

  const tunnel = spawn(
    "cloudflared",
    ["tunnel", "--no-autoupdate", "--url", `http://localhost:${config.PORT}`],
    {
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  children.push(tunnel);
  const url = await waitForTunnel(tunnel);
  console.log(`dev: tunnel ${url}`);

  const secret = randomBytes(32).toString("hex");
  children.push(server({ TELEGRAM_WEBHOOK_SECRET: secret }));
  await setWebhook(new Api(token), `${url}/telegram/webhook`, secret);
  console.log("dev: webhook set, add the dev bot to the test group");
}

// The same node runs tsx's CLI by path, so this works outside pnpm's PATH too.
const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");

function server(env: Record<string, string>): ChildProcess {
  const child = spawn(process.execPath, [tsxCli, "watch", "src/index.ts"], {
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  child.on("error", (e) => {
    console.error(`dev: cannot start the server: ${e.message}`);
    process.exitCode = 1;
  });
  return child;
}

function waitForTunnel(tunnel: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("cloudflared printed no tunnel address in 30 s")),
      TUNNEL_TIMEOUT_MS,
    );
    tunnel.on("error", (e) =>
      reject(new Error("cannot start cloudflared: brew install cloudflared", { cause: e })),
    );
    tunnel.on("exit", (code) => reject(new Error(`cloudflared exited with code ${code}`)));
    let seen = "";
    tunnel.stderr?.on("data", (chunk: Buffer) => {
      seen += chunk.toString();
      const url = tunnelUrlFrom(seen);
      if (url) {
        clearTimeout(timer);
        resolve(url);
      }
    });
  });
}

/** A new tunnel's name takes a few seconds to resolve for Telegram: retry until it does. */
async function setWebhook(api: Api, url: string, secret: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await api.setWebhook(url, {
        secret_token: secret,
        allowed_updates: ["message", "edited_message", "my_chat_member"],
        // One update at a time: Telegram's order is kept and the handlers never race (D40).
        max_connections: 1,
      });
      return;
    } catch (error) {
      if (attempt === WEBHOOK_ATTEMPTS) throw error;
      await new Promise((r) => setTimeout(r, WEBHOOK_RETRY_MS));
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "dev failed");
    process.exit(1);
  });
}
