export const RECENT_CHAT_LIMIT = 50;

export function recentConversations<
  T extends { accountId: string; updatedAt: string; pinnedAt?: string | null },
>(conversations: T[]): T[] {
  const counts = new Map<string, number>();
  const pinned: T[] = [];
  const unpinned: T[] = [];
  for (const conversation of conversations) {
    if (conversation.pinnedAt) pinned.push(conversation);
    else unpinned.push(conversation);
  }
  pinned.sort((a, b) => Date.parse(b.pinnedAt!) - Date.parse(a.pinnedAt!));
  const recentUnpinned = unpinned
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .filter((conversation) => {
      const count = counts.get(conversation.accountId) ?? 0;
      counts.set(conversation.accountId, count + 1);
      return count < RECENT_CHAT_LIMIT;
    });
  return [...pinned, ...recentUnpinned];
}
