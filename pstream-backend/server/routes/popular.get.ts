import { popular } from '../utils/popular';

export default defineEventHandler(async event => {
  setResponseHeaders(event, {
    'Cache-Control': 'private, max-age=3600',
    Vary: 'Origin',
  });
  return popular();
});
