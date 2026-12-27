import test from 'node:test';
import assert from 'node:assert/strict';

import { handleDeploy } from '../functions/api/deploy.js';
import { handleEdge, onRequestGet as onEdgeGet } from '../functions/api/edge.js';
import { ALLOWED_THEMES, COOLDOWN_KEY, INFLIGHT_KEY } from '../functions/api/shared.js';
import { handleStatus } from '../functions/api/status.js';
import { onRequest as onMiddlewareRequest } from '../functions/_middleware.js';

function makeKV(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value, opts) {
      store.set(key, String(value));
      this.lastPut = { key, value: String(value), opts };
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function makeCache() {
  const map = new Map();
  return {
    async match(key) {
      const hit = map.get(key.url || String(key));
      return hit ? hit.clone() : undefined;
    },
    async put(key, response) {
      map.set(key.url || String(key), response.clone());
    },
    async delete(key) {
      return map.delete(key.url || String(key));
    },
  };
}

function encodeBase64(obj) {
  return Buffer.from(JSON.stringify(obj, null, 2), 'utf8').toString('base64');
}

function makeRequest(url, method = 'POST', body = null, extraHeaders = {}) {
  const init = { method, headers: { ...extraHeaders } };
  if (body !== null) {
    if (!init.headers['Content-Type'] && !init.headers['content-type']) {
      init.headers['Content-Type'] = 'application/json';
    }
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return new Request(url, init);
}

const SAMPLE_STATE = {
  theme: 'nord',
  action: 'deploy',
  updated_at: '2026-12-27T07:55:00Z',
  previous: { theme: 'paper' },
};

test('rejects invalid theme with 400', async () => {
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };
  const res = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'neon' }),
    env,
    async () => {
      throw new Error('fetch should not be called');
    }
  );
  assert.equal(res.status, 400);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
});

test('rejects no-op deploy and no-op rollback with 400, caches state against no-op floods, and releases inflight lock', async () => {
  const kv = makeKV();
  const cache = makeCache();
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: kv };
  let githubGets = 0;
  const stubFetch = async (_url, opts = {}) => {
    assert.equal(opts.method || 'GET', 'GET');
    githubGets++;
    return new Response(
      JSON.stringify({ sha: 'blob123', content: encodeBase64(SAMPLE_STATE) }),
      { status: 200 }
    );
  };

  const res1 = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'nord' }),
    env,
    stubFetch,
    cache
  );
  assert.equal(res1.status, 400);
  assert.equal(githubGets, 1);
  assert.equal(await kv.get(COOLDOWN_KEY), null);
  assert.equal(await kv.get(INFLIGHT_KEY), null);

  // Repeated no-op flood hits cacheStorage and never touches GitHub API or KV again
  const res2 = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'nord' }),
    env,
    stubFetch,
    cache
  );
  assert.equal(res2.status, 400);
  assert.equal(githubGets, 1);
  assert.equal(await kv.get(COOLDOWN_KEY), null);
  assert.equal(await kv.get(INFLIGHT_KEY), null);

  const samePrevState = { ...SAMPLE_STATE, previous: { theme: 'nord' } };
  const resRb = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'rollback' }),
    env,
    async () => new Response(JSON.stringify({ sha: 'blob123', content: encodeBase64(samePrevState) }), { status: 200 })
  );
  assert.equal(resRb.status, 400);
  assert.equal(await kv.get(COOLDOWN_KEY), null);
  assert.equal(await kv.get(INFLIGHT_KEY), null);
});

test('returns 429 with retry_after when cooldown KV is active before reading request body', async () => {
  const futureMs = Date.now() + 45_000;
  const kv = makeKV({ cooldown_until: String(futureMs) });
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: kv };

  let bodyPulled = false;
  const stream = new ReadableStream(
    {
      pull() {
        bodyPulled = true;
        throw new Error('body stream should not be read while cooldown is active');
      },
    },
    { highWaterMark: 0 }
  );
  const req = new Request('https://example.test/api/deploy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: stream,
    duplex: 'half',
  });

  const res = await handleDeploy(
    req,
    env,
    async () => {
      throw new Error('fetch should not be called during cooldown');
    }
  );
  assert.equal(res.status, 429);
  assert.equal(bodyPulled, false);
  const body = await res.json();
  assert.ok(body.retry_after > 0 && body.retry_after <= 46);
});

