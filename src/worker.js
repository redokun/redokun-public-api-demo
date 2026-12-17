import { handleMockApi, handleMockFile } from './mock.js';

// Only the calls of the demo flow go through. The proxy holds a real key,
// so it must never forward an arbitrary path to the API.
const ALLOWED_ROUTES = [
  ['POST', /^\/v1\/documents$/],
  ['GET', /^\/v1\/documents\/\d+$/],
  ['GET', /^\/v1\/documents\/\d+\/translations$/],
  ['POST', /^\/v1\/documents\/\d+\/translations$/],
  ['GET', /^\/v1\/documents\/\d+\/translations\/[A-Za-z-]+$/],
  ['POST', /^\/v1\/documents\/\d+\/translations\/[A-Za-z-]+\/generate$/],
  ['GET', /^\/v1\/documents\/\d+\/translations\/[A-Za-z-]+\/download$/],
];

const FORWARDED_RESPONSE_HEADERS = ['content-type', 'x-ratelimit-limit-minute', 'x-ratelimit-remaining-minute'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const mock = !env.REDOKUN_API_KEY;

    if (url.pathname === '/demo/config') {
      return Response.json({ mode: mock ? 'mock' : 'live', apiBase: env.REDOKUN_API_BASE });
    }

    if (url.pathname === '/demo/file') {
      return mock ? handleMockFile(url) : fetchTranslatedFile(url);
    }

    if (url.pathname.startsWith('/v1/')) {
      const allowed = ALLOWED_ROUTES.some(([method, path]) => method === request.method && path.test(url.pathname));
      if (!allowed) {
        return Response.json({ status: 'error', error: 'This call is not part of the demo flow' }, { status: 403 });
      }

      return mock ? handleMockApi(request, url) : forwardToApi(request, url, env);
    }

    return env.ASSETS.fetch(request);
  },
};

async function forwardToApi(request, url, env) {
  const headers = new Headers({ Authorization: `Bearer ${env.REDOKUN_API_KEY}`, Accept: 'application/json' });
  const contentType = request.headers.get('content-type');
  if (contentType) {
    headers.set('content-type', contentType);
  }

  const response = await fetch(env.REDOKUN_API_BASE + url.pathname + url.search, {
    method: request.method,
    headers,
    body: request.method === 'GET' ? undefined : await request.arrayBuffer(),
  });

  const responseHeaders = new Headers();
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = response.headers.get(name);
    if (value) {
      responseHeaders.set(name, value);
    }
  }

  return new Response(response.body, { status: response.status, headers: responseHeaders });
}

// The download URL is a signed S3 link. The browser cannot read it because of CORS,
// so the Worker fetches it. Only S3 hosts are allowed, to keep this from being an open proxy.
async function fetchTranslatedFile(url) {
  let target;
  try {
    target = new URL(url.searchParams.get('url') ?? '');
  } catch {
    return Response.json({ status: 'error', error: 'Missing or invalid url' }, { status: 400 });
  }

  if (target.protocol !== 'https:' || !target.hostname.endsWith('.amazonaws.com')) {
    return Response.json({ status: 'error', error: 'Only the signed download URLs of Redokun are allowed' }, { status: 400 });
  }

  const response = await fetch(target);

  return new Response(response.body, {
    status: response.status,
    headers: { 'content-type': response.headers.get('content-type') ?? 'application/octet-stream' },
  });
}
