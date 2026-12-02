export const ALLOWED_THEMES = ['paper', 'nord', 'gruvbox', 'terminal'];
export const ALLOWED_STATUSES = ['stack', 'talos', 'gitops', 'tools'];
export const ALLOWED_ACTIONS = ['deploy', 'rollback'];
export const COOLDOWN_SECONDS = 90;
export const COOLDOWN_KEY = 'cooldown_until';
export const STATE_FILE_PATH = 'site/state.json';

export function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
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

export async function getCooldownRemaining(kv, nowMs = Date.now()) {
  if (!kv) return 0;
  const raw = await kv.get(COOLDOWN_KEY);
  if (!raw) return 0;
  const untilMs = Number(raw);
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) return 0;
  return Math.ceil((untilMs - nowMs) / 1000);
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
    if (typeof payload.status !== 'string' || !ALLOWED_STATUSES.includes(payload.status)) {
      return { ok: false, status: 400, error: 'Invalid status preset' };
    }
  }

  return { ok: true, status: 200, action };
}

export function computeNextState(currentState, payload, nowIso = new Date().toISOString()) {
  const check = validatePayload(payload);
  if (!check.ok) return check;

  if (
    !currentState ||
    !ALLOWED_THEMES.includes(currentState.theme) ||
    !ALLOWED_STATUSES.includes(currentState.status)
  ) {
    return { ok: false, status: 502, error: 'Current site/state.json has invalid theme or status' };
  }

  const { action } = check;
  let targetTheme;
  let targetStatus;

  if (action === 'rollback') {
    const prev = currentState.previous;
    if (!prev || !ALLOWED_THEMES.includes(prev.theme) || !ALLOWED_STATUSES.includes(prev.status)) {
      return { ok: false, status: 400, error: 'No valid previous state available for rollback' };
    }
    targetTheme = prev.theme;
    targetStatus = prev.status;
  } else {
    targetTheme = payload.theme;
    targetStatus = payload.status;
  }

  if (currentState.theme === targetTheme && currentState.status === targetStatus) {
    return { ok: false, status: 400, error: 'Selected state is already live (no-op)' };
  }

  const nextState = {
    theme: targetTheme,
    status: targetStatus,
    action,
    updated_at: nowIso,
    previous: {
      theme: currentState.theme,
      status: currentState.status,
    },
  };

  const commitMessage =
    action === 'rollback'
      ? `chore(gitops): rollback to theme=${targetTheme} status=${targetStatus}`
      : `chore(gitops): deploy theme=${targetTheme} status=${targetStatus}`;

  return { ok: true, status: 200, nextState, commitMessage };
}
