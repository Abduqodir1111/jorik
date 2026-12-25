import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

export interface CloudinaryConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  maxSourceMb: number;
}

export const CLOUDINARY_PRIMARY_TRANSFORM =
  "f_mp4,vc_h264,ac_aac,w_720,c_limit,q_auto:eco";
export const CLOUDINARY_COMPACT_TRANSFORM =
  "f_mp4,vc_h264,ac_aac,w_480,c_limit,q_auto:low";
export const MAX_OUTPUT_VIDEO_BYTES = 24 * 1024 * 1024;

export function loadCloudinaryConfig(
  env: NodeJS.ProcessEnv = process.env,
): CloudinaryConfig | null {
  const cloudName = (env.CLOUDINARY_CLOUD_NAME || "").trim();
  const apiKey = (env.CLOUDINARY_API_KEY || "").trim();
  const apiSecret = (env.CLOUDINARY_API_SECRET || "").trim();
  if (!cloudName || !apiKey || !apiSecret) return null;
  const rawMax = Number(env.CLOUDINARY_MAX_SOURCE_MB || "100");
  const maxSourceMb =
    Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : 100;
  return { cloudName, apiKey, apiSecret, maxSourceMb };
}

export function signCloudinaryParams(
  params: Record<string, string>,
  apiSecret: string,
): string {
  const toSign = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== "")
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return createHash("sha1")
    .update(toSign + apiSecret)
    .digest("hex");
}

function buildDeliveryUrl(
  cloudName: string,
  transform: string,
  publicId: string,
  version?: string | number,
): string {
  const encodedPublicId = publicId
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  const ver = version ? `v${encodeURIComponent(String(version))}/` : "";
  return `https://res.cloudinary.com/${encodeURIComponent(cloudName)}/video/upload/${transform}/${ver}${encodedPublicId}.mp4`;
}

async function downloadToFile(
  url: string,
  targetPath: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<number> {
  const res = await fetcher(url, {
    method: "GET",
    redirect: "follow",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(180_000)])
      : AbortSignal.timeout(180_000),
  });
  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => {});
    throw new Error(
      `Cloudinary не отдал сжатое видео (HTTP ${res.status}). Повторите позже.`,
    );
  }
  const ws = createWriteStream(targetPath, { mode: 0o600 });
  try {
    await pipeline(Readable.fromWeb(res.body as any), ws);
  } catch (err) {
    await fs.rm(targetPath, { force: true }).catch(() => {});
    throw err;
  }
  const st = await fs.stat(targetPath);
  if (!st.size) {
    await fs.rm(targetPath, { force: true }).catch(() => {});
    throw new Error("Cloudinary вернул пустой видеофайл.");
  }
  return st.size;
}

