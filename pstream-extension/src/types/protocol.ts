export interface BaseRequest {}

export type BaseResponse<T = object> = ({ success: true } & T) | { success: false; error: string };

export type HelloResponse = BaseResponse<{
  version: string;
  allowed: boolean;
  hasPermission: boolean;
}>;

export interface MakeRequestBody extends BaseRequest {
  url: string;
  baseUrl?: string;
  method?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  readHeaders?: Record<string, string>;
  body?: any;
  bodyType?: 'string' | 'FormData' | 'URLSearchParams' | 'object';
}

export type MakeRequestResponse<T = unknown> = BaseResponse<{
  response: {
    statusCode: number;
    headers: Record<string, string>;
    finalUrl: string;
    body: T;
  };
}>;

export interface PrepareStreamBody extends BaseRequest {
  ruleId: number;
  targetDomains?: [string, ...string[]];
  targetRegex?: string;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
}

export interface OpenPageBody extends BaseRequest {
  page: string;
  redirectUrl: string;
}

export const MODIFIABLE_RESPONSE_HEADERS = [
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'content-security-policy',
  'content-security-policy-report-only',
  'content-disposition',
] as const;
