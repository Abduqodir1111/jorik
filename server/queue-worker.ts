/** Sleep while idle and schedule a single wake-up for the next durable job. */
export function queueWorker(
  work: () => Promise<void>,
  nextAt: () => number | null,
) {
  let closed = false,
    running = false,
    requested = false;
  let scheduled: ReturnType<typeof setImmediate> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function drain() {
    scheduled = undefined;
    if (closed || running) return;
    running = true;
    requested = false;
    let failed = false;
    try {
      await work();
    } catch {
      failed = true;
      console.warn("Queue work failed");
    } finally {
      running = false;
      if (!closed) {
        let next: number | null;
        try {
          next = nextAt();
        } catch {
          console.warn("Queue schedule lookup failed");
          timer = setTimeout(kick, 1000);
          timer.unref();
          return;
        }
        if (requested) kick();
        else if (next !== null) {
          timer = setTimeout(
            kick,
            Math.max(failed ? 1000 : 0, next - Date.now()),
          );
          timer.unref();
        }
      }
    }
  }
  function kick() {
    if (closed) return;
    requested = true;
    clearTimeout(timer);
    if (!running && !scheduled) scheduled = setImmediate(() => void drain());
  }
  kick();
  return {
    kick,
    close() {
      closed = true;
      clearTimeout(timer);
      if (scheduled) clearImmediate(scheduled);
    },
  };
}
