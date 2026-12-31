import os from 'node:os';

let limitOverride: number | null = null;

export function memoryLimit(): number {
  if (limitOverride) return limitOverride;
  const total = os.totalmem();
  const constrained =
    typeof process.constrainedMemory === 'function'
      ? process.constrainedMemory()
      : 0;
  return constrained > 0 && constrained < total ? constrained : total;
}

export function memoryBudget(share: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, memoryLimit() * share)));
}

type Trim = (share: number) => void;
const trims = new Set<Trim>();

export function onMemoryPressure(trim: Trim): void {
  trims.add(trim);
}

const SOFT = 0.75;
const HARD = 0.88;
let timer: ReturnType<typeof setInterval> | null = null;

export function relieveMemory(rss = process.memoryUsage.rss()): number {
  const used = rss / memoryLimit();
  const share = used >= HARD ? 1 : used >= SOFT ? 0.5 : 0;
  if (share === 0) return 0;
  for (const trim of trims) {
    try {
      trim(share);
    } catch {
    }
  }
  return share;
}

export function startMemoryWatch(intervalMs = 15_000): void {
  if (timer) return;
  timer = setInterval(() => relieveMemory(), intervalMs);
  timer.unref?.();
}

export function setMemoryLimit(bytes: number | null): void {
  limitOverride = bytes;
}

export function trimMap<K, V>(map: Map<K, V>, share: number): void {
  const drop = share >= 1 ? map.size : Math.floor(map.size * share);
  let n = 0;
  for (const key of map.keys()) {
    if (n++ >= drop) break;
    map.delete(key);
  }
}