test('rejects oversized POST /api/deploy payloads (>1024 bytes) with 413 for both Content-Length and chunked streams', async () => {
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };
  const hugeJson = JSON.stringify({ action: 'deploy', theme: 'nord', status: 'stack', pad: 'x'.repeat(2048) });

  const resDeclared = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', hugeJson, { 'Content-Length': String(hugeJson.length) }),
    env,
    async () => {
      throw new Error('fetch must not run');
    }
  );
  assert.equal(resDeclared.status, 413);

  // Streamed chunked body without Content-Length header
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('{"action":"deploy","pad":"'));
      controller.enqueue(encoder.encode('a'.repeat(1200)));
      controller.enqueue(encoder.encode('"}'));
      controller.close();
    },
  });
  const chunkedReq = new Request('https://example.test/api/deploy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: stream,
    duplex: 'half',
  });
  const resChunked = await handleDeploy(chunkedReq, env, async () => {
    throw new Error('fetch must not run');
  });
  assert.equal(resChunked.status, 413);
});

test('fails closed with 503 when COOLDOWN_KV is missing and blocks concurrent requests via 15s inflight KV lock', async () => {
  const resMissingKv = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'paper', status: 'stack' }),
    { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site' },
    async () => {
      throw new Error('must fail closed when COOLDOWN_KV is unbound');
    }
  );
  assert.equal(resMissingKv.status, 503);

  const activeInflightKv = makeKV({ [INFLIGHT_KEY]: String(Date.now() + 12_000) });
  const resInflight = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'paper', status: 'stack' }),
    { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: activeInflightKv },
    async () => {
      throw new Error('must not call GitHub while another deploy is in flight');
    }
  );
  assert.equal(resInflight.status, 409);
});

test('commits updated state.json on valid deploy and sets 90s KV cooldown', async () => {
  const kv = makeKV();
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: kv };
  let capturedPut = null;

  const stubFetch = async (_url, opts = {}) => {
    if ((opts.method || 'GET') === 'GET') {
      return new Response(JSON.stringify({ sha: 'blob111', content: encodeBase64(SAMPLE_STATE) }), { status: 200 });
    }
    capturedPut = JSON.parse(opts.body);
    return new Response(
      JSON.stringify({
        commit: {
          sha: 'deadbeef12345678',
          html_url: 'https://github.com/Dusyachkin/site/commit/deadbeef12345678',
        },
      }),
      { status: 200 }
    );
  };

  const res = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'terminal', status: 'gitops' }),
    env,
    stubFetch
  );
  assert.equal(res.status, 202);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.commit_sha, 'deadbeef12345678');
  assert.equal(body.state.theme, 'terminal');
  assert.equal(body.state.previous.theme, 'nord');
  assert.equal(capturedPut.sha, 'blob111');
  assert.equal(kv.lastPut.key, 'cooldown_until');
  assert.equal(kv.lastPut.opts.expirationTtl, 90);
  assert.equal(await kv.get(INFLIGHT_KEY), null);
});

test('swaps current and previous on rollback without touching other files', async () => {
  const kv = makeKV();
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: kv };
  let committedState = null;

  const stubFetch = async (_url, opts = {}) => {
    if ((opts.method || 'GET') === 'GET') {
      return new Response(JSON.stringify({ sha: 'blob222', content: encodeBase64(SAMPLE_STATE) }), { status: 200 });
    }
    const putBody = JSON.parse(opts.body);
    committedState = JSON.parse(Buffer.from(putBody.content, 'base64').toString('utf8'));
    return new Response(
      JSON.stringify({
        commit: { sha: 'cafebabe11112222', html_url: 'https://github.com/Dusyachkin/site/commit/cafebabe11112222' },
      }),
      { status: 200 }
    );
  };

  const res = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'rollback' }),
    env,
    stubFetch
  );
  assert.equal(res.status, 202);
  assert.equal(committedState.action, 'rollback');
  assert.equal(committedState.theme, 'paper');
  assert.equal(committedState.previous.theme, 'nord');
});

