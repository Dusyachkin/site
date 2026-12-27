import { getCooldownRemaining, githubHeaders, jsonResponse, resolveGithubRepo } from './shared.js';

const WORKFLOW_FILE = 'deploy.yml';
const CACHE_KEY_URL = 'https://status-cache.internal/deploy-yml-runs';
const TARGET_SHA_RE = /^[0-9a-f]{7,64}$/i;

function findMatchingRun(runs, targetSha) {
  if (!Array.isArray(runs) || runs.length === 0) return null;
  if (!targetSha) return runs[0] || null;
  const needle = targetSha.toLowerCase();
  return (
    runs.find(
      (r) =>
        typeof r.head_sha === 'string' &&
        (r.head_sha.toLowerCase() === needle || r.head_sha.toLowerCase().startsWith(needle))
    ) || null
  );
}

function selectRun(snapshot, targetSha) {
  const selected = findMatchingRun(snapshot.runs, targetSha);
  if (!selected) return null;
  const jobsMap = snapshot.jobs_by_run_id || {};
  const key = String(selected.id);
  const jobs = Object.prototype.hasOwnProperty.call(jobsMap, key)
    ? jobsMap[key]
    : selected.id === snapshot.latest_run_id
      ? snapshot.latest_jobs || []
      : [];
  return {
    id: selected.id,
    run_number: selected.run_number,
    status: selected.status,
    conclusion: selected.conclusion,
    html_url: selected.html_url,
    head_sha: selected.head_sha,
    jobs,
  };
}

async function fetchRunJobs(repo, runId, headers, fetchImpl) {
  if (!Number.isInteger(runId) || runId <= 0) return [];
  try {
    const jobsRes = await fetchImpl(
      `https://api.github.com/repos/${repo}/actions/runs/${runId}/jobs`,
      { method: 'GET', headers }
    );
    if (!jobsRes.ok) return [];
    const jobsData = await jobsRes.json();
    return (jobsData.jobs || []).map((j) => ({
      name: j.name,
      status: j.status,
      conclusion: j.conclusion,
      steps: Array.isArray(j.steps)
        ? j.steps.map((s) => ({
            name: s.name,
            status: s.status,
            conclusion: s.conclusion,
          }))
        : [],
    }));
  } catch {
    return [];
  }
}

export async function handleStatus(
  request,
  env,
  fetchImpl = fetch,
  cacheStorage = typeof caches !== 'undefined' ? caches.default : null
) {
  const url = new URL(request.url);
  const rawSha = url.searchParams.get('sha');
  const targetSha = rawSha === null ? '' : rawSha.trim();
  if (targetSha !== '' && !TARGET_SHA_RE.test(targetSha)) {
    return jsonResponse({ error: 'Invalid sha query parameter' }, 400);
  }

  if (!env?.GITHUB_TOKEN) {
    let cooldownRemaining = 0;
    try {
      cooldownRemaining = await getCooldownRemaining(env?.COOLDOWN_KV);
    } catch {
      cooldownRemaining = 0;
    }
    return jsonResponse(
      { mode: 'readonly', cooldown_remaining: cooldownRemaining, run: null },
      200
    );
  }

  const repoInfo = resolveGithubRepo(env.GITHUB_REPO);
  if (!repoInfo.ok) {
    return jsonResponse(
      { mode: 'live', cooldown_remaining: 0, run: null, error: 'Invalid GITHUB_REPO configuration' },
      502
    );
  }
  const { repo } = repoInfo;
  const branch = String(env.GITHUB_BRANCH || 'main').trim() || 'main';
  const headers = githubHeaders(env.GITHUB_TOKEN);
  const cacheKey = new Request(CACHE_KEY_URL, { method: 'GET' });

  if (cacheStorage) {
    try {
      const cached = await cacheStorage.match(cacheKey);
      if (cached) {
        const snapshot = await cached.json();
        const selected = findMatchingRun(snapshot.runs, targetSha);
        const jobsMap = snapshot.jobs_by_run_id || {};

        if (selected && !Object.prototype.hasOwnProperty.call(jobsMap, String(selected.id))) {
          jobsMap[String(selected.id)] = await fetchRunJobs(repo, selected.id, headers, fetchImpl);
          snapshot.jobs_by_run_id = jobsMap;
          try {
            await cacheStorage.put(
              cacheKey,
              jsonResponse(snapshot, 200, { 'Cache-Control': 'public, max-age=2' })
            );
          } catch {
            // Non-fatal cache update error.
          }
        }

        return jsonResponse(
          {
            mode: 'live',
            cooldown_remaining: snapshot.cooldown_remaining || 0,
            run: selectRun(snapshot, targetSha),
          },
          200
        );
      }
    } catch {
      // Cache miss or parse error falls through to live fetch.
    }
  }

  let cooldownRemaining = 0;
  try {
    cooldownRemaining = await getCooldownRemaining(env.COOLDOWN_KV);
  } catch {
    cooldownRemaining = 0;
  }

  const runsParams = new URLSearchParams({ branch, per_page: '10' });
  const runsUrl = `https://api.github.com/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?${runsParams.toString()}`;

  let runsRes;
  try {
    runsRes = await fetchImpl(runsUrl, { method: 'GET', headers });
  } catch {
    return jsonResponse(
      {
        mode: 'live',
        cooldown_remaining: cooldownRemaining,
        run: null,
        error: 'GitHub upstream network error',
      },
      502
    );
  }
  if (!runsRes.ok) {
    return jsonResponse(
      { mode: 'live', cooldown_remaining: cooldownRemaining, run: null, error: `GitHub API (${runsRes.status})` },
      502
    );
  }

  let runsData;
  try {
    runsData = await runsRes.json();
  } catch {
    return jsonResponse(
      { mode: 'live', cooldown_remaining: cooldownRemaining, run: null, error: 'Malformed GitHub runs response' },
      502
    );
  }

  const runs = (Array.isArray(runsData.workflow_runs) ? runsData.workflow_runs : [])
    .slice(0, 10)
    .filter((r) => Number.isInteger(r?.id) && r.id > 0)
    .map((r) => ({
      id: r.id,
      run_number: r.run_number,
      status: r.status,
      conclusion: r.conclusion,
      html_url: r.html_url,
      head_sha: r.head_sha,
    }));

  const latest = runs[0] || null;
  const targetMatch = targetSha ? findMatchingRun(runs, targetSha) : null;
  const jobsByRunId = {};

  if (latest) {
    jobsByRunId[String(latest.id)] = await fetchRunJobs(repo, latest.id, headers, fetchImpl);
  }
  if (targetMatch && (!latest || targetMatch.id !== latest.id)) {
    jobsByRunId[String(targetMatch.id)] = await fetchRunJobs(repo, targetMatch.id, headers, fetchImpl);
  }

  const snapshot = {
    cooldown_remaining: cooldownRemaining,
    runs,
    latest_run_id: latest ? latest.id : null,
    latest_jobs: latest ? jobsByRunId[String(latest.id)] || [] : [],
    jobs_by_run_id: jobsByRunId,
  };

  if (cacheStorage) {
    try {
      await cacheStorage.put(
        cacheKey,
        jsonResponse(snapshot, 200, { 'Cache-Control': 'public, max-age=2' })
      );
    } catch {
      // Non-fatal cache write error.
    }
  }

  return jsonResponse(
    {
      mode: 'live',
      cooldown_remaining: cooldownRemaining,
      run: selectRun(snapshot, targetSha),
    },
    200
  );
}

export async function onRequestGet(context) {
  return handleStatus(context.request, context.env);
}
