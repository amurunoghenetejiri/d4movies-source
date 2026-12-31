import { createError, getHeader, setResponseHeader, type H3Event } from 'h3';
import { z } from 'zod';
import { browserOrigin, guestOrigin } from './febbox';

type Service = 'trakt' | 'simkl';
export const credential = z.string().regex(/^[A-Za-z0-9._~-]{1,2048}$/);
const input = z.union([
  z.strictObject({
    code: credential,
    redirect: z.string().max(2048).url(),
    verifier: z
      .string()
      .regex(/^[A-Za-z0-9._~-]{43,128}$/)
      .optional(),
  }),
  z.strictObject({ refresh: credential }),
]);
const token = z.string().regex(/^[!-~]{1,8192}$/);
export const response = z.object({
  access_token: token,
  refresh_token: token.optional(),
  expires_in: z.number().int().positive().max(315_360_000).optional(),
  scope: z.string().max(512).optional(),
});

export function fail(statusCode: number) {
  return createError({ statusCode, statusMessage: 'Connection request failed' });
}

export async function exchange(
  service: Service,
  originValue: string | undefined,
  body: unknown,
  env = process.env
) {
  const prefix = service.toUpperCase();
  const client = env[`${prefix}_CLIENT_ID`];
  const secret = env[`${prefix}_CLIENT_SECRET`];
  const modern = service === 'simkl' && env.SIMKL_AUTH === '2';
  if (!client || !secret) throw fail(404);
  const origin = browserOrigin(originValue);
  if (!origin || !guestOrigin(origin, env)) throw fail(403);
  const parsed = input.safeParse(body);
  if (
    !parsed.success ||
    (service === 'simkl' && !modern && 'refresh' in parsed.data) ||
    ('code' in parsed.data && (modern ? !parsed.data.verifier : !!parsed.data.verifier))
  )
    throw fail(400);
  const request = parsed.data;
  const configured = env[`${prefix}_REDIRECT_URI`] || `${origin}/`;
  const redirect = URL.parse(configured);
  if (
    !redirect ||
    redirect.origin !== origin ||
    redirect.username ||
    redirect.password ||
    redirect.hash ||
    ('code' in request &&
      (modern
        ? request.redirect !== configured
        : URL.parse(request.redirect)?.href !== redirect.href))
  )
    throw fail(400);

  let data: z.infer<typeof response>;
  try {
    const payload = {
      client_id: client,
      client_secret: secret,
      redirect_uri: configured,
      ...('code' in request
        ? {
            code: request.code,
            grant_type: 'authorization_code',
            ...(modern && { code_verifier: request.verifier! }),
          }
        : { refresh_token: request.refresh, grant_type: 'refresh_token' }),
    };
    const result = await fetch(
      `https://api.${service === 'trakt' ? 'trakt.tv' : 'simkl.com'}/${modern ? 'oauth2' : 'oauth'}/token`,
      {
        method: 'POST',
        headers: {
          'Content-Type': modern ? 'application/x-www-form-urlencoded' : 'application/json',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        body: modern ? new URLSearchParams(payload).toString() : JSON.stringify(payload),
      }
    );
    if (!result.ok) throw fail([400, 401, 403].includes(result.status) ? 401 : 502);
    data = response.parse(await result.json());
    if ((service === 'trakt' || modern) && (!data.refresh_token || !data.expires_in))
      throw fail(502);
    if (modern && !data.scope?.split(' ').includes('media:write')) throw fail(401);
  } catch (error) {
    if (error && typeof error === 'object' && 'statusCode' in error && error.statusCode === 401)
      throw fail(401);
    throw fail(502);
  }
  return {
    access: data.access_token,
    refresh: service === 'trakt' || modern ? data.refresh_token! : null,
    expires: service === 'trakt' || modern ? data.expires_in! : null,
  };
}

export async function readRequest(event: H3Event): Promise<unknown> {
  setResponseHeader(event, 'Cache-Control', 'private, no-store');
  if (getHeader(event, 'content-type')?.split(';')[0].trim() !== 'application/json')
    throw fail(415);
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of event.node.req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > 8192) throw fail(413);
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw fail(400);
  }
}

export async function connect(event: H3Event, service: Service) {
  return exchange(service, getHeader(event, 'origin'), await readRequest(event));
}