test('maps GitHub 409 SHA conflict to HTTP 409 cleanly and releases inflight lock', async () => {
  const kv = makeKV();
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: kv };
  const stubFetch = async (_url, opts = {}) => {
    if ((opts.method || 'GET') === 'GET') {
      return new Response(JSON.stringify({ sha: 'stale-sha', content: encodeBase64(SAMPLE_STATE) }), { status: 200 });
    }
    return new Response(JSON.stringify({ message: 'does not match' }), { status: 409 });
  };

  const res = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'paper', status: 'tools' }),
    env,
    stubFetch
  );
  assert.equal(res.status, 409);
  assert.equal(await kv.get(INFLIGHT_KEY), null);
  const body = await res.json();
  assert.match(body.error, /in progress|conflict/i);
});

test('returns graceful readonly 503 on deploy and 200 readonly on status when GITHUB_TOKEN missing', async () => {
  const resDeploy = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'paper', status: 'stack' }),
    {},
    async () => {
      throw new Error('should not fetch');
    }
  );
  assert.equal(resDeploy.status, 503);
  const depBody = await resDeploy.json();
  assert.equal(depBody.mode, 'readonly');

  const resStatus = await handleStatus(
    new Request('https://example.test/api/status', { method: 'GET' }),
    {},
    async () => {
      throw new Error('should not fetch');
    }
  );
  assert.equal(resStatus.status, 200);
  const stBody = await resStatus.json();
  assert.equal(stBody.mode, 'readonly');
  assert.equal(stBody.run, null);
});

test('maps GitHub Actions run and job steps into status payload', async () => {
  const kv = makeKV();
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: kv };
  const stubFetch = async (url) => {
    if (url.includes('/actions/workflows/deploy.yml/runs?')) {
      return new Response(
        JSON.stringify({
          workflow_runs: [
            {
              id: 777,
              run_number: 15,
              status: 'in_progress',
              conclusion: null,
              html_url: 'https://github.com/Dusyachkin/site/actions/runs/777',
              head_sha: 'abcdef123456',
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/actions/runs/777/jobs')) {
      return new Response(
        JSON.stringify({
          jobs: [
            { name: 'verify', status: 'completed', conclusion: 'success' },
            { name: 'build', status: 'in_progress', conclusion: null },
          ],
        }),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const res = await handleStatus(
    new Request('https://example.test/api/status?sha=abcdef123456', { method: 'GET' }),
    env,
    stubFetch
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.mode, 'live');
  assert.equal(body.run.run_number, 15);
  assert.equal(body.run.jobs.length, 2);
  assert.equal(body.run.jobs[0].conclusion, 'success');
});

test('returns no-store JSON 502 without leaking raw exception messages when GitHub fetch rejects', async () => {
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };
  const failingFetch = async () => {
    throw new Error('secret-internal-proxy-hostname:8443 timeout');
  };

  const resDeploy = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'gruvbox', status: 'talos' }),
    env,
    failingFetch
  );
  assert.equal(resDeploy.status, 502);
  assert.equal(resDeploy.headers.get('cache-control'), 'no-store');
  assert.equal(resDeploy.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");
  const depBody = await resDeploy.json();
  assert.match(depBody.error, /github|network|upstream/i);
  assert.doesNotMatch(depBody.error, /secret-internal-proxy-hostname/);

  const resStatus = await handleStatus(
    new Request('https://example.test/api/status', { method: 'GET' }),
    env,
    failingFetch
  );
  assert.equal(resStatus.status, 502);
  assert.equal(resStatus.headers.get('cache-control'), 'no-store');
  assert.equal(resStatus.headers.get('x-frame-options'), 'DENY');
  const stBody = await resStatus.json();
  assert.equal(stBody.mode, 'live');
  assert.match(stBody.error, /github|network|upstream/i);
  assert.doesNotMatch(stBody.error, /secret-internal-proxy-hostname/);
});

test('handles malformed GitHub JSON response cleanly in deploy and status', async () => {
  const kv = makeKV();
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: kv };

  const badJsonStatus = await handleStatus(
    new Request('https://example.test/api/status', { method: 'GET' }),
    env,
    async () => new Response('<html>bad gateway</html>', { status: 200 })
  );
  assert.equal(badJsonStatus.status, 502);
  assert.equal(badJsonStatus.headers.get('cache-control'), 'no-store');

  const badPutJsonDeploy = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'paper', status: 'tools' }),
    env,
    async (_url, opts = {}) => {
      if ((opts.method || 'GET') === 'GET') {
        return new Response(JSON.stringify({ sha: 'blob999', content: encodeBase64(SAMPLE_STATE) }), { status: 200 });
      }
      return new Response('not-json', { status: 200 });
    }
  );
  assert.equal(badPutJsonDeploy.status, 202);
  assert.equal(kv.lastPut.key, 'cooldown_until');
});

