export const MAX_TELEGRAM_VIDEO_BYTES = 50 * 1024 * 1024;
export const MAX_INSTAGRAM_VIDEO_BYTES = 25 * 1024 * 1024;

export const ALLOWED_VIDEO_MIMES = [
  "video/mp4",
  "video/quicktime",
  "video/x-m4v",
  "video/webm",
] as const;

export const ALLOWED_VIDEO_EXTENSIONS = [".mp4", ".mov", ".m4v", ".webm"] as const;

export function maxVideoBytesForPlatform(platform: "telegram" | "instagram") {
  return platform === "instagram"
    ? MAX_INSTAGRAM_VIDEO_BYTES
    : MAX_TELEGRAM_VIDEO_BYTES;
}

export function maxVideoMegabytesForPlatform(platform: "telegram" | "instagram") {
  return Math.round(maxVideoBytesForPlatform(platform) / (1024 * 1024));
}

export function isSupportedVideoFile(name: string, mime: string) {
  const cleanMime = mime.split(";")[0].trim().toLowerCase();
  if ((ALLOWED_VIDEO_MIMES as readonly string[]).includes(cleanMime)) return true;
  const lower = name.trim().toLowerCase();
  return ALLOWED_VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}
