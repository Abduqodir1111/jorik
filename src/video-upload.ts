import { ApiError } from "./api";
import { ALLOWED_VIDEO_MIMES } from "../shared/video";

export interface VideoUploadProgress {
  percent: number;
  loaded: number;
  total: number;
}

export interface UploadedVideo {
  id: string;
  name: string;
  kind: "video";
  mime: string;
  size: number;
}

export async function readVideoMetadata(
  file: File,
): Promise<{ duration: number; width: number; height: number }> {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return { duration: 0, width: 0, height: 0 };
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve) => {
      const video = document.createElement("video");
      video.preload = "metadata";
      video.muted = true;
      video.playsInline = true;
      let done = false;
      const finish = (result: {
        duration: number;
        width: number;
        height: number;
      }) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        video.removeAttribute("src");
        video.load();
        resolve(result);
      };
      const timer = setTimeout(
        () => finish({ duration: 0, width: 0, height: 0 }),
        3000,
      );
      video.onloadedmetadata = () =>
        finish({
          duration: Number.isFinite(video.duration) ? video.duration : 0,
          width: video.videoWidth || 0,
          height: video.videoHeight || 0,
        });
      video.onerror = () => finish({ duration: 0, width: 0, height: 0 });
      video.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function uploadVideoFile(options: {
  conversationId: string;
  file: File;
  onProgress?: (progress: VideoUploadProgress) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<UploadedVideo> {
  const { conversationId, file, onProgress, signal, timeoutMs = 180000 } =
    options;
  const meta = await readVideoMetadata(file);
  if (signal?.aborted) {
    throw new DOMException("Загрузка отменена", "AbortError");
  }

  return await new Promise<UploadedVideo>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      `/api/conversations/${encodeURIComponent(conversationId)}/video-uploads`,
    );
    xhr.timeout = timeoutMs;
    xhr.responseType = "text";

    const cleanMime = file.type.split(";")[0].trim().toLowerCase();
    const contentType = (ALLOWED_VIDEO_MIMES as readonly string[]).includes(
      cleanMime,
    )
      ? cleanMime
      : "application/octet-stream";
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name || "video.mp4"));
    if (meta.duration > 0)
      xhr.setRequestHeader("X-Video-Duration", String(Math.round(meta.duration)));
    if (meta.width > 0)
      xhr.setRequestHeader("X-Video-Width", String(meta.width));
    if (meta.height > 0)
      xhr.setRequestHeader("X-Video-Height", String(meta.height));

    const onAbort = () => xhr.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => signal?.removeEventListener("abort", onAbort);

    xhr.upload.onprogress = (event) => {
      const total = event.lengthComputable && event.total > 0 ? event.total : file.size;
      const loaded = Math.min(event.loaded, total);
      const percent = total > 0 ? Math.min(99, Math.floor((loaded / total) * 100)) : 0;
      onProgress?.({ percent, loaded, total });
    };

    xhr.onload = () => {
      cleanup();
      let payload: any = null;
      try {
        payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        payload = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && payload?.id) {
        onProgress?.({ percent: 100, loaded: file.size, total: file.size });
        resolve(payload as UploadedVideo);
        return;
      }
      const message =
        typeof payload?.error === "string"
          ? payload.error
          : xhr.status === 413
            ? "Видео слишком большое для загрузки."
            : xhr.status === 504 || xhr.status === 408
              ? "Превышено время ожидания сервера при загрузке видео."
              : "Не удалось загрузить видео на сервер.";
      reject(new ApiError(message, xhr.status));
    };

    xhr.ontimeout = () => {
      cleanup();
      reject(
        new ApiError(
          "Превышено время ожидания загрузки видео. Проверьте интернет и повторите.",
          0,
        ),
      );
    };

    xhr.onerror = () => {
      cleanup();
      reject(
        new ApiError("Ошибка сети при загрузке видео. Повторите попытку.", 0),
      );
    };

    xhr.onabort = () => {
      cleanup();
      reject(new DOMException("Загрузка отменена", "AbortError"));
    };

    xhr.send(file);
  });
}
