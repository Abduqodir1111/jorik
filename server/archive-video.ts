import { setTimeout as delay } from "node:timers/promises";
import {
  readMediaMemory,
  mediaMemoryReady,
  type MediaMemorySnapshot,
} from "./media-memory.js";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mediaGate } from "./media-gate.js";
import { pruneArchiveCache } from "./archive-cache.js";
import type { ArchiveIndex } from "./archive-index.js";
import {
  loadCloudinaryConfig,
  MAX_OUTPUT_VIDEO_BYTES,
  transcodeVideoViaCloudinary,
  type CloudinaryConfig,
} from "./cloudinary-video.js";
const run = promisify(execFile);
export interface PreparedVideo {
  file: string;
  size: number;
  duration: number;
  width: number;
  height: number;
}
class ProbeOutputError extends Error {
  constructor(
    readonly kind: "empty" | "invalid_json" | "invalid_shape" = "invalid_shape",
  ) {
    super("Не удалось прочитать сведения о видео. Повторите подготовку позже.");
  }
}
export function parseVideoMetadata(stdout: string, allowHighRes = false) {
  if (!stdout.trim()) throw new ProbeOutputError("empty");
  let p: any;
  try {
    p = JSON.parse(stdout);
  } catch {
    throw new ProbeOutputError("invalid_json");
  }
  if (
    !p ||
    !Array.isArray(p.streams) ||
    !p.format ||
    typeof p.format !== "object"
  )
    throw new ProbeOutputError();
  const v = p.streams.find((s: any) => s?.codec_type === "video"),
    duration = Number(p.format.duration),
    width = Number(v?.width),
    height = Number(v?.height);
  if (
    !v ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    (!allowHighRes && duration > 180) ||
    !Number.isSafeInteger(width) ||
    width <= 0 ||
    !Number.isSafeInteger(height) ||
    height <= 0 ||
    (!allowHighRes && width * height > 2100000)
  )
    throw new Error(
      "Для этого NAS: видео до 3 минут и Full HD (1920×1080 или 1080×1920). Видео 4K сначала уменьшите на компьютере.",
    );
  return {
    duration,
    width,
    height,
    codec: v.codec_name,
    pix: v.pix_fmt,
    transfer: v.color_transfer,
    primaries: v.color_primaries,
    space: v.color_space,
    range: v.color_range,
    rotation: Number(
      v.side_data_list?.find((s: any) => s.rotation !== undefined)?.rotation ||
        0,
    ),
    sar: v.sample_aspect_ratio,
    audio: p.streams.find((s: any) => s?.codec_type === "audio"),
  };
}
export function precompressedVideoPath(videoPath: string): string {
  const parsed = path.parse(videoPath);
  return path.join(parsed.dir, "Сжатые", parsed.name + ".mp4");
}
export class ArchiveVideo {
  private queue: {
    id: string;
    resolve: (v: PreparedVideo) => void;
    reject: (e: unknown) => void;
  }[] = [];
  private pending = new Map<string, Promise<PreparedVideo>>();
  private active = false;
  private progressEntry?: string;
  private stopped = false;
  private running?: Promise<void>;
  private controller = new AbortController();
  private metadata = new Map<string, ReturnType<typeof parseVideoMetadata>>();
  private readonly readers = new Map<string, number>();
  lease(file: string) {
    this.readers.set(file, (this.readers.get(file) ?? 0) + 1);
    if (
      path.dirname(path.resolve(file)) === path.resolve(this.cacheDir) &&
      /^[a-f0-9]{64}\.chat\.mp4$/.test(path.basename(file))
    ) {
      const now = new Date();
      void fs.utimes(file, now, now).catch(() => {});
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (this.readers.get(file) ?? 1) - 1;
      if (count) this.readers.set(file, count);
      else this.readers.delete(file);
    };
  }
  constructor(
    readonly index: ArchiveIndex,
    readonly cacheDir: string,
    readonly ffmpeg = process.env.FFMPEG_PATH || "ffmpeg",
    readonly ffprobe = process.env.FFPROBE_PATH || "ffprobe",
    readonly options: {
      onProgress?: (percent: number | null, entryId?: string) => void;
      memory?: () => Promise<MediaMemorySnapshot>;
      memoryWaitMs?: number;
      memoryRetryMs?: number;
      protectedFiles?: () => ReadonlySet<string>;
      cloudinary?: CloudinaryConfig | null;
      fetcher?: typeof fetch;
    } = {},
  ) {}
  private progress(percent: number | null) {
    try {
      this.options.onProgress?.(percent, this.progressEntry);
    } catch {}
  }
  private cachePath(e: {
    path: string;
    stat: { size: number; mtimeMs: number };
  }) {
    const key = createHash("sha256")
      .update(`${e.path}:${e.stat.size}:${e.stat.mtimeMs}:h264-v2-sdr709-crf24`)
      .digest("hex");
    return path.join(this.cacheDir, key + ".chat.mp4");
  }
  async identity(id: string) {
    const e = await this.index.get(id, "video");
    const file = this.cachePath(e);
    return { key: path.basename(file, ".chat.mp4"), file };
  }
  private async findPrecompressed(videoPath: string) {
    const candidate = precompressedVideoPath(videoPath);
    try {
      const stat = await fs.lstat(candidate);
      if (
        stat.isFile() &&
        !stat.isSymbolicLink() &&
        stat.size > 0 &&
        stat.size <= MAX_OUTPUT_VIDEO_BYTES
      ) {
        return { file: candidate, size: stat.size };
      }
    } catch {}
    return undefined;
  }
  // Preview may reuse a finished copy, but must never probe, encode or queue work.
  async cachedFile(id: string) {
    const e = await this.index.get(id, "video");
    const pre = await this.findPrecompressed(e.path);
    if (pre) return pre.file;
    const file = this.cachePath(e);
    try {
      const stat = await fs.lstat(file);
      if (
        stat.isFile() &&
        !stat.isSymbolicLink() &&
        stat.size > 0 &&
        stat.size <= MAX_OUTPUT_VIDEO_BYTES &&
        (await fs.realpath(file)) ===
          path.join(await fs.realpath(this.cacheDir), path.basename(file))
      ) {
        const now = new Date();
        await fs.utimes(file, now, now).catch(() => {});
        return file;
      }
    } catch {
      /* No completed copy yet; stream the original. */
    }
    return undefined;
  }
  prepare(id: string, priority = false) {
    if (this.stopped)
      return Promise.reject(new Error("Подготовка остановлена"));
    const existing = this.pending.get(id);
    if (existing) {
      if (priority) {
        const n = this.queue.findIndex((j) => j.id === id);
        if (n > 0) this.queue.unshift(...this.queue.splice(n, 1));
      }
      return existing;
    }
    const task = new Promise<PreparedVideo>((resolve, reject) => {
      const job = { id, resolve, reject };
      priority ? this.queue.unshift(job) : this.queue.push(job);
    });
    this.pending.set(id, task);
    void task.finally(() => this.pending.delete(id)).catch(() => {});
    if (!this.active) this.running = this.drain();
    return task;
  }
  private async waitForMemory(hostMiB: number, groupMiB: number) {
    const deadline = Date.now() + (this.options.memoryWaitMs ?? 30000);
    while (true) {
      const snapshot = await (this.options.memory || readMediaMemory)();
      if (
        mediaMemoryReady(
          snapshot,
          hostMiB * 1024 * 1024,
          groupMiB * 1024 * 1024,
        )
      )
        return;
      if (Date.now() >= deadline)
        throw new Error(
          "Сервер занят: пока недостаточно памяти для подготовки видео. Повторите позже.",
        );
      await delay(
        Math.min(
          this.options.memoryRetryMs ?? 2000,
          Math.max(1, deadline - Date.now()),
        ),
        undefined,
        { signal: this.controller.signal },
      );
    }
  }
  private async drain() {
    this.active = true;
    try {
      while (this.queue.length && !this.stopped) {
        const j = this.queue.shift()!;
        try {
          this.progressEntry = j.id;
          j.resolve(await mediaGate(() => this.convert(j.id)));
        } catch (e) {
          j.reject(e);
        } finally {
          this.progressEntry = undefined;
        }
      }
    } finally {
      this.active = false;
    }
  }
  private async probe(file: string, allowHighRes = false) {
    const before = await fs.stat(file);
    const key = JSON.stringify([file, before.size, before.mtimeMs, allowHighRes]);
    const cached = this.metadata.get(key);
    if (cached) {
      this.metadata.delete(key);
      this.metadata.set(key, cached);
      return cached;
    }
    const deadline = Date.now() + 60000;
    for (let attempt = 0; attempt < 2; attempt++) {
      let retryable = false;
      try {
        const { stdout } = await run(
          this.ffprobe,
          [
            "-v",
            "error",
            "-threads",
            "1",
            "-protocol_whitelist",
            "file,pipe",
            "-show_entries",
            "format=duration:stream=codec_type,codec_name,pix_fmt,width,height,color_transfer,color_space,color_primaries,color_range,avg_frame_rate,sample_aspect_ratio,channels:stream_side_data=rotation",
            "-of",
            "json",
            file,
          ],
          {
            timeout: Math.max(1, deadline - Date.now()),
            maxBuffer: 65536,
            signal: this.controller.signal,
          },
        );
        const after = await fs.stat(file);
        if (after.size !== before.size || after.mtimeMs !== before.mtimeMs)
          throw new Error(
            "Файл видео изменился. Дождитесь завершения копирования и повторите подготовку.",
          );
        const result = parseVideoMetadata(stdout, allowHighRes);
        if (this.metadata.size >= 64)
          this.metadata.delete(this.metadata.keys().next().value!);
        this.metadata.set(key, result);
        return result;
      } catch (error) {
        if (this.stopped || this.controller.signal.aborted)
          throw new Error("Подготовка остановлена");
        const e = error as NodeJS.ErrnoException & {
          stderr?: string;
          killed?: boolean;
        };
        retryable =
          error instanceof ProbeOutputError ||
          ("stderr" in e &&
            e.code !== "ENOENT" &&
            e.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" &&
            !/invalid data|moov atom not found|invalid argument/i.test(
              e.stderr || "",
            ));
        if (retryable || "stderr" in e)
          console.warn(
            JSON.stringify({
              event: "video_metadata_probe_failed",
              attempt: attempt + 1,
              kind:
                error instanceof ProbeOutputError
                  ? error.kind
                  : "process_error",
              elapsedMs: 60000 - Math.max(0, deadline - Date.now()),
              retry: attempt === 0 && retryable && deadline - Date.now() > 500,
              code:
                typeof e.code === "number" ||
                (typeof e.code === "string" && /^[A-Z_0-9]+$/.test(e.code))
                  ? e.code
                  : undefined,
            }),
          );
        if (attempt === 0 && retryable && deadline - Date.now() > 500) {
          // Retry metadata only, never conversion/upload/provider submission.
          await delay(250, undefined, { signal: this.controller.signal });
          continue;
        }
        if (error instanceof ProbeOutputError) throw error;
        if (!("stderr" in e) && e.code === undefined) throw error;
        throw new Error(
          "Не удалось прочитать видео. Проверьте, что файл полностью скопирован, и повторите подготовку позже.",
        );
      }
    }
    throw new ProbeOutputError();
  }
  private async convert(id: string): Promise<PreparedVideo> {
    if (this.stopped) throw new Error("Подготовка остановлена");
    this.progress(null);
    const e = await this.index.get(id, "video");
    if (e.stat.size > 1024 * 1024 * 1024)
      throw new Error("Оригинал видео больше 1 ГБ.");
    await fs.mkdir(this.cacheDir, { recursive: true, mode: 0o700 });
    const file = this.cachePath(e);
    const sha256 = path.basename(file, ".chat.mp4");
    const pre = await this.findPrecompressed(e.path);
    if (pre) {
      let duration = 1,
        width = 720,
        height = 1280;
      try {
        const p = await this.probe(pre.file, true);
        duration = p.duration;
        width = p.width;
        height = p.height;
      } catch {}
      this.progress(100);
      console.info(
        "cache_hit_precompressed_mp4",
        JSON.stringify({ sha256, file: pre.file, size: pre.size }),
      );
      return { file: pre.file, size: pre.size, duration, width, height };
    }
    const cloudinary =
      this.options.cloudinary !== undefined
        ? this.options.cloudinary
        : loadCloudinaryConfig();
    const result = async () => {
      const s = await fs.lstat(file);
      if (
        s.isSymbolicLink() ||
        !s.isFile() ||
        (await fs.realpath(file)) !==
          path.join(await fs.realpath(this.cacheDir), path.basename(file))
      )
        throw new Error("Некорректный кэш видео");
      if (!s.size || s.size > MAX_OUTPUT_VIDEO_BYTES)
        throw new Error("Подготовленное видео превышает 24 МБ.");
      const p = await this.probe(file, true);
      if (p.codec !== "h264" || p.pix !== "yuv420p")
        throw new Error("Видео несовместимо");
      return {
        file,
        size: s.size,
        duration: p.duration,
        width: p.width,
        height: p.height,
      };
    };
    try {
      const cached = await result();
      const now = new Date();
      await fs.utimes(file, now, now).catch(() => {});
      this.progress(100);
      console.info(
        "cache_hit_mp4",
        JSON.stringify({ sha256, size: cached.size }),
      );
      return cached;
    } catch {}
    if (!cloudinary) {
      await this.waitForMemory(64, 24);
    }
    const convertStartedAt = Date.now();
    let meta: ReturnType<typeof parseVideoMetadata> | null = null;
    try {
      meta = await this.probe(e.path, Boolean(cloudinary));
    } catch (probeErr) {
      if (!cloudinary) throw probeErr;
    }
    const isHdr = Boolean(
      meta && ["smpte2084", "arib-std-b67"].includes(meta.transfer),
    );
    const canRemux = Boolean(
      meta &&
        !isHdr &&
        meta.codec === "h264" &&
        meta.pix === "yuv420p" &&
        (!meta.transfer || meta.transfer === "bt709") &&
        (!meta.primaries || meta.primaries === "bt709") &&
        (!meta.space || meta.space === "bt709") &&
        (!meta.range || meta.range === "tv") &&
        meta.rotation === 0 &&
        (!meta.sar || meta.sar === "1:1") &&
        (!meta.audio ||
          (meta.audio.codec_name === "aac" && meta.audio.channels <= 2)) &&
        e.stat.size <= 18 * 1024 * 1024 &&
        /\.mp4$/i.test(e.path),
    );
    // A compatible small clip only needs lossless MP4 packaging.
    // Otherwise, if Cloudinary is configured, transcode in the cloud without touching NAS RAM/CPU.
    if (!canRemux && cloudinary) {
      const cacheBytes = await pruneArchiveCache(
        this.cacheDir,
        () =>
          new Set([
            ...this.readers.keys(),
            ...(this.options.protectedFiles?.() || []),
            file,
          ]),
      );
      if (cacheBytes > 2 * 1024 * 1024 * 1024)
        throw new Error(
          "Кэш занят используемыми видео. Повторите после завершения отправок.",
        );
      const disk = await fs.statfs(this.cacheDir);
      if (disk.bavail * disk.bsize < 256 * 1024 * 1024)
        throw new Error("Недостаточно места для подготовки видео.");
      return await transcodeVideoViaCloudinary({
        config: cloudinary,
        sourcePath: e.path,
        sourceSize: e.stat.size,
        sha256,
        targetPath: file,
        fetcher: this.options.fetcher,
        signal: this.controller.signal,
        onProgress: (percent) => this.progress(percent),
      });
    }
    if (!meta) {
      throw new Error(
        "Не удалось прочитать видео. Проверьте, что файл полностью скопирован, и повторите подготовку позже.",
      );
    }

    const temp = file + "." + randomUUID() + ".tmp.mp4";
    try {
      const cacheBytes = await pruneArchiveCache(
        this.cacheDir,
        () =>
          new Set([
            ...this.readers.keys(),
            ...(this.options.protectedFiles?.() || []),
            file,
          ]),
      );
      if (cacheBytes > 2 * 1024 * 1024 * 1024)
        throw new Error(
          "Кэш занят используемыми видео. Повторите после завершения отправок.",
        );
      await this.waitForMemory(canRemux ? 64 : 112, canRemux ? 32 : 80);
      const disk = await fs.statfs(this.cacheDir);
      if (disk.bavail * disk.bsize < 256 * 1024 * 1024)
        throw new Error("Недостаточно места для подготовки видео.");
      const scale =
        "scale='if(gt(iw,ih),trunc(min(720,iw)/2)*2,-2)':'if(gt(iw,ih),-2,trunc(min(720,ih)/2)*2)':flags=lanczos";
      const hdr = ["smpte2084", "arib-std-b67"].includes(meta.transfer);
      const sdrTags =
        "setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709";
      const filter = hdr
        ? `${scale},zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=2,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,setsar=1,${sdrTags}`
        : `${scale}:out_color_matrix=bt709:out_range=tv,setsar=1,${sdrTags}`;
      // Rate budget includes audio and mux overhead, verified again after conversion.
      const rate = Math.min(
        1800,
        Math.floor((17 * 1024 * 1024 * 8) / meta.duration / 1000) -
          (meta.audio ? 128 : 0) -
          32,
      );
      this.progress(0);
      const encoding = run(
        "nice",
        [
          "-n",
          "19",
          this.ffmpeg,
          "-nostdin",
          "-v",
          "error",
          "-y",
          "-progress",
          "pipe:1",
          "-stats_period",
          "1",
          "-nostats",
          "-threads",
          "1",
          "-filter_threads",
          "1",
          "-filter_complex_threads",
          "1",
          "-protocol_whitelist",
          "file,pipe",
          "-i",
          e.path,
          "-map",
          "0:v:0",
          "-map",
          "0:a:0?",
          "-map_metadata",
          "-1",
          "-t",
          "180",
          ...(canRemux
            ? ["-c:v", "copy", "-c:a", "copy"]
            : [
                "-vf",
                filter,
                "-c:v",
                "libx264",
                "-threads",
                "1",
                "-preset",
                "veryfast",
                "-crf",
                "24",
                "-maxrate",
                `${rate}k`,
                "-bufsize",
                `${rate * 2}k`,
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-ac",
                "2",
              ]),
          "-color_primaries",
          "bt709",
          "-color_trc",
          "bt709",
          "-colorspace",
          "bt709",
          "-color_range",
          "tv",
          "-movflags",
          "+faststart",
          temp,
        ],
        {
          timeout: 15 * 60000,
          maxBuffer: 2 * 1024 * 1024,
          signal: this.controller.signal,
        },
      );
      let progressBuffer = "";
      encoding.child.stdout?.on("data", (chunk: Buffer) => {
        progressBuffer += chunk.toString();
        const lines = progressBuffer.split("\n");
        progressBuffer = lines.pop() || "";
        for (const line of lines) {
          const match = /^out_time_us=(\d+)/.exec(line);
          if (match)
            this.progress(
              Math.min(
                99,
                Math.floor(Number(match[1]) / (meta.duration * 10000)),
              ),
            );
        }
      });
      await encoding;
      const s = await fs.stat(temp);
      if (s.size > 18 * 1024 * 1024 || !s.size)
        throw new Error("Видео не удалось сжать до 18 МБ.");
      const after = await this.index.get(id, "video");
      if (
        after.stat.size !== e.stat.size ||
        after.stat.mtimeMs !== e.stat.mtimeMs
      )
        throw new Error("Оригинал изменился во время подготовки.");
      await fs.chmod(temp, 0o600);
      await fs.rename(temp, file);
      const prepared = await result();
      this.progress(100);
      console.info(
        "archive_video_prepared",
        JSON.stringify({
          id,
          canRemux,
          codec: meta.codec,
          transfer: meta.transfer,
          sourceSize: e.stat.size,
          outputSize: prepared.size,
          duration: prepared.duration,
          elapsedMs: Date.now() - convertStartedAt,
        }),
      );
      return prepared;
    } catch (e) {
      console.warn(
        "archive_video_prepare_failed",
        JSON.stringify({
          id,
          canRemux,
          codec: meta.codec,
          transfer: meta.transfer,
          elapsedMs: Date.now() - convertStartedAt,
          error: e instanceof Error ? e.message : "unknown",
        }),
      );
      if (e instanceof Error && !("stderr" in e)) throw e;
      throw new Error(
        "Не удалось подготовить видео. Проверьте формат, ffmpeg и доступную память.",
      );
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  async close() {
    this.stopped = true;
    this.controller.abort();
    for (const j of this.queue.splice(0))
      j.reject(new Error("Подготовка остановлена"));
    await this.running?.catch(() => {});
  }
}
