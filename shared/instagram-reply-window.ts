import type { Conversation, Message } from "./types.js";

export function formatMetaRemaining(remainingMinutes: number): string {
  const mins = Math.max(0, Math.floor(remainingMinutes));
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  if (hours <= 0) return `${rest}м`;
  if (rest === 0) return `${hours}ч`;
  return `${hours}ч ${rest}м`;
}

// A conversation's timestamp is available before its first history page.
// Never dereference a history message merely because this window is open.
export function instagramReplyWindow(
  conversation: Pick<Conversation, "id" | "lastIncomingAt"> | undefined,
  messages: Pick<Message, "conversationId" | "direction" | "createdAt">[],
  now: number,
) {
  let incomingAt = conversation?.lastIncomingAt;
  if (!incomingAt && conversation) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (
        message.conversationId === conversation.id &&
        message.direction === "in"
      ) {
        incomingAt = message.createdAt;
        break;
      }
    }
  }
  const timestamp = incomingAt ? Date.parse(incomingAt) : NaN;
  const remaining = timestamp + 86400000 - now;
  if (!Number.isFinite(remaining) || remaining <= 0)
    return { closed: true, remainingMinutes: 0 };
  return {
    closed: false,
    remainingMinutes: Math.max(1, Math.ceil(remaining / 60000)),
  };
}
