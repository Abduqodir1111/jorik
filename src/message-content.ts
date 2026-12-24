import type { Message } from "../shared/types";

export function messageCaption(message: Message) {
  const text = message.text.trim();
  if (!message.attachments.length) return text;
  if (
    message.attachments.every(
      (a) => a.kind === "image" || a.kind === "video",
    ) &&
    /^(?:Фотография|Изображение|Фото(?: Instagram| Telegram)?|Видео(?: Instagram| Telegram)?|\[(?:Фото|Видео)\])$/i.test(
      text,
    )
  )
    return "";
  if (
    message.attachments.some(
      (a) =>
        ["sticker", "voice", "location", "share"].includes(a.kind) &&
        a.name === message.text,
    )
  )
    return "";
  return text;
}

export function replyPreview(message: Message) {
  return (
    messageCaption(message) ||
    {
      image: "Фотография",
      video: "Видео",
      sticker: "Стикер",
      voice: "Голосовое сообщение",
      location: "Геолокация",
      share: message.attachments[0]?.name || "Публикация Instagram",
      file: "Файл",
    }[message.attachments[0]?.kind] ||
    "Сообщение"
  );
}

export function mediaOnly(message: Message) {
  return (
    message.attachments.length > 0 &&
    message.attachments.every(
      (a) => a.kind === "image" || a.kind === "video",
    ) &&
    !messageCaption(message) &&
    !message.error &&
    message.status !== "error" &&
    message.status !== "unknown" &&
    (!message.archiveJob || message.archiveJob.state === "sent")
  );
}
