import type { FastifyInstance } from "fastify";
import type { ServerResponse } from "node:http";
import type { DB } from "../db.js";
import { hashToken } from "../auth.js";
import { sendEvent } from "../event-stream.js";
const MAX_SSE_CLIENTS = 64;
export function registerEventRoutes(
  app: FastifyInstance,
  {
    db,
    clients,
    localAccess,
  }: { db: DB; clients: Set<ServerResponse>; localAccess?: boolean },
) {
  app.get("/api/events", { compress: false }, async (req, reply) => {
    if (clients.size >= MAX_SSE_CLIENTS) {
      const oldest = clients.values().next().value;
      if (oldest) {
        clients.delete(oldest);
        oldest.end();
      }
    }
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
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      clients.delete(reply.raw);
    };
    const timer = setInterval(() => {
      if (closed || reply.raw.destroyed || reply.raw.writableEnded) {
        cleanup();
        return;
      }
      if (!localAccess) {
        const valid = db
          .prepare("SELECT 1 FROM sessions WHERE token_hash=? AND expires_at>?")
          .get(hashToken(req.cookies.session ?? ""), Date.now());
        if (!valid) {
          cleanup();
          reply.raw.end();
          return;
        }
      }
      sendEvent(clients, reply.raw, ": heartbeat\n\n");
      if (reply.raw.destroyed || reply.raw.writableEnded) cleanup();
    }, 15000);
    timer.unref?.();
    req.raw.once("close", cleanup);
    reply.raw.once("close", cleanup);
  });
}