test('rejects unknown action values with 400 and invalid ?sha= or GITHUB_REPO values cleanly', async () => {
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };
  const res = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'destroy', theme: 'paper', status: 'stack' }),
    env,
    async () => {
      throw new Error('should not fetch');
    }
  );
  assert.equal(res.status, 400);

  for (const badSha of ['zzz999', 'short', '../../etc/passwd', 'abcdef1;drop']) {
    const resBadSha = await handleStatus(
      new Request(`https://example.test/api/status?sha=${encodeURIComponent(badSha)}`, { method: 'GET' }),
      env,
      async () => {
        throw new Error('should not fetch on invalid sha');
      }
    );
    assert.equal(resBadSha.status, 400, `Expected 400 for invalid sha ${badSha}`);
  }

  const badRepoEnv = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/../evil', COOLDOWN_KV: makeKV() };
  const resBadRepoDeploy = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'paper', status: 'stack' }),
    badRepoEnv,
    async () => {
      throw new Error('should not fetch on invalid repo');
    }
  );
  assert.equal(resBadRepoDeploy.status, 502);

  const resBadRepoStatus = await handleStatus(
    new Request('https://example.test/api/status', { method: 'GET' }),
    badRepoEnv,
    async () => {
      throw new Error('should not fetch on invalid repo');
    }
  );
  assert.equal(resBadRepoStatus.status, 502);
});

test('rejects corrupted current state.json with 502 instead of propagating invalid previous', async () => {
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };
  const badCurrent = { theme: 'corrupted', status: 'stack', previous: { theme: 'paper', status: 'stack' } };
  const res = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'nord', status: 'stack' }),
    env,
    async () => new Response(JSON.stringify({ sha: 'blob1', content: encodeBase64(badCurrent) }), { status: 200 })
  );
  assert.equal(res.status, 502);
});

