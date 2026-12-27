import { EDGE_COOLDOWN_CACHE_URL } from './edge.js';
import {
  COOLDOWN_KEY,
  COOLDOWN_SECONDS,
  INFLIGHT_KEY,
  INFLIGHT_SECONDS,
  KV_MIN_TTL_SECONDS,
  MAX_DEPLOY_BODY_BYTES,
  STATE_FILE_PATH,
  base64ToUtf8,
  computeNextState,
  getCooldownRemaining,
  getInflightRemaining,
  githubHeaders,
  jsonResponse,
  resolveGithubRepo,
  utf8ToBase64,
  validatePayload,
} from './shared.js';

const JSON_CONTENT_TYPE_RE = /^application\/json(?:\s*;|$)/i;
const STATE_CACHE_URL = 'https://deploy-cache.internal/last-known-state';

function verifyOriginAndContentType(request) {
  const contentType = (request.headers.get('content-type') || '').trim();
  if (!JSON_CONTENT_TYPE_RE.test(contentType)) {
    return { ok: false, status: 415, error: 'Content-Type must be application/json' };
  }

  const fetchSite = (request.headers.get('sec-fetch-site') || '').trim().toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin') {
    return { ok: false, status: 403, error: 'Cross-origin requests are not allowed' };
  }

  const origin = request.headers.get('origin');
  if (origin) {
    try {
      const reqOrigin = new URL(request.url).origin;
      if (origin !== reqOrigin) {
        return { ok: false, status: 403, error: 'Cross-origin requests are not allowed' };
      }
    } catch {
      return { ok: false, status: 403, error: 'Invalid request origin' };
    }
  }

  return { ok: true };
}

async function readBoundedJsonBody(request, maxBytes = MAX_DEPLOY_BODY_BYTES) {
  const rawLen = request.headers.get('content-length');
  if (rawLen !== null) {
    const declared = Number(rawLen);
    if (!Number.isFinite(declared) || declared < 0) {
      return { ok: false, status: 400, error: 'Invalid Content-Length header' };
    }
    if (declared > maxBytes) {
      return { ok: false, status: 413, error: `Payload too large (max ${maxBytes} bytes)` };
    }
  }

  if (!request.body || typeof request.body.getReader !== 'function') {
    return { ok: false, status: 400, error: 'Invalid JSON body' };
  }

  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      totalBytes += bytes.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413, error: `Payload too large (max ${maxBytes} bytes)` };
      }
      chunks.push(bytes);
    }
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON body' };
  }

  if (totalBytes === 0) {
    return { ok: false, status: 400, error: 'Invalid JSON body' };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(merged);
    return { ok: true, payload: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON body' };
  }
}

async function readCachedState(cacheStorage, stateCacheKey) {
  if (!cacheStorage || typeof cacheStorage.match !== 'function') return null;
  try {
    const hit = await cacheStorage.match(stateCacheKey);
    if (!hit) return null;
    return await hit.json();
  } catch {
    return null;
  }
}

async function writeCachedState(cacheStorage, stateCacheKey, stateObj) {
  if (!cacheStorage || typeof cacheStorage.put !== 'function') return;
  try {
    await cacheStorage.put(
      stateCacheKey,
      jsonResponse(stateObj, 200, { 'Cache-Control': 'public, max-age=60' })
    );
  } catch {
    // Non-fatal cache write failure.
  }
}

async function releaseInflightLock(kv) {
  try {
    if (typeof kv.delete === 'function') {
      await kv.delete(INFLIGHT_KEY);
    } else {
      await kv.put(INFLIGHT_KEY, '0', { expirationTtl: KV_MIN_TTL_SECONDS });
    }
  } catch {
    // Best-effort cleanup; logical timestamp expires after INFLIGHT_SECONDS.
  }
}

