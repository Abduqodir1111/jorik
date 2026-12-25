import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  CLOUDINARY_COMPACT_TRANSFORM,
  CLOUDINARY_PRIMARY_TRANSFORM,
  loadCloudinaryConfig,
  signCloudinaryParams,
  transcodeVideoViaCloudinary,
  type CloudinaryConfig,
} from "../server/cloudinary-video.js";
import {
  parseVideoMetadata,
  precompressedVideoPath,
} from "../server/archive-video.js";

test("loadCloudinaryConfig parses env and signCloudinaryParams produces deterministic SHA-1", () => {
  assert.equal(loadCloudinaryConfig({}), null);
  const cfg = loadCloudinaryConfig({
    CLOUDINARY_CLOUD_NAME: "demo-cloud",
    CLOUDINARY_API_KEY: "123456",
    CLOUDINARY_API_SECRET: "secret_abc",
    CLOUDINARY_MAX_SOURCE_MB: "80",
  });
  assert.deepEqual(cfg, {
    cloudName: "demo-cloud",
    apiKey: "123456",
    apiSecret: "secret_abc",
    maxSourceMb: 80,
  });
  const sig = signCloudinaryParams(
    { timestamp: "1700000000", public_id: "inbox_tmp/abc" },
    "secret_abc",
  );
  assert.match(sig, /^[a-f0-9]{40}$/);
});

test("parseVideoMetadata allows 4K when allowHighRes is true and rejects on local path", () => {
  const probe4k = JSON.stringify({
    format: { duration: "35.5" },
    streams: [
      {
        codec_type: "video",
        codec_name: "hevc",
        width: 3840,
        height: 2160,
        pix_fmt: "yuv420p10le",
        color_transfer: "arib-std-b67",
      },
    ],
  });
  assert.throws(() => parseVideoMetadata(probe4k, false), /Full HD/);
  const meta = parseVideoMetadata(probe4k, true);
  assert.equal(meta.width, 3840);
  assert.equal(meta.height, 2160);
  assert.equal(meta.codec, "hevc");
  assert.equal(
    precompressedVideoPath("/archive/storebooks/reviews/IMG_3306.MOV"),
    path.join("/archive/storebooks/reviews", "Сжатые", "IMG_3306.mp4"),
  );
});

test("transcodeVideoViaCloudinary uploads, downloads MP4 atomically, and destroys remote asset in finally", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jorik-cld-"));
  try {
    const src = path.join(dir, "source.mov");
    const dst = path.join(dir, "abc123.chat.mp4");
    await fs.writeFile(src, Buffer.from("fake-hevc-source-bytes"));
    const cfg: CloudinaryConfig = {
      cloudName: "testcloud",
      apiKey: "key1",
      apiSecret: "sec1",
      maxSourceMb: 100,
    };

    const calls: string[] = [];
    let destroyBody = "";
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/video/upload")) {
        // Consume streaming body
        if (init?.body && Symbol.asyncIterator in (init.body as any)) {
          for await (const _ of init.body as any) {
            // drain
          }
        }
        return new Response(
          JSON.stringify({
            public_id: "inbox_tmp/abc123_999",
            version: 1700000001,
            duration: 17.4,
            width: 720,
            height: 1280,
            eager: [
              {
                secure_url: `https://res.cloudinary.com/testcloud/video/upload/${CLOUDINARY_PRIMARY_TRANSFORM}/v1700000001/inbox_tmp/abc123_999.mp4`,
                width: 720,
                height: 1280,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes(CLOUDINARY_PRIMARY_TRANSFORM)) {
        return new Response(Buffer.from("compressed-h264-mp4-data"), {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }
      if (url.endsWith("/video/destroy")) {
        destroyBody = String(init?.body || "");
        return new Response(JSON.stringify({ result: "ok" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const result = await transcodeVideoViaCloudinary({
      config: cfg,
      sourcePath: src,
      sourceSize: 22,
      sha256: "abc123",
      targetPath: dst,
      fetcher,
    });

    assert.equal(result.file, dst);
    assert.equal(result.size, Buffer.byteLength("compressed-h264-mp4-data"));
    assert.equal(result.duration, 17.4);
    assert.equal((await fs.readFile(dst, "utf8")), "compressed-h264-mp4-data");
    assert.ok(calls.some((u) => u.endsWith("/video/destroy")));
    assert.ok(destroyBody.includes("invalidate=true"));
    assert.ok(destroyBody.includes("public_id=inbox_tmp%2Fabc123_999"));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("transcodeVideoViaCloudinary still destroys remote asset when download fails and rejects oversized sources", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jorik-cld-err-"));
  try {
    const src = path.join(dir, "source.mov");
    const dst = path.join(dir, "def456.chat.mp4");
    await fs.writeFile(src, Buffer.from("src"));
    const cfg: CloudinaryConfig = {
      cloudName: "testcloud",
      apiKey: "key1",
      apiSecret: "sec1",
      maxSourceMb: 100,
    };

    await assert.rejects(
      () =>
        transcodeVideoViaCloudinary({
          config: cfg,
          sourcePath: src,
          sourceSize: 101 * 1024 * 1024,
          sha256: "def456",
          targetPath: dst,
        }),
      /превышает лимит облачного сжатия/,
    );

    let destroyed = false;
    const failingFetcher = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = String(input);
      if (url.endsWith("/video/upload")) {
        if (init?.body && Symbol.asyncIterator in (init.body as any)) {
          for await (const _ of init.body as any) {
            // drain
          }
        }
        return new Response(
          JSON.stringify({
            public_id: "inbox_tmp/def456_1",
            version: 1,
            eager: [
              {
                secure_url: `https://res.cloudinary.com/testcloud/video/upload/${CLOUDINARY_PRIMARY_TRANSFORM}/v1/inbox_tmp/def456_1.mp4`,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes(CLOUDINARY_PRIMARY_TRANSFORM) || url.includes(CLOUDINARY_COMPACT_TRANSFORM)) {
        return new Response("Server Error", { status: 502 });
      }
      if (url.endsWith("/video/destroy")) {
        destroyed = true;
        return new Response(JSON.stringify({ result: "ok" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    await assert.rejects(
      () =>
        transcodeVideoViaCloudinary({
          config: cfg,
          sourcePath: src,
          sourceSize: 3,
          sha256: "def456",
          targetPath: dst,
          fetcher: failingFetcher,
        }),
      /HTTP 502/,
    );
    assert.equal(destroyed, true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
