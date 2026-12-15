import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { hashToken, checkPassword } from "../auth.js";
import type { DB } from "../db.js";
import type { Mode } from "../../shared/types.js";
export function registerAuthRoutes(
  app: FastifyInstance,
  {
    db,
    mode,
    localAccess,
    sessionCookie,
    rememberedSessionSeconds,
  }: {
    db: DB;
    mode: Mode;
    localAccess?: boolean;
    sessionCookie: {
      httpOnly: boolean;
      sameSite: "strict";
      path: string;
      secure: boolean;
    };
    rememberedSessionSeconds: number;
  },
) {
  app.get("/api/auth-status", async (req) => ({
    authenticated:
      !!localAccess ||
      !!db
        .prepare("SELECT 1 FROM sessions WHERE token_hash=? AND expires_at>?")
        .get(hashToken(req.cookies.session ?? ""), Date.now()),
    configured: !!db.prepare("SELECT 1 FROM owner").get(),
    mode: mode,
    localAccess: !!localAccess,
  }));
  app.post(
    "/api/login",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const { password, remember } = z
        .object({
          password: z.string().max(256),
          remember: z.boolean().default(false),
        })
        .parse(req.body);
      const owner = db
        .prepare("SELECT password_hash FROM owner WHERE id=1")
        .get() as { password_hash: string } | undefined;
      if (!owner || !checkPassword(password, owner.password_hash))
        return reply.code(401).send({ error: "Неверный пароль" });
      const token = randomBytes(32).toString("hex");
      db.prepare("DELETE FROM sessions WHERE expires_at<?").run(Date.now());
      const duration = remember ? rememberedSessionSeconds : 86400;
      db.transaction(() => {
        db.prepare(
          "INSERT INTO sessions(token_hash,expires_at) VALUES(?,?)",
        ).run(hashToken(token), Date.now() + duration * 1000);
        if (remember)
          db.prepare(
            "INSERT INTO remembered_sessions(token_hash) VALUES(?)",
          ).run(hashToken(token));
      })();
      reply.setCookie("session", token, {
        ...sessionCookie,
        maxAge: duration,
      });
      return { ok: true };
    },
  );
  app.post("/api/logout", async (req, reply) => {
    db.prepare("DELETE FROM push_subscriptions WHERE session_hash=?").run(
      hashToken(req.cookies.session ?? ""),
    );
    db.prepare("DELETE FROM sessions WHERE token_hash=?").run(
      hashToken(req.cookies.session ?? ""),
    );
    reply.clearCookie("session", { path: "/" });
    return { ok: true };
  });
}
