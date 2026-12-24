import type { Attachment } from "../shared/types.js";

export type InstagramShareType = "post" | "reel" | "story" | "share";

export type InstagramMedia = {
  location_data?: {
    latitude?: number;
    longitude?: number;
    name?: string;
    address?: string;
  };
  share_data?: {
    url?: string;
    title?: string;
    preview_url?: string;
    media_url?: string;
    media_kind?: "image" | "video";
    media_id?: string;
    share_type?: InstagramShareType;
  };
  media_id?: string;
  mime_type?: string;
  file_url?: string;
  audio_data?: { url?: string };
  image_data?: { url?: string; preview_url?: string };
  video_data?: { url?: string };
};

export function isInstagramPageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const u = new URL(value);
    if (
      u.protocol !== "https:" ||
      u.username ||
      u.password ||
      (u.port && u.port !== "443")
    )
      return null;
    if (u.hostname !== "instagram.com" && u.hostname !== "www.instagram.com")
      return null;
    return u.href;
  } catch {
    return null;
  }
}

export function extractInstagramShortcode(value: unknown): string | null {
  const page = isInstagramPageUrl(value);
  if (!page) return null;
  try {
    const u = new URL(page);
    const match = /^\/(?:p|reels?|tv)\/([A-Za-z0-9_-]{4,40})(?:\/|$)/i.exec(
      u.pathname,
    );
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function inferInstagramShareType(
  url: string | null | undefined,
  hint?: InstagramShareType,
): InstagramShareType {
  if (url) {
    if (/\/reels?\//i.test(url)) return "reel";
    if (/\/stories\//i.test(url)) return "story";
    if (/\/(?:p|tv)\//i.test(url)) return "post";
  }
  return hint ?? "share";
}

function shareLabel(type: InstagramShareType): string {
  switch (type) {
    case "reel":
      return "Reels Instagram";
    case "story":
      return "Сторис Instagram";
    case "post":
      return "Пост Instagram";
    default:
      return "Публикация Instagram";
  }
}

export function trustedInstagramMediaUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const u = new URL(value);
    if (
      u.protocol !== "https:" ||
      u.username ||
      u.password ||
      (u.port && u.port !== "443")
    )
      return null;
    if (
      ![
        "fbsbx.com",
        "fbcdn.net",
        "cdninstagram.com",
        "facebook.com",
        "instagram.com",
      ].some((d) => u.hostname === d || u.hostname.endsWith("." + d))
    )
      return null;
    return u.href;
  } catch {
    return null;
  }
}

export function trustedInstagramCdnUrl(value: unknown): string | null {
  const trusted = trustedInstagramMediaUrl(value);
  if (!trusted || isInstagramPageUrl(trusted)) return null;
  return trusted;
}

export function instagramMedia(items: InstagramMedia[] = []) {
  return items.flatMap((item, index) => {
    if (item.share_data) {
      const mediaUrl = trustedInstagramCdnUrl(item.share_data.media_url);
      const previewUrl = trustedInstagramCdnUrl(item.share_data.preview_url);
      const mediaId =
        typeof item.share_data.media_id === "string" &&
        /^\d{1,32}$/.test(item.share_data.media_id)
          ? item.share_data.media_id
          : undefined;
      const url = mediaUrl ?? previewUrl ?? "";
      if (!url && !mediaId) return [];
      const kind: "image" | "video" =
        item.share_data.media_kind ??
        (item.share_data.share_type === "reel" && (mediaUrl || mediaId)
          ? "video"
          : "image");
      return [{ kind, url, index, mediaId }];
    }
    const audioUrl =
      item.audio_data?.url ||
      (item.mime_type?.startsWith("audio/") ? item.file_url : undefined);
    const rawUrl =
      audioUrl ??
      item.video_data?.url ??
      item.image_data?.url ??
      item.image_data?.preview_url;
    // Never proxy an instagram.com HTML page URL as a binary media file.
    if (isInstagramPageUrl(rawUrl) && !item.media_id) return [];
    const kind = audioUrl ? "voice" : item.video_data ? "video" : "image";
    const mediaId =
      typeof item.media_id === "string" && /^\d{1,32}$/.test(item.media_id)
        ? item.media_id
        : undefined;
    const url = trustedInstagramCdnUrl(rawUrl);
    return url || mediaId
      ? [
          {
            kind: kind as "image" | "video" | "voice",
            url: url ?? "",
            index,
            mediaId,
          },
        ]
      : [];
  });
}

export function instagramAttachments(
  items: InstagramMedia[] | undefined,
  id: string,
): Attachment[] {
  const mediaSources = new Map(
    instagramMedia(items).map((m) => [m.index, m] as const),
  );
  const result: Attachment[] = [];

  for (const [index, item] of (items || []).entries()) {
    const loc = item.location_data;
    if (
      loc &&
      Number.isFinite(loc.latitude) &&
      Number.isFinite(loc.longitude) &&
      Math.abs(loc.latitude!) <= 90 &&
      Math.abs(loc.longitude!) <= 180
    ) {
      result.push({
        kind: "location",
        latitude: loc.latitude,
        longitude: loc.longitude,
        url: "",
        name:
          typeof loc.name === "string" && loc.name.trim()
            ? loc.name
            : "Геолокация",
        ...(typeof loc.address === "string" && loc.address.trim()
          ? { address: loc.address.trim() }
          : {}),
        mime: "application/geo+json",
        size: 0,
      });
      continue;
    }

    const pageUrl = isInstagramPageUrl(
      item.share_data?.url ?? item.video_data?.url ?? item.image_data?.url,
    );
    if (item.share_data || (pageUrl && !item.media_id)) {
      const externalUrl =
        pageUrl ??
        isInstagramPageUrl(item.share_data?.url) ??
        undefined;
      const shareType = inferInstagramShareType(
        externalUrl,
        item.share_data?.share_type ??
          (item.video_data ? "reel" : undefined),
      );
      const title =
        typeof item.share_data?.title === "string" &&
        item.share_data.title.trim()
          ? item.share_data.title.trim().slice(0, 300)
          : undefined;
      const source = mediaSources.get(index);
      const proxyBase = source ? `/api/instagram/media/${id}/${index}` : undefined;
      const mediaKind =
        source && (source.kind === "video" || source.kind === "image")
          ? source.kind
          : undefined;
      const previewUrl =
        proxyBase && mediaKind === "video" && source?.mediaId
          ? `${proxyBase}?poster=1`
          : proxyBase && mediaKind === "image"
            ? proxyBase
            : undefined;
      result.push({
        kind: "share",
        url: "",
        name: shareLabel(shareType),
        mime: "text/html",
        size: 0,
        shareType,
        ...(title ? { title } : {}),
        ...(externalUrl ? { externalUrl } : {}),
        ...(proxyBase && mediaKind
          ? { mediaUrl: proxyBase, mediaKind }
          : {}),
        ...(previewUrl ? { previewUrl } : {}),
      });
      continue;
    }

    const m = mediaSources.get(index);
    if (m) {
      result.push({
        kind: m.kind,
        url: `/api/instagram/media/${id}/${m.index}`,
        name:
          m.kind === "voice"
            ? "Голосовое сообщение"
            : m.kind === "image"
              ? "Фото Instagram"
              : "Видео Instagram",
        mime:
          m.kind === "voice"
            ? "audio/mp4"
            : m.kind === "image"
              ? "image/jpeg"
              : "video/mp4",
        size: 0,
      });
    }
  }

  return result;
}
