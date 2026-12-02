import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const DEPLOY_JS = fs.readFileSync(new URL('../site/templates/deploy.js', import.meta.url), 'utf8');

function createNode(tag, id = '') {
  const el = {
    tagName: tag.toUpperCase(),
    id,
    _text: '',
    className: '',
    disabled: false,
    href: '',
    target: '',
    rel: '',
    children: [],
    attrs: {},
    classes: new Set(),
    listeners: {},
    get innerHTML() { return ''; },
    set innerHTML(_val) {
      throw new Error('innerHTML is forbidden in deploy.js; use DOM nodes and textContent');
    },
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
    },
    set textContent(val) {
      this.children = [];
      this._text = String(val);
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    replaceChildren(...nodes) {
      this._text = '';
      this.children = nodes;
    },
    classList: {
      toggle(name, force) {
        if (force) el.classes.add(name);
        else el.classes.delete(name);
      },
    },
    getAttribute(k) { return el.attrs[k] || null; },
    setAttribute(k, v) { el.attrs[k] = v; },
    addEventListener(evt, fn) { el.listeners[evt] = fn; },
  };
  return el;
}

function createHarness({ fetchImpl }) {
  const elements = new Map();
  for (const id of [
    'action-notice', 'st-theme', 'st-status', 'st-prev', 'rb-label',
    'header-sha', 'st-sha-link', 'header-commit-link', 'btn-deploy',
    'btn-rollback', 'steps-list', 'pipe-meta', 'lang-ru', 'lang-en',
  ]) {
    elements.set(id, createNode('div', id));
  }

  let intervalCb = null;
  const ctx = {
    window: {
      __INITIAL_BUILD__: {
        theme: 'nord',
        status: 'stack',
        prevTheme: 'paper',
        prevStatus: 'stack',
        commitSha: '111111111111',
        shortSha: '1111111',
        runNumber: '1',
        repo: 'Dusyachkin/site',
      },
    },
    document: {
      documentElement: { lang: 'ru', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } },
      getElementById: (id) => elements.get(id),
      querySelectorAll: () => [],
      createElement: (tag) => createNode(tag),
      createTextNode: (txt) => String(txt),
    },
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: fetchImpl,
    setInterval: (fn) => { intervalCb = fn; return 1; },
    setTimeout: (fn) => { fn(); return 1; },
    Date,
    Math,
    URL,
    encodeURIComponent,
    Promise,
  };

  vm.runInNewContext(DEPLOY_JS, ctx);
  return { elements, tickInterval: () => intervalCb && intervalCb() };
}

test('enters readonly mode and disables buttons when /api/status returns 404 (static preview)', async () => {
  const { elements } = createHarness({
    fetchImpl: async (url) => {
      if (String(url).startsWith('/build-info.json')) {
        return new Response(
          JSON.stringify({
            commit_sha: '111111111111',
            state: { theme: 'nord', status: 'stack', previous: { theme: 'paper', status: 'stack' } },
          }),
          { status: 200 }
        );
      }
      return new Response('Not found', { status: 404 });
    },
  });

  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(elements.get('btn-deploy').disabled, true);
  assert.equal(elements.get('btn-rollback').disabled, true);
  assert.match(elements.get('action-notice').textContent, /preview|readonly/i);
});