export async function destroyCloudinaryVideo(
  config: CloudinaryConfig,
  publicId: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const startedAt = Date.now();
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signedParams: Record<string, string> = {
    invalidate: "true",
    public_id: publicId,
    timestamp,
  };
  const signature = signCloudinaryParams(signedParams, config.apiSecret);
  const body = new URLSearchParams({
    ...signedParams,
    api_key: config.apiKey,
    signature,
  });
  const res = await fetcher(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/video/destroy`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(30_000),
    },
  );
  let result = `http_${res.status}`;
  try {
    const json = (await res.json()) as { result?: string };
    if (json?.result) result = json.result;
  } catch {}
  console.info(
    "cloudinary_cleanup_done",
    JSON.stringify({
      publicId,
      result,
      elapsedMs: Date.now() - startedAt,
    }),
  );
}

export interface CloudinaryTranscodeResult {
  file: string;
  size: number;
  duration: number;
  width: number;
  height: number;
}

export async function transcodeVideoViaCloudinary(opts: {
  config: CloudinaryConfig;
  sourcePath: string;
  sourceSize: number;
  sha256: string;
  targetPath: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (percent: number | null) => void;
}): Promise<CloudinaryTranscodeResult> {
  const { config, sourcePath, sourceSize, sha256, targetPath } = opts;
  const fetcher = opts.fetcher ?? fetch;
  const maxBytes = config.maxSourceMb * 1024 * 1024;
  if (sourceSize > maxBytes) {
    throw new Error(
      `Файл больше ${config.maxSourceMb} МБ — превышает лимит облачного сжатия`,
    );
  }

  const startedAt = Date.now();
  const publicId = `inbox_tmp/${sha256}_${Date.now()}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signedParams: Record<string, string> = {
    eager: CLOUDINARY_PRIMARY_TRANSFORM,
    public_id: publicId,
    timestamp,
  };
  const signature = signCloudinaryParams(signedParams, config.apiSecret);

  const boundary = "jorik-cld-" + randomUUID();
  const fields: Record<string, string> = {
    ...signedParams,
    api_key: config.apiKey,
    signature,
  };
  const prefix =
    Object.entries(fields)
      .map(
        ([k, v]) =>
          `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
      )
      .join("") +
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="source.mp4"\r\nContent-Type: application/octet-stream\r\n\r\n`;
  const suffix = `\r\n--${boundary}--\r\n`;

  console.info(
    "cloudinary_upload_start",
    JSON.stringify({ sha256, publicId, sourceBytes: sourceSize }),
  );
  opts.onProgress?.(5);

  let uploaded = false;
  let remotePublicId = publicId;
  const temp1 = `${targetPath}.${randomUUID()}.cld1.tmp.mp4`;
  const temp2 = `${targetPath}.${randomUUID()}.cld2.tmp.mp4`;

  try {
    const fileStream = createReadStream(sourcePath);
    async function* bodyStream() {
      yield prefix;
      let sent = 0;
      for await (const chunk of fileStream) {
        yield chunk;
        sent += chunk.length;
        if (sourceSize > 0) {
          opts.onProgress?.(Math.min(70, Math.floor((sent / sourceSize) * 70)));
        }
      }
      yield suffix;
    }

    const uploadRes = await fetcher(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/video/upload`,
      {
        method: "POST",
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "Content-Length": String(
            Buffer.byteLength(prefix) + sourceSize + Buffer.byteLength(suffix),
          ),
        },
        body: bodyStream(),
        duplex: "half",
        signal: opts.signal
          ? AbortSignal.any([opts.signal, AbortSignal.timeout(300_000)])
          : AbortSignal.timeout(300_000),
      } as unknown as RequestInit,
    );

    let data: any = null;
    try {
      data = await uploadRes.json();
    } catch {}

    if (!uploadRes.ok || !data?.public_id) {
      const msg =
        typeof data?.error?.message === "string"
          ? data.error.message.slice(0, 240)
          : `HTTP ${uploadRes.status}`;
      throw new Error(`Ошибка загрузки видео в Cloudinary: ${msg}`);
    }
    uploaded = true;
    remotePublicId = String(data.public_id);
    const version = data.version;
    const eager0 = Array.isArray(data.eager) ? data.eager[0] : undefined;
    const primaryUrl =
      typeof eager0?.secure_url === "string" && eager0.secure_url
        ? eager0.secure_url
        : buildDeliveryUrl(
            config.cloudName,
            CLOUDINARY_PRIMARY_TRANSFORM,
            remotePublicId,
            version,
          );

    opts.onProgress?.(80);
    let finalTemp = temp1;
    let outputBytes = await downloadToFile(
      primaryUrl,
      temp1,
      fetcher,
      opts.signal,
    );
    let width = Number(eager0?.width || data.width || 720);
    let height = Number(eager0?.height || data.height || 1280);
    const duration = Number(data.duration || 0);

    if (outputBytes > MAX_OUTPUT_VIDEO_BYTES) {
      const compactUrl = buildDeliveryUrl(
        config.cloudName,
        CLOUDINARY_COMPACT_TRANSFORM,
        remotePublicId,
        version,
      );
      opts.onProgress?.(90);
      outputBytes = await downloadToFile(
        compactUrl,
        temp2,
        fetcher,
        opts.signal,
      );
      finalTemp = temp2;
      if (outputBytes > MAX_OUTPUT_VIDEO_BYTES) {
        throw new Error(
          "Видео после сжатия превышает лимит Instagram (25 МБ). Укоротите ролик.",
        );
      }
      if (width > 480 && height > 0) {
        height = Math.max(2, Math.round((height * 480) / width / 2) * 2);
        width = 480;
      }
    }

    await fs.rename(finalTemp, targetPath);
    opts.onProgress?.(100);

    console.info(
      "cloudinary_upload_done",
      JSON.stringify({
        sha256,
        publicId: remotePublicId,
        sourceBytes: sourceSize,
        outputBytes,
        elapsedMs: Date.now() - startedAt,
      }),
    );

    return {
      file: targetPath,
      size: outputBytes,
      duration: Number.isFinite(duration) && duration > 0 ? duration : 1,
      width: Number.isFinite(width) && width > 0 ? width : 720,
      height: Number.isFinite(height) && height > 0 ? height : 1280,
    };
  } finally {
    await fs.rm(temp1, { force: true }).catch(() => {});
    await fs.rm(temp2, { force: true }).catch(() => {});
    if (uploaded) {
      await destroyCloudinaryVideo(config, remotePublicId, fetcher).catch(
        (err) => {
          console.warn(
            "cloudinary_cleanup_failed",
            JSON.stringify({
              publicId: remotePublicId,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        },
      );
    }
  }
}
