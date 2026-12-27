import { ALLOWED_THEMES, API_SECURITY_HEADERS } from './api/shared.js';

const INNER_WIDTH = 72;
const CLI_UA_RE = /^(curl|httpie)\//i;
const SAFE_SHA_RE = /^[A-Za-z0-9]{1,12}$/;
const SAFE_FULL_SHA_RE = /^[A-Za-z0-9]{7,64}$/;

const RST = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';

const THEME_ANSI = Object.freeze({
  gruvbox: '\x1b[33m',
  paper: '\x1b[34m',
  nord: '\x1b[36m',
  terminal: '\x1b[32m',
});

function padRight(text, width) {
  const str = String(text);
  return str.length >= width ? str.slice(0, width) : str + ' '.repeat(width - str.length);
}

function boxRow(styledContent, visibleLength, borderColor) {
  const pad = ' '.repeat(Math.max(0, INNER_WIDTH - visibleLength));
  return `${borderColor}│${RST}${styledContent}${pad}${borderColor}│${RST}`;
}

function kvRow(label, styledValue, visibleValueLength, borderColor) {
  const keyCol = padRight(` ${label}`, 11);
  return boxRow(`${DIM}${keyCol}${RST}${styledValue}`, 11 + visibleValueLength, borderColor);
}

function extractSafeBuildMeta(data) {
  const rawTheme = data?.state?.theme;
  const theme = ALLOWED_THEMES.includes(rawTheme) ? rawTheme : 'gruvbox';

  let shortSha = 'unknown';
  if (typeof data?.short_sha === 'string' && SAFE_SHA_RE.test(data.short_sha)) {
    shortSha = data.short_sha;
  } else if (typeof data?.commit_sha === 'string' && SAFE_FULL_SHA_RE.test(data.commit_sha)) {
    shortSha = data.commit_sha.slice(0, 7);
  }

  const rawBytes = data?.homepage_gzip_bytes;
  const gzipKb =
    typeof rawBytes === 'number' && Number.isFinite(rawBytes) && rawBytes > 0
      ? `${(rawBytes / 1024).toFixed(1)} KB`
      : '-- KB';

  return { theme, shortSha, gzipKb };
}

async function loadBuildMeta(request, env) {
  if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
    try {
      const assetReq = new Request(new URL('/build-info.json', request.url), { method: 'GET' });
      const res = await env.ASSETS.fetch(assetReq);
      if (res && res.ok) {
        const parsed = await res.json();
        return extractSafeBuildMeta(parsed);
      }
    } catch {
      // Fall back to safe static defaults below.
    }
  }
  return extractSafeBuildMeta(null);
}

function withVaryUserAgent(upstream) {
  if (!upstream || !upstream.headers) return upstream;
  const existingVary = upstream.headers.get('Vary') || '';
  const tokens = existingVary
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.includes('user-agent')) {
    return upstream;
  }
  const cloned = new Response(upstream.body, upstream);
  cloned.headers.set('Vary', existingVary ? `${existingVary}, User-Agent` : 'User-Agent');
  return cloned;
}

export function renderAnsiCard(meta) {
  const safe = extractSafeBuildMeta({
    short_sha: meta?.shortSha,
    homepage_gzip_bytes: null,
    state: { theme: meta?.theme },
  });
  const theme = ALLOWED_THEMES.includes(meta?.theme) ? meta.theme : safe.theme;
  const shortSha =
    typeof meta?.shortSha === 'string' && SAFE_SHA_RE.test(meta.shortSha) ? meta.shortSha : 'unknown';
  const gzipKb =
    typeof meta?.gzipKb === 'string' && /^(\d+\.\d+|--)\sKB$/.test(meta.gzipKb) ? meta.gzipKb : '-- KB';

  const acc = THEME_ANSI[theme] || THEME_ANSI.gruvbox;
  const rule = '─'.repeat(INNER_WIDTH);

  const h1Vis = ' IVAN EVTUSHENKO · DevOps / Platform Engineer';
  const h1Styled = ` ${BOLD}IVAN EVTUSHENKO${RST}${DIM} · ${RST}${acc}DevOps / Platform Engineer${RST}`;
  const h2Vis = ' Kubernetes (HA, Cilium eBPF) · GitOps (ArgoCD, FluxCD) · Terraform';
  const h3Vis = ' Kubernetes Operators & Platform Tooling in Go, Rust, Python';

  const gitopsVis = `theme=${theme} · rev=${shortSha} · gzip=${gzipKb}`;
  const gitopsStyled = `theme=${BOLD}${theme}${RST}${DIM} · ${RST}rev=${acc}${shortSha}${RST}${DIM} · ${RST}gzip=${gzipKb}`;

  const webUrl = 'https://evtushenko.pages.dev';
  const ossUrl = 'https://github.com/Dusyachkin/cnpg-mint';
  const ossNote = ' (Go K8s DR Operator)';
  const ghUrl = 'https://github.com/Dusyachkin';
  const tgUrl = 'https://t.me/Dusyachkin';
  const tgNote = ' (@Dusyachkin)';
  const email = 'dusyachkin@gmail.com';

  const lines = [
    `${acc}┌${rule}┐${RST}`,
    boxRow(h1Styled, h1Vis.length, acc),
    boxRow(h2Vis, h2Vis.length, acc),
    boxRow(h3Vis, h3Vis.length, acc),
    `${acc}├${rule}┤${RST}`,
    kvRow('gitops', gitopsStyled, gitopsVis.length, acc),
    `${acc}├${rule}┤${RST}`,
    kvRow('web', webUrl, webUrl.length, acc),
    kvRow('oss', `${acc}${ossUrl}${RST}${DIM}${ossNote}${RST}`, ossUrl.length + ossNote.length, acc),
    kvRow('github', ghUrl, ghUrl.length, acc),
    kvRow('telegram', `${tgUrl}${DIM}${tgNote}${RST}`, tgUrl.length + tgNote.length, acc),
    kvRow('email', email, email.length, acc),
    `${acc}└${rule}┘${RST}`,
  ];

  return `${lines.join('\n')}\n`;
}

export async function onRequest(context) {
  const { request } = context;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return context.next();
  }

  if (url.pathname !== '/') {
    return context.next();
  }

  const method = (request?.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return withVaryUserAgent(await context.next());
  }

  const ua = (request.headers.get('user-agent') || '').trim();
  const wantsAnsi = CLI_UA_RE.test(ua) || url.searchParams.get('format') === 'ansi';
  if (!wantsAnsi) {
    return withVaryUserAgent(await context.next());
  }

  const meta = await loadBuildMeta(request, context.env);
  const card = renderAnsiCard(meta);

  return new Response(method === 'HEAD' ? null : card, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      ...API_SECURITY_HEADERS,
      Vary: 'User-Agent',
    },
  });
}
