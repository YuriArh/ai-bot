import { serve } from "@hono/node-server";
import { loadConfig } from "@ai-chat/core";
import { createApp } from "./app.ts";

const config = loadConfig();
const app = createApp();

serve({ fetch: app.fetch, port: config.PORT }, (info) => {
  console.log(`server listening on :${info.port}`);
});
