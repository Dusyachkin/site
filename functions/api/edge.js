import { COOLDOWN_KEY, jsonResponse } from './shared.js';

export const EDGE_COOLDOWN_CACHE_URL = 'https://edge-cache.internal/cooldown-until';

function cleanString(value, fallback = null) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed : fallback;
}

async function getCachedCooldownRemaining(kv, cacheStorage, nowMs = Date.now()) {
  if (!kv || typeof kv.get !== 'function') return 0;

  const cacheKey = new Request(EDGE_COOLDOWN_CACHE_URL, { method: 'GET' });
  if (cacheStorage && typeof cacheStorage.match === 'function') {
    try {
      const cached = await cacheStorage.match(cacheKey);
      if (cached) {
        const data = await cached.json();
        const untilMs = Number(data?.until_ms);
        if (Number.isFinite(untilMs) && untilMs > nowMs) {
          return Math.ceil((untilMs - nowMs) / 1000);
        }
        return 0;
      }
    } catch {
      // Cache read failure falls through to KV lookup.
    }
  }

  let untilMs = 0;
  try {
    const raw = await kv.get(COOLDOWN_KEY);
    const parsed = Number(raw);
    if (raw && Number.isFinite(parsed) && parsed > 0) {
      untilMs = parsed;
    }
  } catch {
    return 0;
  }

  if (cacheStorage && typeof cacheStorage.put === 'function') {
    try {
      await cacheStorage.put(
        cacheKey,
        jsonResponse({ until_ms: untilMs }, 200, { 'Cache-Control': 'public, max-age=5' })
      );
    } catch {
      // Non-fatal cache write failure.
    }
  }

  return untilMs > nowMs ? Math.ceil((untilMs - nowMs) / 1000) : 0;
}

export async function handleEdge(
  request,
  env,
  cacheStorage = typeof caches !== 'undefined' ? caches.default : null
) {
  const cf = request && typeof request.cf === 'object' && request.cf !== null ? request.cf : {};
  const cooldownRemaining = await getCachedCooldownRemaining(env?.COOLDOWN_KV, cacheStorage);

  return jsonResponse(
    {
      ok: true,
      mode: env?.GITHUB_TOKEN ? 'live' : 'readonly',
      colo: cleanString(cf.colo, 'EDGE'),
      country: cleanString(cf.country, null),
      http_protocol: cleanString(cf.httpProtocol, 'HTTP/2'),
      tls_version: cleanString(cf.tlsVersion, null),
      client_tcp_rtt_ms:
        typeof cf.clientTcpRtt === 'number' && Number.isFinite(cf.clientTcpRtt)
          ? cf.clientTcpRtt
          : null,
      cooldown_remaining: cooldownRemaining,
      ts: new Date().toISOString(),
    },
    200
  );
}

export async function onRequestGet(context) {
  return handleEdge(context.request, context.env);
}
