// One decoder/encoder at a time, shared by archive video and Safari audio.
let tail: Promise<unknown> = Promise.resolve();
let active = 0;
export const mediaBusy = () => active > 0;
export function mediaGate<T>(work: () => Promise<T>): Promise<T> {
  const run = async () => {
    active++;
    try {
      return await work();
    } finally {
      active--;
    }
  };
  const next = tail.then(run, run);
  tail = next.catch(() => {});
  return next;
}
