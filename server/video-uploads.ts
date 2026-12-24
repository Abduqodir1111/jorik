import fs from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import type { DB } from "./db.js";
import type { Store } from "./store.js";
import { HttpError } from "./http-error.js";
import { createSemaphore } from "./semaphore.js";
import {
  MAX_TELEGRAM_VIDEO_BYTES,
  maxVideoBytesForPlatform,
  maxVideoMegabytesForPlatform,
} from "../shared/video.js";

export interface VideoUploadRow {
  id: string;
  conversation_id: string;
  name: string;
  mime: string;
  file_path: string;
  size: number;
  duration: number;
  width: number;
  height: number;
  created_at: string;
}

export function videoUploadsDir(dataDir: string) {
  return path.join(dataDir, "tmp-uploads");
}

export function detectVideoContainer(head: Buffer): {
  mime: "video/mp4" | "video/quicktime" | "video/webm";
  ext: ".mp4" | ".mov" | ".webm";
} {
  if (head.length >= 12 && head.toString("ascii", 4, 8) === "ftyp") {
    const brand = head.toString("ascii", 8, 12);
    if (brand === "qt  ") {
      return { mime: "video/quicktime", ext: ".mov" };
    }
    return { mime: "video/mp4", ext: ".mp4" };
  }
  if (
    head.length >= 4 &&
    head[0] === 0x1a &&
    head[1] === 0x45 &&
    head[2] === 0xdf &&
    head[3] === 0xa3
  ) {
    return { mime: "video/webm", ext: ".webm" };
  }
  throw new HttpError(
    "Неподдерживаемый формат видео. Используйте MP4, MOV или WebM.",
  );
}

