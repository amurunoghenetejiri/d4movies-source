interface Similar {
  id: string;
  type: string;
  year: number | null;
}

const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 5000;
const cache = new Map<string, { at: number; items: Similar[] }>();
const inFlight = new Map<string, Promise<Similar[]>>();

const QUERY = `query ($id: ID!) { title(id: $id) { moreLikeThisTitles(first: 20) { edges { node { id titleType { id } releaseYear { year } } } } } }`;

async function lookUp(id: string): Promise<Similar[]> {
  const res = await fetch('https://caching.graphql.imdb.com/', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-imdb-client-name': 'imdb-web-next',
      origin: 'https://www.imdb.com',
      'user-agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    },
    body: JSON.stringify({ query: QUERY, variables: { id } }),
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`imdb ${res.status}`);
  const json: any = await res.json();
  const edges: any[] = json?.data?.title?.moreLikeThisTitles?.edges ?? [];
  return edges
    .map(edge => edge?.node)
    .filter(node => typeof node?.id === 'string')
    .map(node => ({
      id: node.id,
      type: node.titleType?.id ?? 'movie',
      year: node.releaseYear?.year ?? null,
    }));
}

export default defineEventHandler(async event => {
  const id = getRouterParam(event, 'id') ?? '';
  if (!/^tt\d{5,10}$/.test(id)) throw createError({ statusCode: 400 });
  setResponseHeaders(event, {
    'Cache-Control': 'private, max-age=3600',
    Vary: 'Origin',
  });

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
    if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
    return { items };
  } catch {
    return { items: hit?.items ?? [] };
  }
});