test('uses cacheStorage when provided for status responses', async () => {
  let fetchCalls = 0;
  const mockCache = makeCache();
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };
  const stubFetch = async (url) => {
    fetchCalls++;
    if (url.includes('/actions/workflows/deploy.yml/runs?')) {
      return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const req1 = new Request('https://example.test/api/status?sha=aaa1110', { method: 'GET' });
  const req2 = new Request('https://example.test/api/status?sha=aaa1110', { method: 'GET' });
  const r1 = await handleStatus(req1, env, stubFetch, mockCache);
  const r2 = await handleStatus(req2, env, stubFetch, mockCache);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(fetchCalls, 1);
});

test('prevents /api/status cache busting via arbitrary query params and fetches non-latest SHA jobs on demand on cache hit', async () => {
  let fetchCalls = 0;
  let kvReads = 0;
  const mockCache = makeCache();
  const kv = {
    async get() {
      kvReads++;
      return null;
    },
    async put() {},
  };
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: kv };
  const stubFetch = async (url) => {
    fetchCalls++;
    if (url.includes('/actions/workflows/deploy.yml/runs?')) {
      return new Response(
        JSON.stringify({
          workflow_runs: [
            {
              id: 202,
              run_number: 20,
              status: 'in_progress',
              conclusion: null,
              html_url: 'https://github.com/Dusyachkin/site/actions/runs/202',
              head_sha: '2222222abcdef',
            },
            {
              id: 201,
              run_number: 19,
              status: 'completed',
              conclusion: 'success',
              html_url: 'https://github.com/Dusyachkin/site/actions/runs/201',
              head_sha: '1111111abcdef',
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/actions/runs/202/jobs')) {
      return new Response(JSON.stringify({ jobs: [{ name: 'deploy', status: 'in_progress', conclusion: null }] }), {
        status: 200,
      });
    }
    if (url.includes('/actions/runs/201/jobs')) {
      return new Response(
        JSON.stringify({
          jobs: [
            {
              name: 'deploy',
              status: 'completed',
              conclusion: 'success',
              steps: [
                { name: 'Gitleaks scan', status: 'completed', conclusion: 'success' },
                { name: 'Run tests', status: 'completed', conclusion: 'success' },
                { name: 'Build static site', status: 'completed', conclusion: 'success' },
                { name: 'Deploy to Cloudflare Pages', status: 'completed', conclusion: 'success' },
              ],
            },
          ],
        }),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  // Request 1 without ?sha= populates shared 2s cache with latest run (202) jobs only
  const r1 = await handleStatus(new Request('https://example.test/api/status?rand=1'), env, stubFetch, mockCache);
  assert.equal(r1.status, 200);
  assert.equal((await r1.json()).run.id, 202);
  assert.equal(fetchCalls, 2);
  assert.equal(kvReads, 1);

  // Request 2 for older SHA hits 2s cache, fetches missing run 201 jobs on demand instead of returning jobs: []
  const r2 = await handleStatus(new Request('https://example.test/api/status?sha=1111111abcdef&rand=2'), env, stubFetch, mockCache);
  assert.equal(r2.status, 200);
  const b2 = await r2.json();
  assert.equal(b2.run.id, 201);
  assert.equal(b2.run.jobs.length, 1);
  assert.equal(b2.run.jobs[0].steps.length, 4);
  assert.equal(fetchCalls, 3);
  assert.equal(kvReads, 1);

  // Request 3 for same older SHA and Request 4 for unknown valid hex SHA incur 0 upstream fetches
  const r3 = await handleStatus(new Request('https://example.test/api/status?sha=1111111&rand=3'), env, stubFetch, mockCache);
  const r4 = await handleStatus(new Request('https://example.test/api/status?sha=fff9990&rand=4'), env, stubFetch, mockCache);
  assert.equal((await r3.json()).run.jobs.length, 1);
  assert.equal((await r4.json()).run, null);
  assert.equal(fetchCalls, 3);
  assert.equal(kvReads, 1);
});

test('rejects non-primitive payload fields with 400 instead of throwing TypeError', async () => {
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };
  const badPayload = { action: 'deploy', theme: { toString: null }, status: 'stack' };
  const res = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', badPayload),
    env,
    async () => {
      throw new Error('should not fetch');
    }
  );
  assert.equal(res.status, 400);
});

test('rejects non-JSON Content-Type (415) and non-same-origin requests (403) on POST /api/deploy', async () => {
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };

  for (const badCt of ['text/plain', 'application/jsonx', 'application/json-patch+json']) {
    const req = new Request('https://example.test/api/deploy', {
      method: 'POST',
      headers: { 'Content-Type': badCt },
      body: JSON.stringify({ action: 'deploy', theme: 'paper', status: 'stack' }),
    });
    const resType = await handleDeploy(req, env, async () => {
      throw new Error('no fetch');
    });
    assert.equal(resType.status, 415, `Expected 415 for Content-Type: ${badCt}`);
  }

  const xOriginReq = new Request('https://example.test/api/deploy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Origin: 'https://evil.example' },
    body: JSON.stringify({ action: 'deploy', theme: 'paper', status: 'stack' }),
  });
  const resOrigin = await handleDeploy(xOriginReq, env, async () => {
    throw new Error('no fetch');
  });
  assert.equal(resOrigin.status, 403);

  for (const badSite of ['cross-site', 'same-site', 'none']) {
    const reqSite = new Request('https://example.test/api/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': badSite },
      body: JSON.stringify({ action: 'deploy', theme: 'paper', status: 'stack' }),
    });
    const resFetchSite = await handleDeploy(reqSite, env, async () => {
      throw new Error('no fetch');
    });
    assert.equal(resFetchSite.status, 403, `Expected 403 for Sec-Fetch-Site: ${badSite}`);
  }
});

test('handles KV read/write errors gracefully without crashing with 500', async () => {
  const brokenGetKv = {
    async get() {
      throw new Error('KV quota exceeded');
    },
    async put() {},
  };
  const envBrokenGet = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: brokenGetKv };
  const resDeploy503 = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'paper', status: 'stack' }),
    envBrokenGet,
    async () => {
      throw new Error('no fetch');
    }
  );
  assert.equal(resDeploy503.status, 503);

  const resStatus200 = await handleStatus(
    new Request('https://example.test/api/status'),
    envBrokenGet,
    async () => new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 })
  );
  assert.equal(resStatus200.status, 200);

  let putCount = 0;
  const brokenPostCommitPutKv = {
    async get() {
      return null;
    },
    async put() {
      putCount++;
      if (putCount >= 2) {
        throw new Error('KV post-commit write quota exceeded');
      }
    },
    async delete() {},
  };
  const envBrokenPut = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: brokenPostCommitPutKv };
  const resDeploy202 = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'paper', status: 'tools' }),
    envBrokenPut,
    async (_url, opts = {}) => {
      if ((opts.method || 'GET') === 'GET') {
        return new Response(JSON.stringify({ sha: 'b1', content: encodeBase64(SAMPLE_STATE) }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ commit: { sha: 'abc1234', html_url: 'https://github.com/Dusyachkin/site/commit/abc1234' } }),
        { status: 200 }
      );
    }
  );
  assert.equal(resDeploy202.status, 202);
});