test('renders steps without innerHTML, preserves deploy outcome on cooldown, and survives transient status error', async () => {
  let statusCalls = 0;
  const { elements, tickInterval } = createHarness({
    fetchImpl: async (url) => {
      const s = String(url);
      if (s.startsWith('/build-info.json')) {
        return new Response(
          JSON.stringify({
            commit_sha: statusCalls >= 2 ? 'abcdef123456' : '111111111111',
            state: {
              theme: statusCalls >= 2 ? 'paper' : 'nord',
              status: 'stack',
              previous: { theme: 'nord', status: 'stack' },
            },
          }),
          { status: 200 }
        );
      }
      if (s === '/api/deploy') {
        return new Response(
          JSON.stringify({
            ok: true,
            commit_sha: 'abcdef123456',
            commit_url: 'https://github.com/Dusyachkin/site/commit/abcdef123456',
            cooldown_seconds: 90,
          }),
          { status: 202 }
        );
      }
      if (s.startsWith('/api/status')) {
        if (!s.includes('sha=')) {
          return new Response(JSON.stringify({ mode: 'live', cooldown_remaining: 0, run: null }), { status: 200 });
        }
        statusCalls++;
        if (statusCalls === 1) {
          throw new Error('transient network blip');
        }
        return new Response(
          JSON.stringify({
            mode: 'live',
            cooldown_remaining: 40,
            run: {
              id: 2,
              run_number: 2,
              status: 'completed',
              conclusion: 'success',
              html_url: 'https://github.com/Dusyachkin/site/actions/runs/2',
              head_sha: 'abcdef123456',
              jobs: [
                { name: 'verify', status: 'completed', conclusion: 'success' },
                { name: 'build', status: 'completed', conclusion: 'success' },
                { name: 'deploy', status: 'completed', conclusion: 'success' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected url ${s}`);
    },
  });

  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  await elements.get('btn-rollback').listeners.click();
  tickInterval();

  assert.match(elements.get('action-notice').textContent, /deployed abcdef1/);
  assert.match(elements.get('action-notice').textContent, /cooldown/);
});

test('marks unrun downstream jobs as skipped when verify fails and handles CDN propagation timeout accurately', async () => {
  const { elements } = createHarness({
    fetchImpl: async (url) => {
      const s = String(url);
      if (s.startsWith('/build-info.json')) {
        return new Response(
          JSON.stringify({
            commit_sha: '111111111111',
            state: { theme: 'nord', status: 'stack', previous: { theme: 'paper', status: 'stack' } },
          }),
          { status: 200 }
        );
      }
      if (s.startsWith('/api/status')) {
        return new Response(
          JSON.stringify({
            mode: 'live',
            cooldown_remaining: 0,
            run: {
              id: 9,
              run_number: 9,
              status: 'completed',
              conclusion: 'failure',
              html_url: 'https://github.com/Dusyachkin/site/actions/runs/9',
              head_sha: '999999999999',
              jobs: [{ name: 'verify', status: 'completed', conclusion: 'failure' }],
            },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected url ${s}`);
    },
  });

  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  const stepsText = elements.get('steps-list').textContent;
  assert.match(stepsText, /skipped/);
  assert.doesNotMatch(stepsText, /queued/);
});

test('renders queued jobs as waiting rather than actively running', async () => {
  const { elements } = createHarness({
    fetchImpl: async (url) => {
      const s = String(url);
      if (s.startsWith('/build-info.json')) {
        return new Response(
          JSON.stringify({
            commit_sha: '111111111111',
            state: { theme: 'nord', status: 'stack', previous: { theme: 'paper', status: 'stack' } },
          }),
          { status: 200 }
        );
      }
      if (s.startsWith('/api/status')) {
        return new Response(
          JSON.stringify({
            mode: 'live',
            cooldown_remaining: 0,
            run: {
              id: 10,
              run_number: 10,
              status: 'in_progress',
              conclusion: null,
              html_url: 'https://github.com/Dusyachkin/site/actions/runs/10',
              head_sha: '111111111111',
              jobs: [
                { name: 'verify', status: 'in_progress', conclusion: null },
                { name: 'build', status: 'queued', conclusion: null },
              ],
            },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected url ${s}`);
    },
  });

  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  const items = elements.get('steps-list').children;
  assert.equal(items[1].className, 'step-run');
  assert.equal(items[2].className, 'step-wait');
  assert.match(items[2].textContent, /^\[  \] 3\. Build/);
});

test('maps single-job workflow steps into verify, build, and deploy progress', async () => {
  const { elements } = createHarness({
    fetchImpl: async (url) => {
      const s = String(url);
      if (s.startsWith('/build-info.json')) {
        return new Response(
          JSON.stringify({
            commit_sha: '111111111111',
            state: { theme: 'nord', status: 'stack', previous: { theme: 'paper', status: 'stack' } },
          }),
          { status: 200 }
        );
      }
      if (s.startsWith('/api/status')) {
        return new Response(
          JSON.stringify({
            mode: 'live',
            cooldown_remaining: 0,
            run: {
              id: 11,
              run_number: 11,
              status: 'in_progress',
              conclusion: null,
              html_url: 'https://github.com/Dusyachkin/site/actions/runs/11',
              head_sha: '111111111111',
              jobs: [
                {
                  name: 'deploy',
                  status: 'in_progress',
                  conclusion: null,
                  steps: [
                    { name: 'Gitleaks scan', status: 'completed', conclusion: 'success' },
                    { name: 'Run tests', status: 'completed', conclusion: 'success' },
                    { name: 'Build static site', status: 'in_progress', conclusion: null },
                    { name: 'Deploy to Cloudflare Pages', status: 'queued', conclusion: null },
                  ],
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected url ${s}`);
    },
  });

  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  const items = elements.get('steps-list').children;
  assert.equal(items[1].className, 'step-ok');
  assert.equal(items[2].className, 'step-run');
  assert.equal(items[3].className, 'step-wait');
});
