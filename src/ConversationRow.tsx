import StoreBadge from "./StoreBadge";
import { memo } from "react";
import { Pin } from "lucide-react";
import type { Account, Conversation } from "../shared/types";
import Avatar from "./Avatar";
import PlatformIcon from "./PlatformIcon";
import { conversationTime } from "./message-format";
import { useChatLongPress } from "./use-chat-long-press";
export default memo(function ConversationRow({
  conversation: c,
  account: a,
  index,
  selected,
  draft,
  onSelect,
  onOpenMenu,
}: {
  conversation: Conversation;
  account: Account;
  index: number;
  selected: boolean;
  draft: string;
  onSelect: (id: string) => void;
  onOpenMenu: (conversation: Conversation, x: number, y: number) => void;
}) {
  const { consumeClick, ...hold } = useChatLongPress(({ x, y }) =>
    onOpenMenu(c, x, y),
  );
  const displayName = c.username
    ? "@" + c.username.replace(/^@/, "")
    : c.name;
  const nameTitle =
    c.username && c.name && c.name !== displayName
      ? `${displayName} — ${c.name}`
      : displayName;
  const previewTitle = draft ? `Черновик: ${draft}` : c.preview;
  return (
    <button
      {...hold}
      className={
        "conversation " +
        (selected ? "selected " : "") +
        (c.unread > 0 ? "is-unread " : "") +
        (c.pinnedAt ? "is-pinned" : "")
      }
      key={c.id}
      onContextMenu={(e) => {
        e.preventDefault();
        onOpenMenu(c, e.clientX, e.clientY);
      }}
      onClick={(e) => {
        if (consumeClick()) {
          e.preventDefault();
          return;
        }
        onSelect(c.id);
      }}
    >
      <div className="conversation-avatar">
        <Avatar
          name={c.name}
          index={index}
          conversationId={c.id}
          hasAvatar={c.hasAvatar}
        />
        <span className={"avatar-platform " + a.platform}>
          <PlatformIcon platform={a.platform} />
        </span>
      </div>
      <div className="conversation-text">
        <div className="conversation-title">
          <div className="contact-line">
            <StoreBadge name={a.name} color={a.color} />
            <b title={nameTitle}>{displayName}</b>
          </div>
          <time>{conversationTime(c.updatedAt)}</time>
        </div>
        {c.stage && (
          <span className={"stage-badge stage-" + c.stage}>
            {{ new: "Новый", paid: "Оплачен", waiting: "Ждёт" }[c.stage]}
          </span>
        )}
        <div className="preview">
          <span title={previewTitle || undefined}>
            {draft ? (
              <>
                <em>Черновик: </em>
                {draft}
              </>
            ) : (
              c.preview
            )}
          </span>
          {(c.pinnedAt || c.unread > 0) && (
            <div className="conversation-badges">
              {c.pinnedAt && (
                <span
                  className="conversation-pin"
                  title="Закреплён"
                  aria-label="Закреплён"
                >
                  <Pin size={13} aria-hidden="true" />
                </span>
              )}
              {c.unread > 0 && <b className="unread">{c.unread}</b>}
            </div>
          )}
        </div>
      </div>
    </button>
  );
});
