export const ALLOWED_THEMES = ['paper', 'nord', 'gruvbox', 'terminal'];
export const ALLOWED_ACTIONS = ['deploy', 'rollback'];
export const COOLDOWN_SECONDS = 90;
export const COOLDOWN_KEY = 'cooldown_until';
export const INFLIGHT_SECONDS = 15;
export const INFLIGHT_KEY = 'deploy_inflight_until';
export const KV_MIN_TTL_SECONDS = 60;
export const MAX_DEPLOY_BODY_BYTES = 1024;
export const STATE_FILE_PATH = 'site/state.json';
export const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const API_SECURITY_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

export function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...API_SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

export function resolveGithubRepo(rawRepo) {
  const repo = rawRepo === undefined || rawRepo === null || rawRepo === '' ? 'Dusyachkin/site' : String(rawRepo).trim();
  if (!GITHUB_REPO_RE.test(repo)) {
    return { ok: false, repo: '' };
  }
  const parts = repo.split('/');
  if (parts.length !== 2 || parts.some((p) => p === '.' || p === '..')) {
    return { ok: false, repo: '' };
  }
  return { ok: true, repo };
}

export function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToUtf8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function githubHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'evtushenko-gitops-lab',
  };
}

export async function getRemainingSecondsForKey(kv, key, nowMs = Date.now()) {
  if (!kv || typeof kv.get !== 'function') return 0;
  const raw = await kv.get(key);
  if (!raw) return 0;
  const untilMs = Number(raw);
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) return 0;
  return Math.ceil((untilMs - nowMs) / 1000);
}

export async function getCooldownRemaining(kv, nowMs = Date.now()) {
  return getRemainingSecondsForKey(kv, COOLDOWN_KEY, nowMs);
}

export async function getInflightRemaining(kv, nowMs = Date.now()) {
  return getRemainingSecondsForKey(kv, INFLIGHT_KEY, nowMs);
}

export function validatePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, status: 400, error: 'Invalid JSON payload' };
  }

  const action = payload.action === undefined ? 'deploy' : payload.action;
  if (typeof action !== 'string' || !ALLOWED_ACTIONS.includes(action)) {
    return { ok: false, status: 400, error: 'Invalid action' };
  }

  if (action === 'deploy') {
    if (typeof payload.theme !== 'string' || !ALLOWED_THEMES.includes(payload.theme)) {
      return { ok: false, status: 400, error: 'Invalid theme preset' };
    }
  }

  return { ok: true, status: 200, action };
}

export function computeNextState(currentState, payload, nowIso = new Date().toISOString()) {
  const check = validatePayload(payload);
  if (!check.ok) return check;

  if (!currentState || !ALLOWED_THEMES.includes(currentState.theme)) {
    return { ok: false, status: 502, error: 'Current site/state.json has invalid theme' };
  }

  const { action } = check;
  let targetTheme;

  if (action === 'rollback') {
    const prev = currentState.previous;
    if (!prev || !ALLOWED_THEMES.includes(prev.theme)) {
      return { ok: false, status: 400, error: 'No valid previous theme available for rollback' };
    }
    targetTheme = prev.theme;
  } else {
    targetTheme = payload.theme;
  }

  if (currentState.theme === targetTheme) {
    return { ok: false, status: 400, error: 'Selected theme is already live (no-op)' };
  }

  const nextState = {
    theme: targetTheme,
    action,
    updated_at: nowIso,
    previous: {
      theme: currentState.theme,
    },
  };

  const commitMessage =
    action === 'rollback'
      ? `chore(gitops): rollback to theme=${targetTheme}`
      : `chore(gitops): deploy theme=${targetTheme}`;

  return { ok: true, status: 200, nextState, commitMessage };
}
