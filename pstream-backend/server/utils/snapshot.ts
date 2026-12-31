export function snapshotWriter<T>(write: (data: T) => Promise<unknown>) {
  let saved: string | undefined;
  let pending = Promise.resolve();
  return (data: T, force = false): Promise<void> => {
    const serialized = JSON.stringify(data);
    const next = pending.catch(() => {}).then(async () => {
      if (!force && serialized === saved) return;
      await write(data);
      saved = serialized;
    });
    pending = next;
    return next;
  };
}
