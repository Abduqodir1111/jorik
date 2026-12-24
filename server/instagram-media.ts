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

function trustedCdnUrl(value: unknown): string | null {
  const trusted = trustedInstagramMediaUrl(value);
  if (!trusted || isInstagramPageUrl(trusted)) return null;
  return trusted;
}

export function instagramMedia(items: InstagramMedia[] = []) {
  return items.flatMap((item, index) => {
    if (item.share_data) {
      const preview = trustedCdnUrl(item.share_data.preview_url);
      return preview
        ? [{ kind: "image" as const, url: preview, index, mediaId: undefined }]
        : [];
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
    const url = trustedCdnUrl(rawUrl);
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
        trustedInstagramMediaUrl(item.share_data?.url) ??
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
      const hasPreview = mediaSources.has(index);
      result.push({
        kind: "share",
        url: "",
        name: shareLabel(shareType),
        mime: "text/html",
        size: 0,
        shareType,
        ...(title ? { title } : {}),
        ...(externalUrl ? { externalUrl } : {}),
        ...(hasPreview ? { previewUrl: `/api/instagram/media/${id}/${index}` } : {}),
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
