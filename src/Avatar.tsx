import { useState } from "react";
export default function Avatar({
  name,
  index = 0,
  conversationId,
  hasAvatar = true,
}: {
  name: string;
  index?: number;
  conversationId?: string;
  hasAvatar?: boolean;
}) {
  const [failed, setFailed] = useState("");
  const src =
    conversationId && hasAvatar !== false
      ? `/api/conversations/${conversationId}/avatar`
      : "";
  return (
    <span className={"avatar color" + (index % 5)}>
      {src && failed !== src ? (
        <img
          src={src}
          loading="lazy"
          decoding="async"
          alt=""
          onError={() => setFailed(src)}
        />
      ) : (
        name
          .split(" ")
          .map((s) => Array.from(s)[0])
          .slice(0, 2)
          .join("")
      )}
    </span>
  );
}
