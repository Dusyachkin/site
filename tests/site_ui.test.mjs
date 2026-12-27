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
const FRACTAL_JS_PATH = path.join(TEMPLATES_DIR, 'fractal.js');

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
  const fractalJs = fs.readFileSync(FRACTAL_JS_PATH, 'utf8');

  for (const [name, content] of [
    ['index.html', html],
    ['style.css', css],
    ['app.js', js],
    ['fractal.js', fractalJs],
  ]) {
    assert.doesNotMatch(content, /[\u0400-\u04FF]/, `Cyrillic character found in ${name}`);
  }

  assert.doesNotMatch(js, /\beval\s*\(|\bnew\s+Function\s*\(/, 'app.js must not use eval or new Function');
  assert.doesNotMatch(fractalJs, /\beval\s*\(|\bnew\s+Function\s*\(/, 'fractal.js must not use eval or new Function');
});

test('app.js and fractal.js syntax, API endpoints, themes, wireframe fault CSS, and DOM ID bindings match templates', () => {
  execFileSync(process.execPath, ['--check', APP_JS_PATH], { stdio: 'pipe' });
  execFileSync(process.execPath, ['--check', FRACTAL_JS_PATH], { stdio: 'pipe' });

  const html = fs.readFileSync(INDEX_PATH, 'utf8');
  const css = fs.readFileSync(CSS_PATH, 'utf8');
  const js = fs.readFileSync(APP_JS_PATH, 'utf8');
  const fractalJs = fs.readFileSync(FRACTAL_JS_PATH, 'utf8');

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
  assert.ok(!fractalJs.includes('localStorage'), 'fractal.js must not use localStorage');

  const htmlIds = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]));
  const jsIds = [
    ...[...js.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]),
    ...[...fractalJs.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]),
  ];
  assert.ok(jsIds.length > 0, 'Expected getElementById lookups in scripts');
  for (const id of jsIds) {
    assert.ok(htmlIds.has(id), `script queries #${id}, which is absent from site/templates/index.html`);
  }
});