test('exports expected ALLOWED_THEMES presets', () => {
  assert.deepEqual([...ALLOWED_THEMES].sort(), ['gruvbox', 'nord', 'paper', 'terminal']);
});

test('handleEdge returns non-PII Cloudflare edge metadata, caches COOLDOWN_KV for 5s, and excludes visitor IP/location', async () => {
  const futureMs = Date.now() + 29_500;
  let kvReads = 0;
  const kv = {
    async get(key) {
      kvReads++;
      return key === COOLDOWN_KEY ? String(futureMs) : null;
    },
  };
  const edgeCache = makeCache();

  const reqFra = new Request('https://ivan.evtushenko/api/edge', {
    method: 'GET',
    headers: {
      'CF-Connecting-IP': '203.0.113.42',
      'X-Forwarded-For': '203.0.113.42, 198.51.100.7',
    },
  });
  Object.defineProperty(reqFra, 'cf', {
    value: {
      colo: 'FRA',
      country: 'DE',
      httpProtocol: 'HTTP/3',
      tlsVersion: 'TLSv1.3',
      clientTcpRtt: 18,
      city: 'Frankfurt am Main',
      postalCode: '60311',
      latitude: '50.11092',
      longitude: '8.68213',
      region: 'Hesse',
      asn: 64512,
    },
  });

  const res = await handleEdge(reqFra, { GITHUB_TOKEN: 'tok', COOLDOWN_KV: kv }, edgeCache);

  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');

  const rawText = await res.text();
  for (const pii of ['203.0.113.42', '198.51.100.7', 'Frankfurt', '60311', '50.11092', '8.68213', 'Hesse', '64512']) {
    assert.ok(!rawText.includes(pii), `PII token ${pii} must never appear in /api/edge payload`);
  }

  const body = JSON.parse(rawText);
  assert.equal(body.ok, true);
  assert.equal(body.mode, 'live');
  assert.equal(body.colo, 'FRA');
  assert.equal(body.country, 'DE');
  assert.equal(body.http_protocol, 'HTTP/3');
  assert.equal(body.tls_version, 'TLSv1.3');
  assert.equal(body.client_tcp_rtt_ms, 18);
  assert.ok(body.cooldown_remaining > 0 && body.cooldown_remaining <= 30);

  // Second visitor on same edge PoP hits 5s cooldown cache (0 extra KV reads) while keeping per-visitor request.cf
  const reqAms = new Request('https://ivan.evtushenko/api/edge', { method: 'GET' });
  Object.defineProperty(reqAms, 'cf', {
    value: { colo: 'AMS', country: 'NL', httpProtocol: 'HTTP/2', tlsVersion: 'TLSv1.3', clientTcpRtt: 9 },
  });
  const res2 = await handleEdge(reqAms, { GITHUB_TOKEN: 'tok', COOLDOWN_KV: kv }, edgeCache);
  const body2 = await res2.json();
  assert.equal(body2.colo, 'AMS');
  assert.equal(body2.country, 'NL');
  assert.ok(body2.cooldown_remaining > 0);
  assert.equal(kvReads, 1);

  const resWrapper = await onEdgeGet({ request: reqAms, env: {} });
  assert.equal(resWrapper.status, 200);
});

