interface Recommendation {
  mal: number;
  votes: number;
}

const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 5000;
const cache = new Map<number, { at: number; items: Recommendation[] }>();
const inFlight = new Map<number, Promise<Recommendation[]>>();

function clientId(): string {
  return process.env.MAL_CLIENT_ID || process.env.VITE_MAL_CLIENT_ID || '';
}

async function lookUp(id: number): Promise<Recommendation[]> {
  const res = await fetch(`https://api.myanimelist.net/v2/anime/${id}?fields=recommendations`, {
    headers: { 'X-MAL-CLIENT-ID': clientId() },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`mal ${res.status}`);
  const json: any = await res.json();
  const list: any[] = json?.recommendations ?? [];
  return list
    .filter(r => Number.isInteger(r?.node?.id))
    .map(r => ({ mal: r.node.id as number, votes: Number(r.num_recommendations) || 0 }));
}

export default defineEventHandler(async event => {
  const id = Number(getRouterParam(event, 'id'));
  if (!Number.isInteger(id) || id <= 0 || id > 1e7) throw createError({ statusCode: 400 });
  setResponseHeaders(event, { 'Cache-Control': 'private, max-age=3600', Vary: 'Origin' });
  if (!clientId()) return { items: [] };

  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < TTL_MS) return { items: hit.items };

  let pending = inFlight.get(id);
  if (!pending) {
    pending = lookUp(id).finally(() => inFlight.delete(id));
    inFlight.set(id, pending);
  }
  try {
    const items = await pending;
    cache.set(id, { at: Date.now(), items });
    if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value as number);
    return { items };
  } catch {
    return { items: hit?.items ?? [] };
  }
});
