import test from 'node:test';
import assert from 'node:assert/strict';

import { handleDeploy } from '../functions/api/deploy.js';
import { handleStatus } from '../functions/api/status.js';

function makeKV(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value, opts) {
      store.set(key, String(value));
      this.lastPut = { key, value: String(value), opts };
    },
  };
}

function encodeBase64(obj) {
  return Buffer.from(JSON.stringify(obj, null, 2), 'utf8').toString('base64');
}

function makeRequest(url, method = 'POST', body = null) {
  const init = { method, headers: {} };
  if (body !== null) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return new Request(url, init);
}

const SAMPLE_STATE = {
  theme: 'nord',
  status: 'stack',
  action: 'deploy',
  updated_at: '2026-11-30T11:30:00Z',
  previous: { theme: 'paper', status: 'stack' },
};

test('rejects invalid theme or status with 400', async () => {
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };
  const res = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'neon', status: 'stack' }),
    env,
    async () => { throw new Error('fetch should not be called'); }
  );
  assert.equal(res.status, 400);
});

test('rejects no-op deploy and no-op rollback with 400 without setting cooldown', async () => {
  const kv = makeKV();
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: kv };
  const stubFetch = async (url, opts = {}) => {
    assert.equal(opts.method || 'GET', 'GET');
    return new Response(
      JSON.stringify({ sha: 'blob123', content: encodeBase64(SAMPLE_STATE) }),
      { status: 200 }
    );
  };

  const res = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'nord', status: 'stack' }),
    env,
    stubFetch
  );
  assert.equal(res.status, 400);
  assert.equal(kv.lastPut, undefined);

  const samePrevState = { ...SAMPLE_STATE, previous: { theme: 'nord', status: 'stack' } };
  const resRb = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'rollback' }),
    env,
    async () => new Response(JSON.stringify({ sha: 'blob123', content: encodeBase64(samePrevState) }), { status: 200 })
  );
  assert.equal(resRb.status, 400);
  assert.equal(kv.lastPut, undefined);
});

test('returns 429 with retry_after when cooldown KV is active', async () => {
  const futureMs = Date.now() + 45_000;
  const kv = makeKV({ cooldown_until: String(futureMs) });
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: kv };

  const res = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'gruvbox', status: 'talos' }),
    env,
    async () => { throw new Error('fetch should not be called during cooldown'); }
  );
  assert.equal(res.status, 429);
  const body = await res.json();
  assert.ok(body.retry_after > 0 && body.retry_after <= 46);
});

test('commits updated state.json on valid deploy and sets 90s KV cooldown', async () => {
  const kv = makeKV();
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: kv };
  let capturedPut = null;

  const stubFetch = async (url, opts = {}) => {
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
});

