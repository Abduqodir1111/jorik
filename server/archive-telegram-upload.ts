import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { randomBytes, createHash } from "node:crypto";
import bigInt from "big-integer";
import { Api, type TelegramClient } from "teleproto";
export interface TelegramVideoUploadOptions {
  maxBytes?: number;
  fileName?: string;
  partTimeoutMs?: number;
}
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  if (!Number.isFinite(ms) || ms <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
// Avoid the SDK small-file MD5 path, which reads a whole file into memory.
export async function uploadArchiveTelegram(
  client: Pick<TelegramClient, "invoke">,
  file: string,
  size: number,
  progress?: (bytes: number, total: number) => void,
  options?: TelegramVideoUploadOptions,
) {
  const maxBytes = options?.maxBytes ?? 18 * 1024 * 1024;
  const fileName = options?.fileName || "review.mp4";
  const partTimeoutMs = options?.partTimeoutMs ?? 45000;
  if (size <= 0 || size > maxBytes || (await stat(file)).size !== size)
    throw new Error("Размер видео изменился");
  const fileId = bigInt(randomBytes(8).readBigInt64LE().toString());
  const parts = Math.ceil(size / (512 * 1024)),
    big = size > 10 * 1024 * 1024,
    hash = createHash("md5");
  let part = 0,
    bytes = 0;
  for await (const chunk of createReadStream(file, {
    highWaterMark: 512 * 1024,
  })) {
    bytes += chunk.length;
    if (bytes > size) throw new Error("Видео изменилось при загрузке");
    hash.update(chunk);
    const ok = await withTimeout(
      client.invoke(
        big
          ? new Api.upload.SaveBigFilePart({
              fileId,
              filePart: part,
              fileTotalParts: parts,
              bytes: chunk,
            })
          : new Api.upload.SaveFilePart({ fileId, filePart: part, bytes: chunk }),
      ),
      partTimeoutMs,
      "Превышено время ожидания загрузки части видео в Telegram",
    );
    if (!ok) throw new Error("Telegram не подтвердил часть видео");
    part++;
    try {
      progress?.(bytes, size);
    } catch {
      /* Telemetry must not interrupt an upload. */
    }
  }
  if (bytes !== size || part !== parts)
    throw new Error("Видео изменилось при загрузке");
  return big
    ? new Api.InputFileBig({ id: fileId, parts, name: fileName })
    : new Api.InputFile({
        id: fileId,
        parts,
        name: fileName,
        md5Checksum: hash.digest("hex"),
      });
}
