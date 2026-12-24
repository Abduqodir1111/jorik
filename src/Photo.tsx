import { useCallback, useEffect, useRef, useState } from "react";
import { X, Download, Image as ImageIcon } from "lucide-react";
import type { Attachment } from "../shared/types";
import { useModalFocus } from "./use-modal-focus";

export function PhotoViewer({
  url,
  name,
  onClose,
}: {
  url: string;
  name: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useModalFocus(dialog);
  return (
    <dialog
      ref={dialog}
      className="photo-viewer"
      aria-label="Просмотр фотографии"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }}
    >
      <div className="photo-viewer-bar">
        <span>{name}</span>
        <a href={url} download={name} aria-label="Скачать фотографию">
          <Download size={21} />
        </a>
        <button
          autoFocus
          onClick={() => dialog.current?.close()}
          aria-label="Закрыть фотографию"
        >
          <X size={24} />
        </button>
      </div>
      <img src={url} alt={name} />
    </dialog>
  );
}

export default function Photo({ attachment }: { attachment: Attachment }) {
  const [error, setError] = useState(false),
    [viewing, setViewing] = useState(false),
    [loaded, setLoaded] = useState(false),
    [attempt, setAttempt] = useState(0);
  const [previewWidth, setPreviewWidth] = useState<number>();
  const image = useRef<HTMLImageElement>(null);
  const url =
    attachment.url +
    (attempt
      ? (attachment.url.includes("?") ? "&" : "?") + "retry=" + attempt
      : "");
  const loadedImage = useCallback((element: HTMLImageElement) => {
    if (element.naturalWidth <= 0 || element.naturalHeight <= 0) return;
    setPreviewWidth(
      Math.min(
        320,
        element.naturalWidth,
        (320 * element.naturalWidth) / element.naturalHeight,
      ),
    );
    setLoaded(true);
  }, []);
  useEffect(() => {
    setError(false);
    setLoaded(false);
    setPreviewWidth(undefined);
    if (image.current?.complete) loadedImage(image.current);
  }, [url, loadedImage]);
  useEffect(() => setViewing(false), [attachment.url]);
  return (
    <div className="photo-attachment">
      {!error ? (
        <button
          className="photo-preview"
          style={{ width: previewWidth }}
          aria-label={"Открыть фото: " + attachment.name}
          onClick={() => setViewing(true)}
          disabled={!loaded}
        >
          {!loaded && (
            <span className="photo-loading">
              <ImageIcon size={20} />
              Загрузка фотографии…
            </span>
          )}
          <img
            ref={image}
            className="attachment-image"
            src={url}
            alt={attachment.name}
            loading="lazy"
            onLoad={(event) => loadedImage(event.currentTarget)}
            onError={() => setError(true)}
          />
        </button>
      ) : (
        <div className="photo-error">
          <ImageIcon size={20} />
          <p>
            Фото не загрузилось. Попробуйте снова или откройте его в исходном
            приложении. Исчезнувшие вложения и фотографии больше 25 МБ могут
            быть недоступны.
          </p>
          <button
            className="secondary"
            onClick={() => {
              setError(false);
              setLoaded(false);
              setAttempt((value) => value + 1);
            }}
          >
            Повторить
          </button>
        </div>
      )}
      {viewing && (
        <PhotoViewer
          url={url}
          name={attachment.name}
          onClose={() => setViewing(false)}
        />
      )}
    </div>
  );
}