test('swaps current and previous on rollback without touching other files', async () => {
  const kv = makeKV();
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: kv };
  let committedState = null;

  const stubFetch = async (url, opts = {}) => {
    if ((opts.method || 'GET') === 'GET') {
      return new Response(JSON.stringify({ sha: 'blob222', content: encodeBase64(SAMPLE_STATE) }), { status: 200 });
    }
    const putBody = JSON.parse(opts.body);
    committedState = JSON.parse(Buffer.from(putBody.content, 'base64').toString('utf8'));
    return new Response(
      JSON.stringify({ commit: { sha: 'cafebabe11112222', html_url: 'https://github.com/Dusyachkin/site/commit/cafebabe11112222' } }),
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

test('maps GitHub 409 SHA conflict to HTTP 409 cleanly', async () => {
  const kv = makeKV();
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: kv };
  const stubFetch = async (url, opts = {}) => {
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
  const body = await res.json();
  assert.match(body.error, /in progress|conflict/i);
});

test('returns graceful readonly 503 on deploy and 200 readonly on status when GITHUB_TOKEN missing', async () => {
  const resDeploy = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'paper', status: 'stack' }),
    {},
    async () => { throw new Error('should not fetch'); }
  );
  assert.equal(resDeploy.status, 503);
  const depBody = await resDeploy.json();
  assert.equal(depBody.mode, 'readonly');

  const resStatus = await handleStatus(
    new Request('https://example.test/api/status', { method: 'GET' }),
    {},
    async () => { throw new Error('should not fetch'); }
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

test('returns JSON 502 instead of throwing when GitHub fetch rejects in deploy or status', async () => {
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };
  const failingFetch = async () => {
    throw new Error('upstream DNS timeout');
  };

  const resDeploy = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'gruvbox', status: 'talos' }),
    env,
    failingFetch
  );
  assert.equal(resDeploy.status, 502);
  const depBody = await resDeploy.json();
  assert.match(depBody.error, /github|network|upstream/i);

  const resStatus = await handleStatus(
    new Request('https://example.test/api/status', { method: 'GET' }),
    env,
    failingFetch
  );
  assert.equal(resStatus.status, 502);
  const stBody = await resStatus.json();
  assert.equal(stBody.mode, 'live');
  assert.match(stBody.error, /github|network|upstream/i);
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

  const badPutJsonDeploy = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'paper', status: 'tools' }),
    env,
    async (url, opts = {}) => {
      if ((opts.method || 'GET') === 'GET') {
        return new Response(JSON.stringify({ sha: 'blob999', content: encodeBase64(SAMPLE_STATE) }), { status: 200 });
      }
      return new Response('not-json', { status: 200 });
    }
  );
  assert.equal(badPutJsonDeploy.status, 202);
  assert.equal(kv.lastPut.key, 'cooldown_until');
});

test('rejects unknown action values with 400', async () => {
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };
  const res = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'destroy', theme: 'paper', status: 'stack' }),
    env,
    async () => { throw new Error('should not fetch'); }
  );
  assert.equal(res.status, 400);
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
  const cacheMap = new Map();
  const mockCache = {
    async match(key) {
      const hit = cacheMap.get(key.url || String(key));
      return hit ? hit.clone() : undefined;
    },
    async put(key, response) {
      cacheMap.set(key.url || String(key), response.clone());
    },
  };
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };
  const stubFetch = async (url) => {
    fetchCalls++;
    if (url.includes('/actions/workflows/deploy.yml/runs?')) {
      return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const req1 = new Request('https://example.test/api/status?sha=aaa111', { method: 'GET' });
  const req2 = new Request('https://example.test/api/status?sha=aaa111', { method: 'GET' });
  const r1 = await handleStatus(req1, env, stubFetch, mockCache);
  const r2 = await handleStatus(req2, env, stubFetch, mockCache);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(fetchCalls, 1);
});

test('prevents /api/status cache busting via arbitrary query params and skips KV reads on cache hit', async () => {
  let fetchCalls = 0;
  let kvReads = 0;
  const cacheMap = new Map();
  const mockCache = {
    async match(key) {
      const hit = cacheMap.get(key.url || String(key));
      return hit ? hit.clone() : undefined;
    },
    async put(key, response) {
      cacheMap.set(key.url || String(key), response.clone());
    },
  };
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
              id: 101,
              run_number: 5,
              status: 'completed',
              conclusion: 'success',
              html_url: 'https://github.com/Dusyachkin/site/actions/runs/101',
              head_sha: 'aaa111',
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/actions/runs/101/jobs')) {
      return new Response(JSON.stringify({ jobs: [{ name: 'verify', status: 'completed', conclusion: 'success' }] }), {
        status: 200,
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const r1 = await handleStatus(new Request('https://example.test/api/status?sha=aaa111&rand=1'), env, stubFetch, mockCache);
  const r2 = await handleStatus(new Request('https://example.test/api/status?sha=aaa111&rand=2'), env, stubFetch, mockCache);
  const r3 = await handleStatus(new Request('https://example.test/api/status?sha=zzz999&rand=3'), env, stubFetch, mockCache);

  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(r3.status, 200);
  assert.equal((await r1.json()).run.head_sha, 'aaa111');
  assert.equal((await r2.json()).run.head_sha, 'aaa111');
  assert.equal((await r3.json()).run, null);
  assert.equal(fetchCalls, 2); // 1 runs + 1 jobs, reused across all 3 requests
  assert.equal(kvReads, 1);
});

test('rejects non-primitive payload fields with 400 instead of throwing TypeError', async () => {
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };
  const badPayload = { action: 'deploy', theme: { toString: null }, status: 'stack' };
  const res = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', badPayload),
    env,
    async () => { throw new Error('should not fetch'); }
  );
  assert.equal(res.status, 400);
});

