import { callbackPath, guestOrigin } from '~/utils/febbox';

export default defineEventHandler(event => {
  const path = event.path.split('?', 1)[0];
  if (event.method === 'GET' && path === callbackPath) return;
  const origin = getHeader(event, 'origin');
  const restricted = Boolean(process.env.ALLOWED_ORIGINS?.trim());
  if (restricted && origin && !guestOrigin(origin)) {
    throw createError({ statusCode: 403, message: 'Origin not allowed' });
  }
  const account = path === '/febbox' || path === '/torbox';
  setResponseHeaders(event, {
    'Access-Control-Allow-Origin': restricted && origin ? origin : '*',
    ...(restricted && origin && account ? { 'Access-Control-Allow-Credentials': 'true' } : {}),
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET,HEAD,PUT,PATCH,POST,DELETE',
    'Access-Control-Allow-Headers': account ? 'Authorization, Content-Type, Range' : '*',
    'Access-Control-Max-Age': '86400',
  });

  if (event.method === 'OPTIONS') {
    event.node.res.statusCode = 204;
    return '';
  }
});
