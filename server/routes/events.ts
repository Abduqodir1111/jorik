import type { FastifyInstance } from "fastify";
import type { ServerResponse } from "node:http";
import type { DB } from "../db.js";
import { hashToken } from "../auth.js";
import { sendEvent } from "../event-stream.js";
export function registerEventRoutes(
  app: FastifyInstance,
  {
    db,
    clients,
    localAccess,
  }: { db: DB; clients: Set<ServerResponse>; localAccess?: boolean },
) {
  app.get("/api/events", { compress: false }, async (req, reply) => {
    reply.hijack();
    for (const [name, value] of Object.entries(reply.getHeaders()))
      if (value !== undefined) reply.raw.setHeader(name, value);
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    reply.raw.write("data: connected\n\n");
    clients.add(reply.raw);
    const timer = setInterval(() => {
      const valid = db
        .prepare("SELECT 1 FROM sessions WHERE token_hash=? AND expires_at>?")
        .get(hashToken(req.cookies.session ?? ""), Date.now());
      if (!localAccess && !valid) reply.raw.end();
      else sendEvent(clients, reply.raw, ": heartbeat\n\n");
    }, 15000);
    req.raw.on("close", () => {
      clearInterval(timer);
      clients.delete(reply.raw);
    });
  });
}