test('rejects non-JSON Content-Type (415) and cross-origin requests (403) on POST /api/deploy', async () => {
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };

  const textReq = new Request('https://example.test/api/deploy', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ action: 'deploy', theme: 'paper', status: 'stack' }),
  });
  const resType = await handleDeploy(textReq, env, async () => { throw new Error('no fetch'); });
  assert.equal(resType.status, 415);

  const xOriginReq = new Request('https://example.test/api/deploy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ action: 'deploy', theme: 'paper', status: 'stack' }),
  });
  const resOrigin = await handleDeploy(xOriginReq, env, async () => { throw new Error('no fetch'); });
  assert.equal(resOrigin.status, 403);

  const crossSiteReq = new Request('https://example.test/api/deploy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
    body: JSON.stringify({ action: 'deploy', theme: 'paper', status: 'stack' }),
  });
  const resFetchSite = await handleDeploy(crossSiteReq, env, async () => { throw new Error('no fetch'); });
  assert.equal(resFetchSite.status, 403);
});

test('handles KV read/write errors gracefully without crashing with 500', async () => {
  const brokenGetKv = {
    async get() { throw new Error('KV quota exceeded'); },
    async put() {},
  };
  const envBrokenGet = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: brokenGetKv };
  const resDeploy503 = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'paper', status: 'stack' }),
    envBrokenGet,
    async () => { throw new Error('no fetch'); }
  );
  assert.equal(resDeploy503.status, 503);

  const resStatus200 = await handleStatus(
    new Request('https://example.test/api/status'),
    envBrokenGet,
    async () => new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 })
  );
  assert.equal(resStatus200.status, 200);

  const brokenPutKv = {
    async get() { return null; },
    async put() { throw new Error('KV write quota exceeded'); },
  };
  const envBrokenPut = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: brokenPutKv };
  const resDeploy202 = await handleDeploy(
    makeRequest('https://example.test/api/deploy', 'POST', { action: 'deploy', theme: 'paper', status: 'tools' }),
    envBrokenPut,
    async (url, opts = {}) => {
      if ((opts.method || 'GET') === 'GET') {
        return new Response(JSON.stringify({ sha: 'b1', content: encodeBase64(SAMPLE_STATE) }), { status: 200 });
      }
      return new Response(JSON.stringify({ commit: { sha: 'abc1234', html_url: 'https://github.com/Dusyachkin/site/commit/abc1234' } }), { status: 200 });
    }
  );
  assert.equal(resDeploy202.status, 202);
});

test('returns no-store to clients and includes jobs for non-latest target sha', async () => {
  const env = { GITHUB_TOKEN: 'tok', GITHUB_REPO: 'Dusyachkin/site', COOLDOWN_KV: makeKV() };
  const stubFetch = async (url) => {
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
              head_sha: 'newer222',
            },
            {
              id: 201,
              run_number: 19,
              status: 'completed',
              conclusion: 'success',
              html_url: 'https://github.com/Dusyachkin/site/actions/runs/201',
              head_sha: 'older111',
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/actions/runs/202/jobs')) {
      return new Response(JSON.stringify({ jobs: [{ name: 'verify', status: 'in_progress', conclusion: null }] }), { status: 200 });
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

  const res = await handleStatus(new Request('https://example.test/api/status?sha=older111'), env, stubFetch);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.equal(body.run.id, 201);
  assert.equal(body.run.jobs.length, 1);
  assert.equal(body.run.jobs[0].conclusion, 'success');
  assert.equal(body.run.jobs[0].steps.length, 4);
});



