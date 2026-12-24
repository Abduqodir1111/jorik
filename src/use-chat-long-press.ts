import { useEffect, useRef, type PointerEvent } from "react";

// Leave native vertical scrolling to the browser; pointercancel cancels the hold.
export function useChatLongPress(
  onHold: (point: { x: number; y: number }) => void,
) {
  const callback = useRef(onHold);
  callback.current = onHold;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const listenersActive = useRef(false);
  const cancelRef = useRef<() => void>(() => {});
  function detachWindowListeners() {
    if (!listenersActive.current) return;
    listenersActive.current = false;
    window.removeEventListener("blur", cancelRef.current);
    window.removeEventListener("scroll", cancelRef.current, true);
  }
  function cancel() {
    clearTimeout(timer.current);
    timer.current = undefined;
    start.current = null;
    detachWindowListeners();
  }
  cancelRef.current = cancel;
  useEffect(() => () => cancelRef.current(), []);
  return {
    onPointerDown(e: PointerEvent) {
      cancel();
      suppressClick.current = false;
      if (!e.isPrimary || e.button !== 0 || e.pointerType === "mouse") return;
      const point = { x: e.clientX, y: e.clientY };
      start.current = { id: e.pointerId, ...point };
      if (!listenersActive.current) {
        listenersActive.current = true;
        window.addEventListener("blur", cancelRef.current);
        window.addEventListener("scroll", cancelRef.current, true);
      }
      timer.current = setTimeout(() => {
        timer.current = undefined;
        suppressClick.current = true;
        detachWindowListeners();
        callback.current(point);
      }, 500);
    },
    onPointerMove(e: PointerEvent) {
      const origin = start.current;
      if (
        origin &&
        (origin.id !== e.pointerId ||
          Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 10)
      )
        cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    consumeClick() {
      const consumed = suppressClick.current;
      suppressClick.current = false;
      return consumed;
    },
  };
}
