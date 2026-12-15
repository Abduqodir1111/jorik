export function createSemaphore(limit: number, timeoutMs = 10000) {
  if (!Number.isInteger(limit) || limit < 1)
    throw new Error("Invalid concurrency limit");
  let active = 0;
  const waiting: (() => void)[] = [];
  return () =>
    new Promise<() => void>((resolve, reject) => {
      const busy = () =>
        Object.assign(new Error("Сервер занят. Повторите чуть позже."), {
          statusCode: 503,
        });
      const grant = () => {
        clearTimeout(timer);
        active++;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          active--;
          waiting.shift()?.();
        });
      };
      const timer = setTimeout(() => {
        const index = waiting.indexOf(grant);
        if (index < 0) return;
        waiting.splice(index, 1);
        reject(busy());
      }, timeoutMs);
      timer.unref();
      if (active < limit) grant();
      else if (waiting.length < 128) waiting.push(grant);
      else {
        clearTimeout(timer);
        reject(busy());
      }
    });
}
