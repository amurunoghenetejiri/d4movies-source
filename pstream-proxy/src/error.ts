import {
  send,
  setResponseHeader,
  setResponseHeaders,
  setResponseStatus,
} from 'h3';
import { defineNitroErrorHandler } from 'nitropack/runtime';

import { getCorsOriginHeader } from '@/utils/origins';

export default defineNitroErrorHandler(
  function corsAwareErrorHandler(error, event) {
    if (event.handled) return;

    const origin = event.headers.get('origin');
    const allowOrigin = getCorsOriginHeader(origin);
    const headers: Record<string, string> = {
      'Access-Control-Allow-Origin': allowOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Expose-Headers': '*',
      'Access-Control-Max-Age': '7200',
      Vary: 'Origin',
    };
    if (allowOrigin !== '*') {
      headers['Access-Control-Allow-Credentials'] = 'true';
    }
    setResponseHeaders(event, headers);

    const statusCode = error.statusCode || 500;
    const statusMessage = error.statusMessage || 'Request Error';
    if (statusCode === 404) {
      setResponseHeader(event, 'Cache-Control', 'no-cache');
    }
    setResponseStatus(event, statusCode, statusMessage);
    setResponseHeader(event, 'Content-Type', 'application/json');
    return send(
      event,
      JSON.stringify({
        url: event.path || '',
        statusCode,
        statusMessage,
        message: error.message,
        data: (error as { data?: unknown }).data,
      }),
    );
  },
);