export function sanitizeVideoFilename(raw: unknown, fallbackExt: string) {
  let decoded = "";
  if (typeof raw === "string") {
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      decoded = raw;
    }
  }
  const base = path
    .basename(decoded)
    .replace(/[\x00-\x1f\x7f/\\"<>:|?*]/g, " ")
    .trim()
    .slice(0, 180);
  if (!base) return `video${fallbackExt}`;
  return /\.(mp4|mov|m4v|webm)$/i.test(base) ? base : `${base}${fallbackExt}`;
}

export async function cleanupVideoUploads(
  db: DB,
  dataDir: string,
  now = Date.now(),
) {
  const dir = videoUploadsDir(dataDir);
  const sentCutoff = new Date(now - 60 * 60 * 1000).toISOString();
  const draftCutoff = new Date(now - 24 * 60 * 60 * 1000).toISOString();

  const activeMessageUrls = new Set(
    (
      db
        .prepare(
          `SELECT m.attachments FROM messages m
           JOIN outbox o ON o.message_id = m.id
           WHERE o.state IN ('queued', 'sending')`,
        )
        .all() as { attachments: string }[]
    ).flatMap((row) => {
      try {
        const list = JSON.parse(row.attachments) as { url?: string }[];
        return list.map((a) => a.url || "");
      } catch {
        return [];
      }
    }),
  );

  const sentMessageUrls = new Set(
    (
      db
        .prepare(
          `SELECT m.attachments FROM messages m
           WHERE m.status IN ('sent', 'error', 'unknown')
           AND m.attachments LIKE '%/api/video-uploads/%'`,
        )
        .all() as { attachments: string }[]
    ).flatMap((row) => {
      try {
        const list = JSON.parse(row.attachments) as { url?: string }[];
        return list.map((a) => a.url || "");
      } catch {
        return [];
      }
    }),
  );

  const rows = db
    .prepare("SELECT id, file_path, created_at FROM video_uploads")
    .all() as { id: string; file_path: string; created_at: string }[];

  let removed = 0;
  const keepFiles = new Set<string>();

  for (const row of rows) {
    const url = `/api/video-uploads/${row.id}`;
    const isActive = activeMessageUrls.has(url);
    const isFinished = sentMessageUrls.has(url);
    const expired =
      !isActive &&
      ((isFinished && row.created_at < sentCutoff) ||
        row.created_at < draftCutoff);
    if (expired) {
      await fs.rm(row.file_path, { force: true }).catch(() => {});
      db.prepare("DELETE FROM video_uploads WHERE id=?").run(row.id);
      removed++;
    } else {
      keepFiles.add(path.resolve(row.file_path));
    }
  }

  try {
    const entries = await fs.readdir(dir);
    for (const name of entries) {
      const full = path.resolve(dir, name);
      if (keepFiles.has(full)) continue;
      const stat = await fs.lstat(full).catch(() => undefined);
      if (!stat?.isFile() || stat.isSymbolicLink()) continue;
      if (now - stat.mtimeMs > 60 * 60 * 1000) {
        await fs.rm(full, { force: true }).catch(() => {});
        removed++;
      }
    }
  } catch {
    /* Directory may not exist yet. */
  }

  return removed;
}

export function registerVideoUploadRoutes(
  app: FastifyInstance,
  db: DB,
  store: Store,
  dataDir: string,
) {
  const dir = videoUploadsDir(dataDir);
  const uploadSlot = createSemaphore(2, 15000);
  const MIN_FREE_BYTES = 256 * 1024 * 1024;

  app.register(async (scope) => {
    const passThrough = (
      _req: unknown,
      payload: Readable,
      done: (err: Error | null, body?: Readable) => void,
    ) => {
      done(null, payload);
    };
    for (const mime of [
      "video/mp4",
      "video/quicktime",
      "video/x-m4v",
      "video/webm",
      "application/octet-stream",
    ]) {
      scope.addContentTypeParser(mime, passThrough);
    }

    scope.post<{ Params: { id: string } }>(
      "/api/conversations/:id/video-uploads",
      { bodyLimit: MAX_TELEGRAM_VIDEO_BYTES + 1024 * 1024 },
      async (req, reply) => {
        const startedAt = Date.now();
        const conv = store.conversation(req.params.id);
        const account = store.account(conv.accountId);
        const maxBytes = maxVideoBytesForPlatform(account.platform);
        const maxMb = maxVideoMegabytesForPlatform(account.platform);

        const contentLengthHeader = Number(req.headers["content-length"]);
        if (
          Number.isFinite(contentLengthHeader) &&
          contentLengthHeader > maxBytes
        ) {
          throw Object.assign(
            new HttpError(
              `Видео слишком большое для ${account.platform === "instagram" ? "Instagram" : "Telegram"} (максимум ${maxMb} МБ).`,
            ),
            { statusCode: 413 },
          );
        }

        const stream = req.body as Readable | undefined;
        if (!stream || typeof stream[Symbol.asyncIterator] !== "function") {
          throw new HttpError("Передайте видеофайл в теле запроса.");
        }

        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        try {
          const stat = await fs.statfs(dir);
          const freeBytes = Number(stat.bavail) * Number(stat.bsize);
          if (
            Number.isFinite(freeBytes) &&
            freeBytes < Math.max(MIN_FREE_BYTES, maxBytes * 2)
          ) {
            throw Object.assign(
              new HttpError("Недостаточно свободного места на диске для загрузки видео."),
              { statusCode: 507 },
            );
          }
        } catch (err) {
          if (err instanceof HttpError) throw err;
        }

        const release = await uploadSlot();
        const id = randomUUID();
        const partPath = path.join(dir, `${id}.part`);
        const writer = createWriteStream(partPath, { mode: 0o600 });
        let writeError: Error | null = null;
        writer.on("error", (err) => {
          if (!writeError) writeError = err;
        });

        let totalBytes = 0;
        let headChunks: Buffer[] = [];
        let headLength = 0;
        let detected:
          | {
              mime: "video/mp4" | "video/quicktime" | "video/webm";
              ext: ".mp4" | ".mov" | ".webm";
            }
          | undefined;

        const writeChunk = (chunk: Buffer) => {
          if (writeError) return Promise.reject(writeError);
          if (writer.write(chunk)) return Promise.resolve();
          return new Promise<void>((resolve, reject) => {
            const onDrain = () => {
              cleanup();
              resolve();
            };
            const onError = (err: Error) => {
              cleanup();
              reject(err);
            };
            const cleanup = () => {
              writer.off("drain", onDrain);
              writer.off("error", onError);
            };
            writer.once("drain", onDrain);
            writer.once("error", onError);
          });
        };

        try {
          for await (const rawChunk of stream) {
            const chunk = Buffer.isBuffer(rawChunk)
              ? rawChunk
              : Buffer.from(rawChunk);
            totalBytes += chunk.length;
            if (totalBytes > maxBytes) {
              throw Object.assign(
                new HttpError(
                  `Видео превышает лимит ${maxMb} МБ для ${account.platform === "instagram" ? "Instagram" : "Telegram"}.`,
                ),
                { statusCode: 413 },
              );
            }
            if (!detected) {
              headChunks.push(chunk);
              headLength += chunk.length;
              if (headLength >= 16) {
                detected = detectVideoContainer(
                  Buffer.concat(headChunks, headLength),
                );
                headChunks = [];
              }
            }
            await writeChunk(chunk);
          }

          await new Promise<void>((resolve, reject) => {
            if (writeError) return reject(writeError);
            const onError = (err: Error) => {
              writer.off("finish", onFinish);
              reject(err);
            };
            const onFinish = () => {
              writer.off("error", onError);
              resolve();
            };
            writer.once("error", onError);
            writer.once("finish", onFinish);
            writer.end();
          });

          if (!totalBytes) {
            throw new HttpError("Видеофайл пустой.");
          }
          if (!detected) {
            detected = detectVideoContainer(
              Buffer.concat(headChunks, headLength),
            );
          }

          const finalPath = path.join(dir, `${id}${detected.ext}`);
          await fs.rename(partPath, finalPath);
          await fs.chmod(finalPath, 0o600).catch(() => {});

          const name = sanitizeVideoFilename(
            req.headers["x-file-name"],
            detected.ext,
          );
          const duration = Math.max(
            0,
            Math.min(3600, Number(req.headers["x-video-duration"]) || 0),
          );
          const width = Math.max(
            0,
            Math.min(7680, Math.round(Number(req.headers["x-video-width"]) || 0)),
          );
          const height = Math.max(
            0,
            Math.min(7680, Math.round(Number(req.headers["x-video-height"]) || 0)),
          );

          db.prepare(
            `INSERT INTO video_uploads(id, conversation_id, name, mime, file_path, size, duration, width, height, created_at)
             VALUES(?,?,?,?,?,?,?,?,?,?)`,
          ).run(
            id,
            conv.id,
            name,
            detected.mime,
            finalPath,
            totalBytes,
            duration,
            width,
            height,
            new Date().toISOString(),
          );

          console.info(
            "video_upload_saved",
            JSON.stringify({
              id,
              conversationId: conv.id,
              platform: account.platform,
              mime: detected.mime,
              size: totalBytes,
              duration,
              elapsedMs: Date.now() - startedAt,
            }),
          );

          return reply.send({
            id,
            name,
            kind: "video" as const,
            mime: detected.mime,
            size: totalBytes,
          });
        } catch (error) {
          writer.destroy();
          await fs.rm(partPath, { force: true }).catch(() => {});
          console.warn(
            "video_upload_failed",
            JSON.stringify({
              conversationId: conv.id,
              platform: account.platform,
              bytesReceived: totalBytes,
              elapsedMs: Date.now() - startedAt,
              error: error instanceof Error ? error.message : "unknown",
            }),
          );
          throw error;
        } finally {
          release();
        }
      },
    );
  });

  app.get<{ Params: { id: string } }>(
    "/api/video-uploads/:id",
    { compress: false },
    async (req, reply) => {
      const row = db
        .prepare(
          "SELECT id, file_path, mime FROM video_uploads WHERE id=?",
        )
        .get(req.params.id) as
        | { id: string; file_path: string; mime: string }
        | undefined;
      if (!row) {
        const msg = db
          .prepare(
            `SELECT m.id, c.account_id FROM messages m
             JOIN conversations c ON c.id = m.conversation_id
             WHERE m.status='sent' AND m.attachments LIKE ? LIMIT 1`,
          )
          .get(`%/api/video-uploads/${req.params.id}%`) as
          | { id: string; account_id: string }
          | undefined;
        if (msg && msg.account_id.startsWith("telegram-")) {
          return reply.redirect(
            "/api/telegram/videos/" + encodeURIComponent(msg.id),
          );
        }
        return reply.code(404).send({ error: "Видео не найдено" });
      }
      const resolvedDir = path.resolve(dir);
      const resolvedFile = path.resolve(row.file_path);
      if (!resolvedFile.startsWith(resolvedDir + path.sep)) {
        return reply.code(404).send({ error: "Видео не найдено" });
      }
      const stat = await fs.stat(resolvedFile).catch(() => undefined);
      if (!stat) {
        return reply.code(404).send({ error: "Видео не найдено" });
      }
      reply
        .type(row.mime)
        .header("Cache-Control", "private, max-age=3600")
        .header("Content-Disposition", "inline");
      if (typeof reply.sendFile === "function") {
        return reply.sendFile(path.basename(resolvedFile), resolvedDir, {
          cacheControl: false,
          acceptRanges: true,
          contentType: false,
        });
      }
      return reply
        .header("Content-Length", String(stat.size))
        .send(createReadStream(resolvedFile));
    },
  );
}
