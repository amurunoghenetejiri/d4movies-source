const MAX_CONCURRENT_FETCHES =
  Number(process.env.MAX_CONCURRENT_FETCHES) || 500;

let active = 0;
const queue: Array<() => void> = [];

export function acquireFetchSlot(): Promise<() => void> {
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    active--;
    const next = queue.shift();
    if (next) next();
  };

  if (active < MAX_CONCURRENT_FETCHES) {
    active++;
    return Promise.resolve(release);
  }

  return new Promise((resolve) => {
    queue.push(() => {
      active++;
      resolve(release);
    });
  });
}
