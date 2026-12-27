import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { ALLOWED_THEMES } from '../functions/api/shared.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATES_DIR = path.join(ROOT, 'site', 'templates');
const INDEX_PATH = path.join(TEMPLATES_DIR, 'index.html');
const CSS_PATH = path.join(TEMPLATES_DIR, 'style.css');
const APP_JS_PATH = path.join(TEMPLATES_DIR, 'app.js');

test('index.html uses clean single-column layout, enforces strict CSP, and contains zero local theme preview controls', () => {
  const html = fs.readFileSync(INDEX_PATH, 'utf8');

  assert.match(html, /<style>\{\{CSS\}\}<\/style>/);
  assert.match(html, /<script\s+src=["']\/app\.js["']\s+defer><\/script>/);

  const scriptTags = html.match(/<script\b[^>]*>/gi) || [];
  assert.equal(scriptTags.length, 1, `Expected exactly 1 <script> tag, found ${scriptTags.length}`);
  assert.match(scriptTags[0], /\bsrc=["']\/app\.js["']/i);
  assert.doesNotMatch(html, /\s+on[a-z]+\s*=/i, 'Inline on* event handler attributes violate strict CSP');

  for (const attr of [
    'data-theme="{{THEME}}"',
    'data-prev-theme="{{PREV_THEME}}"',
    'data-sha="{{COMMIT_SHA}}"',
    'data-short-sha="{{SHORT_SHA}}"',
    'data-run="{{RUN_NUMBER}}"',
    'data-repo="{{REPO}}"',
    'data-gzip="{{GZIP_KB}}"',
  ]) {
    assert.ok(html.includes(attr), `Missing required <html> build-state attribute: ${attr}`);
  }

  assert.ok(!html.includes('data-theme-btn'), 'Top bar must not contain local theme preview buttons');
  assert.ok(!html.includes('telemetry-scope'), 'Oscilloscope canvas must not be present');
  assert.ok(!html.includes('subsys-grid'), 'Subsystem switchboard must not be present');
  assert.ok(html.includes('data-deploy-theme='), 'Console must expose Git theme deploy buttons');
  assert.ok(html.includes('id="btn-break-ui"'), 'Console must expose break-ui wireframe toggle');
});

test('templates and app.js stay English-only and avoid dynamic code evaluation', () => {
  const html = fs.readFileSync(INDEX_PATH, 'utf8');
  const css = fs.readFileSync(CSS_PATH, 'utf8');
  const js = fs.readFileSync(APP_JS_PATH, 'utf8');

  for (const [name, content] of [
    ['index.html', html],
    ['style.css', css],
    ['app.js', js],
  ]) {
    assert.doesNotMatch(content, /[\u0400-\u04FF]/, `Cyrillic character found in ${name}`);
  }

  assert.doesNotMatch(js, /\beval\s*\(|\bnew\s+Function\s*\(/, 'app.js must not use eval or new Function');
});

test('app.js syntax, API endpoints, themes, wireframe fault CSS, and DOM ID bindings match templates', () => {
  execFileSync(process.execPath, ['--check', APP_JS_PATH], { stdio: 'pipe' });

  const html = fs.readFileSync(INDEX_PATH, 'utf8');
  const css = fs.readFileSync(CSS_PATH, 'utf8');
  const js = fs.readFileSync(APP_JS_PATH, 'utf8');

  for (const theme of ALLOWED_THEMES) {
    assert.ok(css.includes(`html[data-theme="${theme}"]`), `Missing CSS theme block for ${theme}`);
  }
  assert.ok(css.includes('html[data-fault-ui="true"]'), 'Missing wireframe UI fault CSS block');

  for (const requiredToken of [
    '/api/edge',
    '/api/deploy',
    '/api/status',
    '/build-info.json',
    'data-fault-ui',
    'visibilitychange',
    'https://github.com/Dusyachkin/cnpg-mint',
  ]) {
    assert.ok(js.includes(requiredToken), `app.js missing required integration token: ${requiredToken}`);
  }

  assert.ok(!js.includes('localStorage'), 'app.js must not use localStorage for local theme overrides');

  const htmlIds = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]));
  const jsIds = [...js.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
  assert.ok(jsIds.length > 0, 'Expected getElementById lookups in app.js');
  for (const id of jsIds) {
    assert.ok(htmlIds.has(id), `app.js queries #${id}, which is absent from site/templates/index.html`);
  }
});

function createRuntimeHarness({ fetchImpl, dataset = {}, prefersReduced = false }) {
  const html = fs.readFileSync(INDEX_PATH, 'utf8');
  const js = fs.readFileSync(APP_JS_PATH, 'utf8');
  const htmlIds = [...new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]))];

  let nowMs = 1_700_000_000_000;
  let perfMs = 1000;
  let nextTimerId = 1;
  const timeouts = new Map();
  const intervals = new Map();

  function makeElement(tag = 'div', id = '') {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      id,
      type: '',
      value: '',
      href: '',
      disabled: false,
      scrollTop: 0,
      scrollHeight: 100,
      offsetWidth: 100,
      style: {},
      dataset: {},
      children: [],
      _html: '',
      _text: '',
      get className() {
        return [...classes].join(' ');
      },
      set className(val) {
        classes.clear();
        String(val || '')
          .split(/\s+/)
          .filter(Boolean)
          .forEach((c) => classes.add(c));
      },
      get innerHTML() {
        if (this.children.length > 0) {
          return this.children.map((c) => c.innerHTML || c.textContent || '').join('\n');
        }
        return this._html;
      },
      set innerHTML(val) {
        this.children = [];
        this._html = String(val);
        this._text = String(val)
          .replace(/<[^>]*>/g, '')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&nbsp;/g, ' ');
      },
      get textContent() {
        if (this.children.length > 0) {
          return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('\n');
        }
        return this._text;
      },
      set textContent(val) {
        this.children = [];
        this._html = '';
        this._text = String(val);
      },
      classList: {
        add(...names) {
          names.forEach((n) => classes.add(n));
        },
        remove(...names) {
          names.forEach((n) => classes.delete(n));
        },
        toggle(name, force) {
          const next = force === undefined ? !classes.has(name) : Boolean(force);
          if (next) classes.add(name);
          else classes.delete(name);
          return next;
        },
        contains(name) {
          return classes.has(name);
        },
      },
      setAttribute(k, v) {
        const strVal = String(v);
        attrs.set(k, strVal);
        if (k === 'href') el.href = strVal;
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      appendChild(child) {
        if (child && typeof child === 'object') child.parentElement = el;
        this.children.push(child);
        return child;
      },
      addEventListener(evt, fn) {
        if (!listeners.has(evt)) listeners.set(evt, []);
        listeners.get(evt).push(fn);
      },
      dispatch(evt, eventObj = {}) {
        const fns = listeners.get(evt) || [];
        for (const fn of fns) {
          fn({
            preventDefault() {},
            target: el,
            ...eventObj,
          });
        }
      },
      focus() {},
      scrollIntoView() {},
      closest() {
        return null;
      },
    };
    return el;
  }

  const elements = new Map();
  for (const id of htmlIds) {
    elements.set(id, makeElement('div', id));
  }

  const deployThemeBtns = ALLOWED_THEMES.map((t) => {
    const b = makeElement('button');
    b.setAttribute('data-deploy-theme', t);
    return b;
  });

  const cmdBtns = ['edge', 'ping', 'curl', 'cnpg-mint', 'break-ui', 'help'].map((c) => {
    const b = makeElement('button');
    b.setAttribute('data-cmd', c);
    return b;
  });

  const selectorMap = new Map([
    ['[data-deploy-theme]', deployThemeBtns],
    ['[data-cmd]', cmdBtns],
  ]);

  const rootEl = makeElement('html');
  rootEl.dataset = {
    theme: 'gruvbox',
    prevTheme: 'nord',
    sha: '1111111111111111',
    shortSha: '1111111',
    run: '10',
    repo: 'Dusyachkin/site',
    gzip: '19.4',
    ...dataset,
  };
  rootEl.setAttribute('data-theme', rootEl.dataset.theme);

  const bodyEl = makeElement('body');
  const docListeners = new Map();

  const documentObj = {
    documentElement: rootEl,
    body: bodyEl,
    activeElement: bodyEl,
    hidden: false,
    visibilityState: 'visible',
    getElementById(id) {
      if (!elements.has(id)) {
        elements.set(id, makeElement('div', id));
      }
      return elements.get(id);
    },
    querySelectorAll(sel) {
      return selectorMap.get(sel) || [];
    },
    createElement(tag) {
      return makeElement(tag);
    },
    addEventListener(evt, fn) {
      if (!docListeners.has(evt)) docListeners.set(evt, []);
      docListeners.get(evt).push(fn);
    },
    dispatchEvent(evtName, payload = {}) {
      const fns = docListeners.get(evtName) || [];
      for (const fn of fns) {
        fn({ preventDefault() {}, ...payload });
      }
    },
  };

  function FakeDate(...args) {
    if (args.length === 0) return new Date(nowMs);
    return new Date(...args);
  }
  FakeDate.now = () => nowMs;
  FakeDate.parse = Date.parse;
  FakeDate.UTC = Date.UTC;

  const ctx = {
    window: null,
    document: documentObj,
    navigator: { clipboard: { writeText: async () => {} } },
    performance: {
      now: () => perfMs,
      getEntriesByType: () => [],
    },
    fetch: fetchImpl,
    AbortController,
    URL,
    Date: FakeDate,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Promise,
    RegExp,
    encodeURIComponent,
    setTimeout(fn, ms = 0) {
      const id = nextTimerId++;
      timeouts.set(id, { fn, dueAt: perfMs + Math.max(0, Number(ms) || 0) });
      return id;
    },
    clearTimeout(id) {
      timeouts.delete(id);
    },
    setInterval(fn, ms = 0) {
      const id = nextTimerId++;
      const step = Math.max(1, Number(ms) || 1);
      intervals.set(id, { fn, step, dueAt: perfMs + step });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
  };

  ctx.window = {
    location: { protocol: 'https:', host: 'evtushenko.pages.dev', pathname: '/', href: 'https://evtushenko.pages.dev/' },
    innerWidth: 1280,
    matchMedia: (q) => ({ matches: prefersReduced ? q.includes('reduce') : false }),
    getSelection: () => '',
  };

  async function flushMicrotasks(rounds = 6) {
    for (let i = 0; i < rounds; i++) {
      await new Promise((r) => setImmediate(r));
    }
  }

  async function advanceTime(deltaMs) {
    const target = perfMs + deltaMs;
    while (perfMs < target) {
      let nextDue = target;
      for (const t of timeouts.values()) {
        if (t.dueAt < nextDue) nextDue = t.dueAt;
      }
      for (const iv of intervals.values()) {
        if (iv.dueAt < nextDue) nextDue = iv.dueAt;
      }
      const step = Math.max(1, nextDue - perfMs);
      perfMs += step;
      nowMs += step;

      for (const [id, t] of [...timeouts.entries()]) {
        if (t.dueAt <= perfMs) {
          timeouts.delete(id);
          t.fn();
        }
      }
      for (const [id, iv] of [...intervals.entries()]) {
        if (intervals.has(id) && iv.dueAt <= perfMs) {
          iv.dueAt = perfMs + iv.step;
          iv.fn();
        }
      }
      await flushMicrotasks(2);
    }
    await flushMicrotasks(4);
  }

  vm.runInNewContext(js, ctx);

  return {
    elements,
    rootEl,
    documentObj,
    deployThemeBtns,
    timeouts,
    intervals,
    flushMicrotasks,
    advanceTime,
    async runCommand(cmd) {
      elements.get('term-input').value = cmd;
      elements.get('term-form').dispatch('submit');
      await advanceTime(120);
    },
  };
}

test('app.js enforces Git-only theme changes (no change on theme command or dry-run) and hot-swaps theme only after real Git deploy', async () => {
  let deployedOnEdge = false;
  const deployCalls = [];

  const harness = createRuntimeHarness({
    prefersReduced: true,
    fetchImpl: async (url, opts = {}) => {
      const s = String(url);
      if (s.startsWith('/api/edge')) {
        return new Response(
          JSON.stringify({
            ok: true,
            mode: 'live',
            colo: 'FRA',
            country: 'DE',
            http_protocol: 'HTTP/3',
            tls_version: 'TLSv1.3',
            client_tcp_rtt_ms: 14,
            cooldown_remaining: 0,
            ts: '2026-12-27T08:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (s.startsWith('/build-info.json')) {
        return new Response(
          JSON.stringify({
            commit_sha: deployedOnEdge ? 'abcdef1234567890' : '1111111111111111',
            short_sha: deployedOnEdge ? 'abcdef1' : '1111111',
            repo: 'Dusyachkin/site',
            homepage_gzip_bytes: 20100,
            state: {
              theme: deployedOnEdge ? 'paper' : 'gruvbox',
              previous: { theme: deployedOnEdge ? 'gruvbox' : 'nord' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (s === '/api/deploy') {
        deployCalls.push(JSON.parse(opts.body));
        deployedOnEdge = true;
        return new Response(
          JSON.stringify({
            ok: true,
            commit_sha: 'abcdef1234567890',
            commit_url: 'https://github.com/Dusyachkin/site/commit/abcdef1234567890',
            state: { theme: 'paper', previous: { theme: 'gruvbox' } },
            cooldown_seconds: 90,
          }),
          { status: 202, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (s.startsWith('/api/status')) {
        return new Response(
          JSON.stringify({
            mode: 'live',
            cooldown_remaining: 85,
            run: {
              id: 42,
              run_number: 42,
              status: 'completed',
              conclusion: 'success',
              html_url: 'https://github.com/Dusyachkin/site/actions/runs/42',
              head_sha: 'abcdef1234567890',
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
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${s}`);
    },
  });

  await harness.flushMicrotasks();
  assert.match(harness.elements.get('rail-edge-meta').textContent, /FRA \(DE\) · HTTP\/3/);

  // 1) 'theme paper' refuses local preview and keeps data-theme on gruvbox
  await harness.runCommand('theme paper');
  assert.equal(harness.rootEl.getAttribute('data-theme'), 'gruvbox');
  assert.match(harness.elements.get('term-output').textContent, /\[git-only\]/);

  // 2) 'deploy paper --dry-run' simulates pipeline WITHOUT mutating active theme or HEAD
  await harness.runCommand('deploy paper --dry-run');
  await harness.advanceTime(1500);
  assert.equal(deployCalls.length, 0);
  assert.equal(harness.rootEl.getAttribute('data-theme'), 'gruvbox');
  assert.equal(harness.elements.get('rail-git-meta').textContent, 'git: gruvbox @ 1111111');

  // 3) Wireframe UI fault ('break-ui') toggles and holds until 'reconcile'
  await harness.runCommand('break-ui');
  assert.equal(harness.rootEl.getAttribute('data-fault-ui'), 'true');
  assert.equal(harness.elements.get('fault-banner').classList.contains('visible'), true);
  await harness.advanceTime(10_000);
  assert.equal(harness.rootEl.getAttribute('data-fault-ui'), 'true', 'Wireframe mode must hold until manual reconcile');
  await harness.runCommand('reconcile');
  assert.equal(harness.rootEl.getAttribute('data-fault-ui'), 'false');

  // 4) Real 'deploy paper' commits via /api/deploy, tails /api/status, verifies /build-info.json, and flips theme
  await harness.runCommand('deploy paper');
  await harness.advanceTime(2500);
  assert.equal(deployCalls.length, 1);
  assert.deepEqual(deployCalls[0], { action: 'deploy', theme: 'paper' });
  assert.equal(harness.rootEl.getAttribute('data-theme'), 'paper');
  assert.equal(harness.elements.get('rail-git-meta').textContent, 'git: paper @ abcdef1');
  assert.equal(harness.elements.get('rail-commit-link').href, 'https://github.com/Dusyachkin/site/commit/abcdef1234567890');
});

test('app.js pauses edge polling on visibilitychange, aligns 74-col curl card, and resists prototype lookups', async () => {
  let edgeFetches = 0;
  const harness = createRuntimeHarness({
    prefersReduced: false,
    fetchImpl: async (url) => {
      if (String(url).startsWith('/api/edge')) {
        edgeFetches++;
        return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
      }
      if (String(url).startsWith('/build-info.json')) {
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('Not Found', { status: 404 });
    },
  });

  await harness.flushMicrotasks();
  assert.equal(harness.elements.get('rail-edge-meta').textContent, 'local preview');
  assert.equal(harness.intervals.size, 1, 'Edge poll interval should run while visible');

  harness.documentObj.hidden = true;
  harness.documentObj.visibilityState = 'hidden';
  harness.documentObj.dispatchEvent('visibilitychange');
  assert.equal(harness.intervals.size, 0, 'All intervals must clear when hidden');

  const fetchesWhileHidden = edgeFetches;
  await harness.advanceTime(60_000);
  assert.equal(edgeFetches, fetchesWhileHidden, 'Zero /api/edge polls may fire while hidden');

  harness.documentObj.hidden = false;
  harness.documentObj.visibilityState = 'visible';
  harness.documentObj.dispatchEvent('visibilitychange');
  await harness.flushMicrotasks();
  assert.equal(harness.intervals.size, 1);
  assert.ok(edgeFetches > fetchesWhileHidden);

  for (const protoCmd of ['work __proto__', 'work constructor', 'work toString', 'deploy __proto__']) {
    await harness.runCommand(protoCmd);
  }
  const termText = harness.elements.get('term-output').textContent;
  assert.match(termText, /Unknown case "__proto__"/);
  assert.doesNotMatch(termText, /function toString|\[native code\]/);

  await harness.runCommand('clear');
  await harness.runCommand('curl');
  const curlOut = harness.elements.get('term-output').textContent;
  assert.match(curlOut, /gitops\s+theme=gruvbox · rev=1111111 · gzip=19\.4 KB/);
  const boxLines = curlOut.split('\n').filter((ln) => /^[┌├│└]/.test(ln));
  assert.equal(boxLines.length, 13);
  for (const ln of boxLines) {
    assert.equal(ln.length, 74, `Expected 74-col curl preview row, got ${ln.length}: ${ln}`);
  }
});

test('app.js handles 503 readonly, 409 conflict, and 429 cooldown responses cleanly and re-enables deploy buttons', async () => {
  let nextDeployResponse = () =>
    new Response(JSON.stringify({ error: 'Readonly mode', mode: 'readonly' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });

  const harness = createRuntimeHarness({
    prefersReduced: true,
    fetchImpl: async (url) => {
      const s = String(url);
      if (s === '/api/deploy') return nextDeployResponse();
      if (s.startsWith('/api/edge')) {
        return new Response(JSON.stringify({ ok: true, mode: 'live', colo: 'FRA' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  await harness.flushMicrotasks();
  const paperBtn = harness.deployThemeBtns.find((b) => b.getAttribute('data-deploy-theme') === 'paper');

  // 1) 503 readonly
  await harness.runCommand('deploy paper');
  assert.match(harness.elements.get('term-output').textContent, /\[readonly\]/);
  assert.equal(paperBtn.disabled, false);

  // 2) 409 conflict
  nextDeployResponse = () =>
    new Response(JSON.stringify({ error: 'SHA conflict' }), {
      status: 409,
      headers: { 'Content-Type': 'application/json' },
    });
  await harness.runCommand('deploy paper');
  assert.match(harness.elements.get('term-output').textContent, /\[409 conflict\]/);
  assert.equal(paperBtn.disabled, false);

  // 3) 429 cooldown
  nextDeployResponse = () =>
    new Response(JSON.stringify({ error: 'Cooldown active', retry_after: 42 }), {
      status: 429,
      headers: { 'Content-Type': 'application/json' },
    });
  await harness.runCommand('deploy paper');
  assert.match(harness.elements.get('term-output').textContent, /\[429 cooldown\]/);
  assert.equal(paperBtn.disabled, false);
});