export async function handleDeploy(
  request,
  env,
  fetchImpl = fetch,
  cacheStorage = typeof caches !== 'undefined' ? caches.default : null
) {
  if (!env?.GITHUB_TOKEN) {
    return jsonResponse(
      { error: 'Live deploy is disabled (GITHUB_TOKEN not configured)', mode: 'readonly' },
      503
    );
  }

  const guard = verifyOriginAndContentType(request);
  if (!guard.ok) {
    return jsonResponse({ error: guard.error }, guard.status);
  }

  const rawLen = request.headers.get('content-length');
  if (rawLen !== null && Number(rawLen) > MAX_DEPLOY_BODY_BYTES) {
    return jsonResponse({ error: `Payload too large (max ${MAX_DEPLOY_BODY_BYTES} bytes)` }, 413);
  }

  if (!env.COOLDOWN_KV || typeof env.COOLDOWN_KV.get !== 'function' || typeof env.COOLDOWN_KV.put !== 'function') {
    return jsonResponse({ error: 'Rate limiter unavailable (COOLDOWN_KV not configured)' }, 503);
  }

  let remaining = 0;
  let inflight = 0;
  try {
    [remaining, inflight] = await Promise.all([
      getCooldownRemaining(env.COOLDOWN_KV),
      getInflightRemaining(env.COOLDOWN_KV),
    ]);
  } catch {
    return jsonResponse({ error: 'Rate limiter unavailable, retry shortly' }, 503);
  }

  if (remaining > 0) {
    return jsonResponse(
      { error: `Cooldown active. Try again in ${remaining}s.`, retry_after: remaining },
      429,
      { 'Retry-After': String(remaining) }
    );
  }

  if (inflight > 0) {
    return jsonResponse(
      { error: 'Another deploy is already in progress. Retry shortly.', retry_after: inflight },
      409,
      { 'Retry-After': String(inflight) }
    );
  }

  const parsedBody = await readBoundedJsonBody(request, MAX_DEPLOY_BODY_BYTES);
  if (!parsedBody.ok) {
    return jsonResponse({ error: parsedBody.error }, parsedBody.status);
  }
  const { payload } = parsedBody;

  const precheck = validatePayload(payload);
  if (!precheck.ok) {
    return jsonResponse({ error: precheck.error }, precheck.status);
  }

  const repoInfo = resolveGithubRepo(env.GITHUB_REPO);
  if (!repoInfo.ok) {
    return jsonResponse({ error: 'Invalid GITHUB_REPO configuration' }, 502);
  }
  const { repo } = repoInfo;
  const branch = String(env.GITHUB_BRANCH || 'main').trim() || 'main';
  const stateCacheKey = new Request(`${STATE_CACHE_URL}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}`, {
    method: 'GET',
  });

  // Reject repeated no-op floods using cached state before touching api.github.com or KV writes.
  const cachedState = await readCachedState(cacheStorage, stateCacheKey);
  if (cachedState) {
    const cachedCheck = computeNextState(cachedState, payload);
    if (!cachedCheck.ok && cachedCheck.status === 400) {
      return jsonResponse({ error: cachedCheck.error }, 400);
    }
  }

  try {
    const lockUntil = Date.now() + INFLIGHT_SECONDS * 1000;
    await env.COOLDOWN_KV.put(INFLIGHT_KEY, String(lockUntil), {
      expirationTtl: KV_MIN_TTL_SECONDS,
    });
  } catch {
    return jsonResponse({ error: 'Rate limiter unavailable, retry shortly' }, 503);
  }

  const contentsUrl = `https://api.github.com/repos/${repo}/contents/${STATE_FILE_PATH}`;
  const headers = githubHeaders(env.GITHUB_TOKEN);

  let getRes;
  try {
    getRes = await fetchImpl(`${contentsUrl}?ref=${encodeURIComponent(branch)}`, {
      method: 'GET',
      headers,
    });
  } catch {
    await releaseInflightLock(env.COOLDOWN_KV);
    return jsonResponse({ error: 'GitHub upstream network error' }, 502);
  }
  if (!getRes.ok) {
    await releaseInflightLock(env.COOLDOWN_KV);
    return jsonResponse({ error: `Failed to read ${STATE_FILE_PATH} from GitHub (${getRes.status})` }, 502);
  }

  let fileData;
  let currentState;
  try {
    fileData = await getRes.json();
    currentState = JSON.parse(base64ToUtf8(fileData.content));
  } catch {
    await releaseInflightLock(env.COOLDOWN_KV);
    return jsonResponse({ error: 'Failed to parse current site/state.json from GitHub' }, 502);
  }

  const computed = computeNextState(currentState, payload);
  if (!computed.ok) {
    if (computed.status === 400) {
      await writeCachedState(cacheStorage, stateCacheKey, currentState);
    }
    await releaseInflightLock(env.COOLDOWN_KV);
    return jsonResponse({ error: computed.error }, computed.status);
  }

  const encoded = utf8ToBase64(JSON.stringify(computed.nextState, null, 2) + '\n');
  let putRes;
  try {
    putRes = await fetchImpl(contentsUrl, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: computed.commitMessage,
        content: encoded,
        sha: fileData.sha,
        branch,
      }),
    });
  } catch {
    await releaseInflightLock(env.COOLDOWN_KV);
    return jsonResponse({ error: 'GitHub commit network error' }, 502);
  }

  if (putRes.status === 409) {
    await releaseInflightLock(env.COOLDOWN_KV);
    return jsonResponse(
      { error: 'Another deploy is already in progress (SHA conflict). Retry shortly.' },
      409
    );
  }
  if (!putRes.ok) {
    await releaseInflightLock(env.COOLDOWN_KV);
    return jsonResponse({ error: `GitHub commit failed (${putRes.status})` }, 502);
  }

  let putData = {};
  try {
    putData = await putRes.json();
  } catch {
    putData = {};
  }

  await writeCachedState(cacheStorage, stateCacheKey, computed.nextState);
  await releaseInflightLock(env.COOLDOWN_KV);

  try {
    const cooldownUntil = Date.now() + COOLDOWN_SECONDS * 1000;
    await env.COOLDOWN_KV.put(COOLDOWN_KEY, String(cooldownUntil), {
      expirationTtl: COOLDOWN_SECONDS,
    });
    if (cacheStorage && typeof cacheStorage.delete === 'function') {
      await cacheStorage.delete(new Request(EDGE_COOLDOWN_CACHE_URL, { method: 'GET' })).catch(() => {});
    }
  } catch {
    // Commit already succeeded; do not turn a post-commit KV error into 500.
  }

  return jsonResponse(
    {
      ok: true,
      commit_sha: putData.commit?.sha || '',
      commit_url: putData.commit?.html_url || '',
      state: computed.nextState,
      cooldown_seconds: COOLDOWN_SECONDS,
    },
    202
  );
}

export async function onRequestPost(context) {
  return handleDeploy(context.request, context.env);
}
