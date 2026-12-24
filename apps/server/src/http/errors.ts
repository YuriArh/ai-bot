import type { ErrorHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Log } from "../log.ts";

export function internalError(log: Log): ErrorHandler {
  return (err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    log("http.error", { error: err });
    // Telegram retries the update; that is what we want while the database is down.
    return c.json({ title: "Internal Server Error", status: 500 }, 500);
  };
}
