import { useState } from "react";
import { ExternalLink, Film, Share2, Sparkles } from "lucide-react";
import type { Attachment } from "../shared/types";

export default function ShareCard({ attachment }: { attachment: Attachment }) {
  const [previewFailed, setPreviewFailed] = useState(false);
  const href =
    attachment.externalUrl || "https://www.instagram.com/direct/inbox/";
  const label =
    attachment.name ||
    (attachment.shareType === "reel"
      ? "Reels Instagram"
      : attachment.shareType === "story"
        ? "Сторис Instagram"
        : attachment.shareType === "post"
          ? "Пост Instagram"
          : "Публикация Instagram");

  return (
    <div className="share-card">
      <div className="share-card-header">
        <span className="share-card-badge">
          {attachment.shareType === "reel" ? (
            <Film size={14} aria-hidden="true" />
          ) : attachment.shareType === "story" ? (
            <Sparkles size={14} aria-hidden="true" />
          ) : (
            <Share2 size={14} aria-hidden="true" />
          )}
          {label}
        </span>
      </div>
      {attachment.previewUrl && !previewFailed && (
        <img
          className="share-card-preview"
          src={attachment.previewUrl}
          alt={label}
          loading="lazy"
          onError={() => setPreviewFailed(true)}
        />
      )}
      {attachment.title && (
        <p className="share-card-title">{attachment.title}</p>
      )}
      <a
        className="share-card-link"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
      >
        <ExternalLink size={14} aria-hidden="true" />
        Открыть в Instagram
      </a>
    </div>
  );
}
