let loaded = false;

function ensureLoaded() {
  if (loaded) return;
  loaded = true;
  try {
    process.loadEnvFile();
  } catch {
  }
}

export function env(key: string): string | undefined {
  ensureLoaded();
  return process.env[key];
}

export function envNumber(key: string, fallback: number): number {
  const raw = env(key);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function envFlag(key: string): boolean {
  return env(key) === 'true';
}
