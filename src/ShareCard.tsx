import { useEffect, useState } from "react";
import { ExternalLink, Film, Share2, Sparkles } from "lucide-react";
import type { Attachment } from "../shared/types";
import { PhotoViewer } from "./Photo";

export default function ShareCard({ attachment }: { attachment: Attachment }) {
  const [videoFailed, setVideoFailed] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [viewing, setViewing] = useState(false);

  useEffect(() => {
    setVideoFailed(false);
    setPreviewFailed(false);
    setViewing(false);
  }, [attachment.mediaUrl, attachment.previewUrl, attachment.externalUrl]);

  const href =
    attachment.externalUrl && /^https?:\/\//i.test(attachment.externalUrl)
      ? attachment.externalUrl
      : "https://www.instagram.com/direct/inbox/";
  const label =
    attachment.name ||
    (attachment.shareType === "reel"
      ? "Reels Instagram"
      : attachment.shareType === "story"
        ? "Сторис Instagram"
        : attachment.shareType === "post"
          ? "Пост Instagram"
          : "Публикация Instagram");

  const showVideo =
    attachment.mediaKind === "video" && !!attachment.mediaUrl && !videoFailed;
  const imageUrl = !showVideo
    ? attachment.mediaKind === "image"
      ? attachment.mediaUrl || attachment.previewUrl
      : attachment.previewUrl
    : undefined;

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
      {showVideo && (
        <video
          className="share-card-video"
          controls
          playsInline
          preload="metadata"
          poster={!previewFailed ? attachment.previewUrl : undefined}
          src={attachment.mediaUrl}
          aria-label={label}
          onError={() => setVideoFailed(true)}
        />
      )}
      {imageUrl && !previewFailed && (
        <button
          type="button"
          className="share-card-image-btn"
          aria-label={"Открыть фото: " + label}
          onClick={() => setViewing(true)}
        >
          <img
            className="share-card-preview"
            src={imageUrl}
            alt={label}
            loading="lazy"
            onError={() => setPreviewFailed(true)}
          />
        </button>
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
        Открыть в Instagram
        <ExternalLink size={13} aria-hidden="true" />
      </a>
      {viewing && imageUrl && (
        <PhotoViewer
          url={imageUrl}
          name={label}
          onClose={() => setViewing(false)}
        />
      )}
    </div>
  );
}
