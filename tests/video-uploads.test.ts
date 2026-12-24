import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  isSupportedVideoFile,
  maxVideoBytesForPlatform,
  MAX_INSTAGRAM_VIDEO_BYTES,
  MAX_TELEGRAM_VIDEO_BYTES,
} from "../shared/video.js";
import {
  detectVideoContainer,
  sanitizeVideoFilename,
} from "../server/video-uploads.js";
import { uploadArchiveTelegram } from "../server/archive-telegram-upload.js";

test("detectVideoContainer accepts MP4, iOS QuickTime MOV, and WebM and rejects invalid headers", () => {
  const mp4Head = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x02, 0x00,
  ]);
  assert.deepEqual(detectVideoContainer(mp4Head), {
    mime: "video/mp4",
    ext: ".mp4",
  });

  const movHead = Buffer.from([
    0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20,
    0x20, 0x05, 0x03, 0x00,
  ]);
  assert.deepEqual(detectVideoContainer(movHead), {
    mime: "video/quicktime",
    ext: ".mov",
  });

  const webmHead = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
  assert.deepEqual(detectVideoContainer(webmHead), {
    mime: "video/webm",
    ext: ".webm",
  });

  const fakeHead = Buffer.from("not a video file at all");
  assert.throws(() => detectVideoContainer(fakeHead), /Неподдерживаемый формат/);
});

test("video validation helpers handle iOS MOV with empty MIME and platform limits", () => {
  assert.equal(isSupportedVideoFile("IMG_1234.MOV", ""), true);
  assert.equal(isSupportedVideoFile("clip.mp4", "video/mp4"), true);
  assert.equal(isSupportedVideoFile("movie.avi", "video/x-msvideo"), false);
  assert.equal(maxVideoBytesForPlatform("instagram"), MAX_INSTAGRAM_VIDEO_BYTES);
  assert.equal(maxVideoBytesForPlatform("telegram"), MAX_TELEGRAM_VIDEO_BYTES);
  assert.equal(
    sanitizeVideoFilename(encodeURIComponent("../Обзор 1.MOV"), ".mov"),
    "Обзор 1.MOV",
  );
  assert.equal(sanitizeVideoFilename("", ".mp4"), "video.mp4");
});

test("uploadArchiveTelegram respects custom maxBytes, filename, and part timeout", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jorik-tg-vid-"));
  const file = path.join(dir, "sample.mov");
  try {
    const payload = Buffer.alloc(1024, 7);
    await fs.writeFile(file, payload);

    let invoked = 0;
    const uploaded = await uploadArchiveTelegram(
      {
        invoke: (async () => {
          invoked++;
          return true;
        }) as any,
      },
      file,
      payload.length,
      undefined,
      { maxBytes: MAX_TELEGRAM_VIDEO_BYTES, fileName: "IMG_001.MOV", partTimeoutMs: 5000 },
    );
    assert.equal(invoked, 1);
    assert.equal(uploaded.name, "IMG_001.MOV");

    await assert.rejects(
      uploadArchiveTelegram(
        {
          invoke: (() => new Promise(() => {})) as any,
        },
        file,
        payload.length,
        undefined,
        { partTimeoutMs: 40 },
      ),
      /Превышено время ожидания/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
