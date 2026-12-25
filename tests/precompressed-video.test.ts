import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  parseVideoMetadata,
  precompressedVideoPath,
} from "../server/archive-video.js";

test("precompressedVideoPath resolves to Сжатые/<name>.mp4 beside the original review", () => {
  assert.equal(
    precompressedVideoPath("/archive/storebooks/reviews/IMG_3306.MOV"),
    path.join("/archive/storebooks/reviews", "Сжатые", "IMG_3306.mp4"),
  );
  assert.equal(
    precompressedVideoPath("/archive/mangastore/reviews/Том 1.mp4"),
    path.join("/archive/mangastore/reviews", "Сжатые", "Том 1.mp4"),
  );
});

test("parseVideoMetadata rejects 4K on local NAS path and accepts 720p H.264", () => {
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

  const probe720 = JSON.stringify({
    format: { duration: "17.05" },
    streams: [
      {
        codec_type: "video",
        codec_name: "h264",
        width: 406,
        height: 720,
        pix_fmt: "yuv420p",
        color_transfer: "bt709",
      },
    ],
  });
  const meta = parseVideoMetadata(probe720, true);
  assert.equal(meta.codec, "h264");
  assert.equal(meta.width, 406);
  assert.equal(meta.height, 720);
});
