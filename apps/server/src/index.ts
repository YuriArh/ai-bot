import { loadConfig } from "@ai-chat/env";
import { serve } from "@hono/node-server";
import { realClock } from "./clock.ts";
import { log } from "./log.ts";
import { startServer } from "./server.ts";

const config = loadConfig();
const server = await startServer({
  config,
  // grammY on Node signals with the abort-controller polyfill, which Node's fetch rejects; its own
  // client (node-fetch) accepts it.
  network: { telegram: undefined, openRouter: fetch },
  clock: realClock,
  log,
  onCrash: () => process.exit(1),
});
const http = serve({ fetch: server.app.fetch, port: config.port }, (info) =>
  log("server.listening", { port: info.port }),
);

// HTTP closes first, so a webhook request in flight finishes before the rest stops.
async function shutdown() {
  await new Promise<void>((resolve) => http.close(() => resolve()));
  await server.stop();
  process.exit(0);
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
