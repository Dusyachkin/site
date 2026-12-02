import {
  COOLDOWN_KEY,
  COOLDOWN_SECONDS,
  STATE_FILE_PATH,
  base64ToUtf8,
  computeNextState,
  getCooldownRemaining,
  githubHeaders,
  jsonResponse,
  utf8ToBase64,
  validatePayload,
} from './shared.js';

const NO_STORE = { 'Cache-Control': 'no-store' };

function verifyOriginAndContentType(request) {
  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    return { ok: false, status: 415, error: 'Content-Type must be application/json' };
  }

  const fetchSite = (request.headers.get('sec-fetch-site') || '').toLowerCase();
  if (fetchSite === 'cross-site') {
    return { ok: false, status: 403, error: 'Cross-site requests are not allowed' };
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

export async function handleDeploy(request, env, fetchImpl = fetch) {
  if (!env?.GITHUB_TOKEN) {
    return jsonResponse(
      { error: 'Live deploy is disabled (GITHUB_TOKEN not configured)', mode: 'readonly' },
      503,
      NO_STORE
    );
  }

  const guard = verifyOriginAndContentType(request);
  if (!guard.ok) {
    return jsonResponse({ error: guard.error }, guard.status, NO_STORE);
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400, NO_STORE);
  }

  const precheck = validatePayload(payload);
  if (!precheck.ok) {
    return jsonResponse({ error: precheck.error }, precheck.status, NO_STORE);
  }

  let remaining = 0;
  try {
    remaining = await getCooldownRemaining(env.COOLDOWN_KV);
  } catch {
    return jsonResponse({ error: 'Rate limiter unavailable, retry shortly' }, 503, NO_STORE);
  }
  if (remaining > 0) {
    return jsonResponse(
      { error: `Cooldown active. Try again in ${remaining}s.`, retry_after: remaining },
      429,
      { ...NO_STORE, 'Retry-After': String(remaining) }
    );
  }

  const repo = env.GITHUB_REPO || 'Dusyachkin/site';
  const branch = env.GITHUB_BRANCH || 'main';
  const contentsUrl = `https://api.github.com/repos/${repo}/contents/${STATE_FILE_PATH}`;
  const headers = githubHeaders(env.GITHUB_TOKEN);

  let getRes;
  try {
    getRes = await fetchImpl(`${contentsUrl}?ref=${encodeURIComponent(branch)}`, {
      method: 'GET',
      headers,
    });
  } catch (err) {
    return jsonResponse({ error: `GitHub upstream network error: ${err?.message || 'fetch failed'}` }, 502, NO_STORE);
  }
  if (!getRes.ok) {
    return jsonResponse({ error: `Failed to read ${STATE_FILE_PATH} from GitHub (${getRes.status})` }, 502, NO_STORE);
  }

  let fileData;
  let currentState;
  try {
    fileData = await getRes.json();
    currentState = JSON.parse(base64ToUtf8(fileData.content));
  } catch {
    return jsonResponse({ error: 'Failed to parse current site/state.json from GitHub' }, 502, NO_STORE);
  }

  const computed = computeNextState(currentState, payload);
  if (!computed.ok) {
    return jsonResponse({ error: computed.error }, computed.status, NO_STORE);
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
  } catch (err) {
    return jsonResponse({ error: `GitHub commit network error: ${err?.message || 'fetch failed'}` }, 502, NO_STORE);
  }

  if (putRes.status === 409) {
    return jsonResponse(
      { error: 'Another deploy is already in progress (SHA conflict). Retry shortly.' },
      409,
      NO_STORE
    );
  }
  if (!putRes.ok) {
    return jsonResponse({ error: `GitHub commit failed (${putRes.status})` }, 502, NO_STORE);
  }

  let putData = {};
  try {
    putData = await putRes.json();
  } catch {
    putData = {};
  }

  if (env.COOLDOWN_KV) {
    try {
      const cooldownUntil = Date.now() + COOLDOWN_SECONDS * 1000;
      await env.COOLDOWN_KV.put(COOLDOWN_KEY, String(cooldownUntil), {
        expirationTtl: COOLDOWN_SECONDS,
      });
    } catch {
      // Commit already succeeded; do not turn a post-commit KV error into 500.
    }
  }

  return jsonResponse(
    {
      ok: true,
      commit_sha: putData.commit?.sha || '',
      commit_url: putData.commit?.html_url || '',
      state: computed.nextState,
      cooldown_seconds: COOLDOWN_SECONDS,
    },
    202,
    NO_STORE
  );
}

export async function onRequestPost(context) {
  return handleDeploy(context.request, context.env);
}