test('handleEdge degrades cleanly when request.cf is absent and COOLDOWN_KV throws', async () => {
  const brokenKv = {
    async get() {
      throw new Error('KV read failure');
    },
  };
  const req = new Request('https://ivan.evtushenko/api/edge', { method: 'GET' });
  const res = await handleEdge(req, { COOLDOWN_KV: brokenKv }, null);

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.mode, 'readonly');
  assert.equal(body.colo, 'EDGE');
  assert.equal(body.country, null);
  assert.equal(body.http_protocol, 'HTTP/2');
  assert.equal(body.tls_version, null);
  assert.equal(body.client_tcp_rtt_ms, null);
  assert.equal(body.cooldown_remaining, 0);
});

test('_middleware serves live ANSI card with full security headers on GET/HEAD / for curl, httpie, and ?format=ansi', async () => {
  const sampleBuildInfo = {
    commit_sha: '9a8b7c6d5e4f3a2b',
    short_sha: '9a8b7c6',
    homepage_gzip_bytes: 33178,
    state: {
      theme: 'nord',
      status: 'tools',
      action: 'deploy',
      updated_at: '2026-12-26T22:00:00Z',
      previous: { theme: 'gruvbox', status: 'gitops' },
    },
  };

  let nextCalled = false;
  const makeContext = (url, method = 'GET', ua = 'curl/8.7.1') => ({
    request: new Request(url, { method, headers: { 'User-Agent': ua } }),
    env: {
      ASSETS: {
        async fetch(assetReq) {
          assert.equal(new URL(assetReq.url).pathname, '/build-info.json');
          return new Response(JSON.stringify(sampleBuildInfo), { status: 200 });
        },
      },
    },
    async next() {
      nextCalled = true;
      return new Response('<html>browser</html>', { status: 200 });
    },
  });

  const resCurl = await onMiddlewareRequest(makeContext('https://ivan.evtushenko/'));
  assert.equal(nextCalled, false);
  assert.equal(resCurl.status, 200);
  assert.equal(resCurl.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(resCurl.headers.get('cache-control'), 'no-store');
  assert.equal(resCurl.headers.get('vary'), 'User-Agent');
  assert.equal(resCurl.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(resCurl.headers.get('x-frame-options'), 'DENY');
  assert.equal(resCurl.headers.get('cross-origin-resource-policy'), 'same-origin');

  const card = await resCurl.text();
  assert.match(card, /IVAN EVTUSHENKO/);
  assert.match(card, /DevOps \/ Platform Engineer/);
  assert.match(card, /https:\/\/evtushenko\.pages\.dev/);
  assert.match(card, /https:\/\/github\.com\/Dusyachkin\/cnpg-mint/);
  assert.match(card, /https:\/\/github\.com\/Dusyachkin/);
  assert.match(card, /https:\/\/t\.me\/Dusyachkin/);
  assert.match(card, /dusyachkin@gmail\.com/);
  assert.match(card, /nord/);
  assert.match(card, /9a8b7c6/);
  assert.match(card, /32\.4 KB/);

  const visibleLines = card
    .trimEnd()
    .split('\n')
    .map((ln) => ln.replace(/\x1b\[[0-9;]+m/g, ''));
  assert.ok(visibleLines.length >= 10);
  for (const ln of visibleLines) {
    assert.equal(ln.length, 74, `Misaligned ANSI card row (${ln.length}): ${ln}`);
  }

  const resHttpie = await onMiddlewareRequest(makeContext('https://ivan.evtushenko/', 'GET', 'HTTPie/3.2.2'));
  assert.equal(resHttpie.status, 200);

  const resQuery = await onMiddlewareRequest(
    makeContext('https://ivan.evtushenko/?format=ansi', 'GET', 'Mozilla/5.0 (X11; Linux x86_64)')
  );
  assert.equal(resQuery.status, 200);

  const resHead = await onMiddlewareRequest(makeContext('https://ivan.evtushenko/', 'HEAD', 'curl/8.7.1'));
  assert.equal(resHead.status, 200);
  assert.equal(await resHead.text(), '');
});

test('_middleware calls next() for browser requests (setting Vary: User-Agent on /), non-root paths, and non-GET/HEAD methods', async () => {
  const cases = [
    { url: 'https://ivan.evtushenko/', method: 'GET', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', expectVary: true },
    { url: 'https://ivan.evtushenko/', method: 'POST', ua: 'curl/8.7.1', expectVary: true },
    { url: 'https://ivan.evtushenko/api/edge', method: 'GET', ua: 'curl/8.7.1', expectVary: false },
    { url: 'https://ivan.evtushenko/build-info.json', method: 'GET', ua: 'curl/8.7.1', expectVary: false },
    { url: 'https://ivan.evtushenko/app.js', method: 'GET', ua: 'curl/8.7.1', expectVary: false },
  ];

  for (const c of cases) {
    let nextCalls = 0;
    const res = await onMiddlewareRequest({
      request: new Request(c.url, { method: c.method, headers: { 'User-Agent': c.ua } }),
      env: {
        ASSETS: {
          async fetch() {
            throw new Error('ASSETS.fetch should not be called when bypassing middleware');
          },
        },
      },
      async next() {
        nextCalls++;
        return new Response('passthrough', { status: 200 });
      },
    });
    assert.equal(nextCalls, 1, `Expected context.next() for ${c.method} ${c.url} (${c.ua})`);
    assert.equal(await res.text(), 'passthrough');
    if (c.expectVary) {
      assert.match(res.headers.get('vary') || '', /user-agent/i);
    }
  }
});

test('_middleware prevents terminal escape injection and falls back cleanly when build-info.json is unavailable', async () => {
  const poisonedBuildInfo = {
    commit_sha: 'abc\x1b]0;PWNED_TITLE\x07def',
    short_sha: 'bad\x1b[2J\x1b]52;c;AAAA\x07sha',
    homepage_gzip_bytes: '32000\x1b[31m',
    state: {
      theme: 'gruvbox\x1b[2J',
      status: 'gitops\x1b]0;EVIL\x07',
    },
  };

  const res = await onMiddlewareRequest({
    request: new Request('https://ivan.evtushenko/?format=ansi&inject=\x1b]0;QUERY_PWN\x07', {
      method: 'GET',
      headers: {
        'User-Agent': 'curl/8.7.1 \x1b]0;UA_PWN\x07',
        'X-Forwarded-Host': 'evil.example\x1b[2J',
      },
    }),
    env: {
      ASSETS: {
        async fetch() {
          return new Response(JSON.stringify(poisonedBuildInfo), { status: 200 });
        },
      },
    },
    async next() {
      throw new Error('should not call next()');
    },
  });

  assert.equal(res.status, 200);
  const text = await res.text();
  for (const forbidden of ['PWNED_TITLE', 'EVIL', 'QUERY_PWN', 'UA_PWN', 'evil.example', '\x07', '\x1b]', '\x1b[2J']) {
    assert.ok(!text.includes(forbidden), `Untrusted sequence ${JSON.stringify(forbidden)} leaked into ANSI output`);
  }
  const strippedSafeSgr = text.replace(/\x1b\[[0-9;]+m/g, '');
  assert.ok(!strippedSafeSgr.includes('\x1b'), 'Non-SGR escape sequence remained in ANSI output');
  assert.match(strippedSafeSgr, /theme=gruvbox · rev=unknown · gzip=-- KB/);

  const resFallback = await onMiddlewareRequest({
    request: new Request('https://ivan.evtushenko/', { method: 'GET', headers: { 'User-Agent': 'curl/8.7.1' } }),
    env: {},
    async next() {
      throw new Error('should not call next()');
    },
  });
  assert.equal(resFallback.status, 200);
  assert.match(await resFallback.text(), /IVAN EVTUSHENKO/);
});