function createRuntimeHarness({ fetchImpl, dataset = {}, prefersReduced = false }) {
  const html = fs.readFileSync(INDEX_PATH, 'utf8');
  const js = fs.readFileSync(APP_JS_PATH, 'utf8');
  const fractalJs = fs.readFileSync(FRACTAL_JS_PATH, 'utf8');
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
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) this.children.splice(idx, 1);
        if (child && typeof child === 'object') child.parentElement = null;
        return child;
      },
      replaceChild(nextChild, oldChild) {
        const idx = this.children.indexOf(oldChild);
        if (idx !== -1) this.children[idx] = nextChild;
        else this.children.push(nextChild);
        if (oldChild && typeof oldChild === 'object') oldChild.parentElement = null;
        if (nextChild && typeof nextChild === 'object') nextChild.parentElement = el;
        return oldChild;
      },
      addEventListener(evt, fn) {
        if (!listeners.has(evt)) listeners.set(evt, []);
        listeners.get(evt).push(fn);
      },
      dispatch(evt, eventObj = {}) {
        const fns = listeners.get(evt) || [];
        const ev = {
          defaultPrevented: false,
          preventDefault() {
            this.defaultPrevented = true;
          },
          target: el,
          ...eventObj,
        };
        for (const fn of fns) {
          fn(ev);
        }
        return ev;
      },
      focus() {
        documentObj.activeElement = el;
      },
      blur() {
        if (documentObj.activeElement === el) documentObj.activeElement = bodyEl;
      },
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

  const cmdBtns = ['edge', 'ping', 'curl', 'cnpg-mint', 'break-ui', 'fractal', 'help'].map((c) => {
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

  let failNextFractalScript = false;
  const bodyEl = makeElement('body');
  const origBodyAppend = bodyEl.appendChild.bind(bodyEl);
  bodyEl.appendChild = (child) => {
    origBodyAppend(child);
    if (child && child.tagName === 'SCRIPT' && child.src === '/fractal.js') {
      if (failNextFractalScript) {
        failNextFractalScript = false;
        child.dispatch('error');
      } else {
        vm.runInNewContext(fractalJs, ctx);
        child.dispatch('load');
      }
    }
    return child;
  };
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
      const ev = {
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...payload,
      };
      for (const fn of fns) {
        fn(ev);
      }
      return ev;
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

  let nextRafId = 1;
  const rafQueue = new Map();

  ctx.window = {
    location: { protocol: 'https:', host: 'evtushenko.pages.dev', pathname: '/', href: 'https://evtushenko.pages.dev/' },
    innerWidth: 960,
    innerHeight: 540,
    devicePixelRatio: 1,
    matchMedia: (q) => ({ matches: prefersReduced ? q.includes('reduce') : false }),
    getSelection: () => '',
    requestAnimationFrame(cb) {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      rafQueue.delete(id);
    },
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
    rafQueue,
    setFailNextFractalScript(val) {
      failNextFractalScript = Boolean(val);
    },
    stepRaf(ts) {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) {
        cb(ts);
      }
    },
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

test('fractal viewport handles WebGL 1.0, locked-canvas 2D fallback, focus isolation, modifier shortcuts, and visibility pause', async () => {
  const html = fs.readFileSync(INDEX_PATH, 'utf8');
  assert.ok(html.includes('data-cmd="fractal"'), 'Console cmd-bar must expose fractal button');

  // 1) WebGL 1.0 rendering path, shortcut safety, focus isolation, and context recovery
  const glHarness = createRuntimeHarness({
    prefersReduced: false,
    fetchImpl: async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });
  await glHarness.flushMicrotasks();

  // First attempt fails loading /fractal.js and cleans up failed script tag; retry succeeds
  glHarness.setFailNextFractalScript(true);
  await glHarness.runCommand('fractal');
  assert.match(glHarness.elements.get('term-output').textContent, /Could not load \/fractal\.js/);
  assert.equal(glHarness.documentObj.body.children.length, 0);

  let glDrawTriangles = 0;
  const compiledSources = [];
  const mockGl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_ALIGNMENT: 0x0cf5,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    FLOAT: 0x1406,
    TRIANGLES: 0x0004,
    isContextLost: () => false,
    createShader: (type) => ({ type }),
    shaderSource: (sh, src) => { sh.src = src; compiledSources.push(src); },
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    bindAttribLocation: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: () => {},
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    createTexture: () => ({}),
    bindTexture: () => {},
    texParameteri: () => {},
    pixelStorei: () => {},
    texImage2D: () => {},
    createFramebuffer: () => ({}),
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    checkFramebufferStatus: () => 0x8cd5,
    getUniformLocation: (_p, name) => ({ name }),
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    viewport: () => {},
    useProgram: () => {},
    uniform1f: () => {},
    uniform1i: () => {},
    uniform2f: () => {},
    uniform3f: () => {},
    activeTexture: () => {},
    drawArrays: () => { glDrawTriangles++; },
  };

  const mock2d = {
    fillStyle: '', font: '', textAlign: '', textBaseline: '',
    clearRect() {}, fillRect() {}, fillText() {}, drawImage() {},
  };

  const glOverlay = glHarness.elements.get('fractal-overlay');
  const glCanvas = glHarness.elements.get('fractal-canvas');
  glOverlay.appendChild(glCanvas);
  glCanvas.getContext = (kind) => (kind === 'webgl' ? mockGl : null);
  const origGlCreate = glHarness.documentObj.createElement.bind(glHarness.documentObj);
  glHarness.documentObj.createElement = (tag) => {
    const el = origGlCreate(tag);
    if (String(tag).toLowerCase() === 'canvas') el.getContext = () => mock2d;
    return el;
  };

  await glHarness.runCommand('fractal');
  assert.equal(glOverlay.classList.contains('active'), true);
  assert.equal(compiledSources.length, 4);
  assert.equal(glHarness.documentObj.activeElement, glHarness.elements.get('btn-fractal-exit'));

  // Browser shortcuts (Ctrl+R, Cmd+W, Alt+ArrowLeft, Cmd+Q) are never hijacked
  for (const shortcut of [
    { key: 'r', ctrlKey: true },
    { key: 'r', metaKey: true },
    { key: 'w', metaKey: true },
    { key: 'q', metaKey: true },
    { key: 'ArrowLeft', altKey: true },
  ]) {
    const ev = glHarness.documentObj.dispatchEvent('keydown', shortcut);
    assert.equal(ev.defaultPrevented, false, `Shortcut ${JSON.stringify(shortcut)} must not be hijacked`);
  }

  // Console input ignores background keydown & submit while modal overlay is open
  const termInput = glHarness.elements.get('term-input');
  termInput.value = 'whoami';
  const linesBefore = glHarness.elements.get('term-output').children.length;
  termInput.dispatch('keydown', { key: 'ArrowUp' });
  glHarness.elements.get('term-form').dispatch('submit');
  assert.equal(termInput.value, 'whoami');
  assert.equal(glHarness.elements.get('term-output').children.length, linesBefore);

  // Pointer look, horizontal wheel no-op, vertical wheel speed change, and live theme hot-swap
  for (let i = 1; i <= 6; i++) {
    glOverlay.dispatch('pointermove', { pointerType: 'mouse', clientX: i * 110, clientY: 240 + i * 10 });
    glHarness.stepRaf(1000 + i * 40);
  }
  assert.equal(glDrawTriangles, 12);
  assert.match(glHarness.elements.get('fractal-telemetry').textContent, /^webgl · /);

  const wheelZero = glOverlay.dispatch('wheel', { deltaY: 0, deltaX: 24 });
  assert.equal(wheelZero.defaultPrevented, false);
  const wheelUp = glOverlay.dispatch('wheel', { deltaY: -100, deltaMode: 0 });
  assert.equal(wheelUp.defaultPrevented, true);
  assert.match(glHarness.elements.get('fractal-telemetry').textContent, /1\.3x/);

  glHarness.rootEl.setAttribute('data-theme', 'paper');
  glHarness.stepRaf(1400);

  // Visibility hidden pauses rAF loop; visible resumes; context loss & restore recovers
  glHarness.documentObj.hidden = true;
  glHarness.documentObj.visibilityState = 'hidden';
  glHarness.documentObj.dispatchEvent('visibilitychange');
  assert.equal(glHarness.rafQueue.size, 0);

  glHarness.documentObj.hidden = false;
  glHarness.documentObj.visibilityState = 'visible';
  glHarness.documentObj.dispatchEvent('visibilitychange');
  assert.equal(glHarness.rafQueue.size, 1);

  glCanvas.dispatch('webglcontextlost');
  assert.equal(glHarness.rafQueue.size, 0);
  glCanvas.dispatch('webglcontextrestored');
  assert.equal(glHarness.rafQueue.size, 1);

  glHarness.documentObj.dispatchEvent('keydown', { key: 'Escape' });
  assert.equal(glOverlay.classList.contains('active'), false);
  assert.equal(glHarness.rafQueue.size, 0);

  // 2) Locked WebGL canvas replaces DOM node cleanly to unlock Canvas 2D fallback on shader failure
  const fbHarness = createRuntimeHarness({
    prefersReduced: false,
    fetchImpl: async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });
  await fbHarness.flushMicrotasks();

  let fbDraws = 0;
  const fb2d = {
    fillStyle: '', font: '', textAlign: '', textBaseline: '',
    clearRect() {}, fillRect() {}, fillText() {},
    drawImage() { fbDraws++; },
  };

  const brokenGl = {
    ...mockGl,
    getShaderParameter: () => false,
  };

  const fbOverlay = fbHarness.elements.get('fractal-overlay');
  const lockedCanvas = fbHarness.elements.get('fractal-canvas');
  fbOverlay.appendChild(lockedCanvas);
  let lockedWebglTaken = false;
  lockedCanvas.getContext = (kind) => {
    if (kind === 'webgl') {
      lockedWebglTaken = true;
      return brokenGl;
    }
    // Per HTML Canvas spec, getContext('2d') returns null on a WebGL-locked canvas node
    return lockedWebglTaken ? null : fb2d;
  };

  const origFbCreate = fbHarness.documentObj.createElement.bind(fbHarness.documentObj);
  fbHarness.documentObj.createElement = (tag) => {
    const el = origFbCreate(tag);
    if (String(tag).toLowerCase() === 'canvas') {
      el.getContext = (kind) => (kind === '2d' ? fb2d : null);
    }
    return el;
  };

  await fbHarness.runCommand('fractal');
  fbHarness.stepRaf(1000);
  fbHarness.stepRaf(2300);
  fbHarness.stepRaf(2340);
  assert.ok(fbDraws > 150, `Expected 2D fallback on replaced canvas to draw glyphs, got ${fbDraws}`);
  fbHarness.elements.get('btn-fractal-exit').dispatch('click');
  assert.equal(fbOverlay.classList.contains('active'), false);
});
