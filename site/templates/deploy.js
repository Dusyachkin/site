(function () {
  const init = window.__INITIAL_BUILD__ || {};
  const state = {
    liveTheme: init.theme || 'nord',
    liveStatus: init.status || 'stack',
    prevTheme: init.prevTheme || 'paper',
    prevStatus: init.prevStatus || 'stack',
    commitSha: init.commitSha || 'localdev',
    repo: init.repo || 'Dusyachkin/site',
    pickedTheme: init.theme || 'nord',
    pickedStatus: init.status || 'stack',
    targetSha: null,
    cooldownUntil: 0,
    lastOutcome: null,
    busy: false,
    readonly: false,
  };

  const COPY = {
    ru: {
      title: 'Деплой через GitOps',
      desc: 'Меняет тему и строку статуса через коммит в main, GitHub Actions и деплой на Cloudflare Pages.',
      pick_theme: 'Тема',
      pick_status: 'Статус в шапке',
    },
    en: {
      title: 'Live GitOps Deploy',
      desc: 'Updates theme and header status via a real commit to main, GitHub Actions, and Cloudflare Pages.',
      pick_theme: 'Theme',
      pick_status: 'Header status',
    },
  };

  const $ = (id) => document.getElementById(id);

  function isSafeGithubUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      return parsed.protocol === 'https:' && parsed.hostname === 'github.com';
    } catch (_) {
      return false;
    }
  }

  function setMetaLink(prefix, linkText, href, suffix) {
    const meta = $('pipe-meta');
    const nodes = [];
    if (prefix) nodes.push(document.createTextNode(prefix));
    if (linkText && isSafeGithubUrl(href)) {
      const a = document.createElement('a');
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = linkText;
      nodes.push(a);
    } else if (linkText) {
      nodes.push(document.createTextNode(linkText));
    }
    if (suffix) nodes.push(document.createTextNode(suffix));
    meta.replaceChildren(...nodes);
  }

  function setNotice(text, cls) {
    const el = $('action-notice');
    el.textContent = text;
    el.className = 'notice' + (cls ? ' ' + cls : '');
  }

  function applyLang(lang) {
    const dict = COPY[lang] || COPY.ru;
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (dict[key]) el.textContent = dict[key];
    });
    $('lang-ru').classList.toggle('active', lang === 'ru');
    $('lang-en').classList.toggle('active', lang === 'en');
    try { localStorage.setItem('site_lang', lang); } catch (_) {}
  }

  function syncUI() {
    document.documentElement.setAttribute('data-theme', state.liveTheme);
    $('st-theme').textContent = state.liveTheme;
    $('st-status').textContent = state.liveStatus;
    $('st-prev').textContent = `${state.prevTheme} / ${state.prevStatus}`;
    $('rb-label').textContent = state.prevTheme;

    const shortSha = (state.commitSha || 'local').slice(0, 7);
    $('header-sha').textContent = shortSha;
    $('st-sha-link').textContent = shortSha;
    const commitUrl = `https://github.com/${state.repo}/commit/${state.commitSha}`;
    $('header-commit-link').href = commitUrl;
    $('st-sha-link').href = commitUrl;

    document.querySelectorAll('[data-theme-pick]').forEach((btn) => {
      btn.classList.toggle('selected', btn.getAttribute('data-theme-pick') === state.pickedTheme);
    });
    document.querySelectorAll('[data-status-pick]').forEach((btn) => {
      btn.classList.toggle('selected', btn.getAttribute('data-status-pick') === state.pickedStatus);
    });

    const cooling = state.cooldownUntil > Date.now();
    $('btn-deploy').disabled = state.busy || cooling || state.readonly;
    $('btn-rollback').disabled = state.busy || cooling || state.readonly;
  }

  function renderSteps(steps) {
    const list = $('steps-list');
    const items = steps.map((s) => {
      const li = document.createElement('li');
      li.className =
        s.state === 'ok'
          ? 'step-ok'
          : s.state === 'run'
            ? 'step-run'
            : s.state === 'err'
              ? 'step-err'
              : 'step-wait';
      const mark =
        s.state === 'ok'
          ? '[ok]'
          : s.state === 'run'
            ? '[..]'
            : s.state === 'err'
              ? '[!!]'
              : '[  ]';

      const left = document.createElement('span');
      left.textContent = `${mark} ${s.label}`;
      const right = document.createElement('span');
      right.textContent = s.detail || '-';
      li.appendChild(left);
      li.appendChild(right);
      return li;
    });
    list.replaceChildren(...items);
  }

  function mapJobState(jobs, keyword, runCompleted, stepKeywords) {
    const allSteps = (jobs || []).flatMap((j) => (Array.isArray(j.steps) ? j.steps : []));
    if (allSteps.length > 0 && Array.isArray(stepKeywords) && stepKeywords.length > 0) {
      const matched = allSteps.filter((s) => {
        const lower = (s.name || '').toLowerCase();
        return stepKeywords.some((kw) => lower.includes(kw));
      });
      if (matched.length > 0) {
        const failed = matched.find(
          (s) => s.status === 'completed' && s.conclusion && s.conclusion !== 'success' && s.conclusion !== 'skipped'
        );
        if (failed) return { state: 'err', detail: failed.conclusion || 'failed' };

        const running = matched.find((s) => s.status === 'in_progress');
        if (running) return { state: 'run', detail: 'in_progress' };

        const allDone = matched.every((s) => s.status === 'completed');
        if (allDone) {
          const anyOk = matched.some((s) => s.conclusion === 'success');
          return anyOk ? { state: 'ok', detail: 'done' } : { state: 'wait', detail: 'skipped' };
        }

        const someOk = matched.some((s) => s.status === 'completed' && s.conclusion === 'success');
        if (someOk) return { state: 'run', detail: 'in_progress' };

        return runCompleted ? { state: 'wait', detail: 'skipped' } : { state: 'wait', detail: 'queued' };
      }
    }

    const job = (jobs || []).find((j) => (j.name || '').toLowerCase().includes(keyword));
    if (!job) {
      return runCompleted
        ? { state: 'wait', detail: 'skipped' }
        : { state: 'wait', detail: 'queued' };
    }
    if (job.status === 'completed') {
      if (job.conclusion === 'success') return { state: 'ok', detail: 'done' };
      if (job.conclusion === 'skipped') return { state: 'wait', detail: 'skipped' };
      return { state: 'err', detail: job.conclusion || 'failed' };
    }
    if (job.status === 'queued' || job.status === 'waiting' || job.status === 'pending') {
      return { state: 'wait', detail: job.status };
    }
    return { state: 'run', detail: job.status || 'running' };
  }

  function startCooldown(seconds) {
    if (!seconds || seconds <= 0) return;
    state.cooldownUntil = Date.now() + seconds * 1000;
    syncUI();
  }

  setInterval(() => {
    if (state.cooldownUntil > Date.now()) {
      const left = Math.ceil((state.cooldownUntil - Date.now()) / 1000);
      if (!state.busy) {
        if (state.lastOutcome) {
          setNotice(`${state.lastOutcome.text} · cooldown: ${left}s`, state.lastOutcome.cls);
        } else {
          setNotice(`cooldown active: ${left}s remaining`, 'warn');
        }
      }
      syncUI();
    } else if (state.cooldownUntil > 0) {
      state.cooldownUntil = 0;
      if (!state.busy && !state.readonly) {
        if (state.lastOutcome) {
          setNotice(`${state.lastOutcome.text} · ready`, state.lastOutcome.cls);
        } else {
          setNotice('ready · global cooldown: 90s', '');
        }
      }
      syncUI();
    }
  }, 1000);

  async function fetchBuildInfo() {
    try {
      const res = await fetch(`/build-info.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return null;
      return await res.json();
    } catch (_) {
      return null;
    }
  }

  async function syncFromLiveBuildInfo() {
    const info = await fetchBuildInfo();
    if (!info || !info.state) return info;
    state.liveTheme = info.state.theme;
    state.liveStatus = info.state.status;
    state.prevTheme = info.state.previous.theme;
    state.prevStatus = info.state.previous.status;
    state.commitSha = info.commit_sha || state.commitSha;
    if (!state.busy) {
      state.pickedTheme = state.liveTheme;
      state.pickedStatus = state.liveStatus;
    }
    syncUI();
    return info;
  }

  async function pollStatus(targetSha) {
    const query = targetSha ? `?sha=${encodeURIComponent(targetSha)}` : '';
    const res = await fetch(`/api/status${query}`, { cache: 'no-store' });
    if (!res.ok) {
      const err = new Error(`status HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  }

  async function waitForLiveSha(targetSha, maxAttempts) {
    for (let i = 0; i < maxAttempts; i++) {
      const info = await fetchBuildInfo();
      if (info && info.commit_sha === targetSha) {
        state.liveTheme = info.state.theme;
        state.liveStatus = info.state.status;
        state.prevTheme = info.state.previous.theme;
        state.prevStatus = info.state.previous.status;
        state.commitSha = info.commit_sha;
        state.pickedTheme = state.liveTheme;
        state.pickedStatus = state.liveStatus;
        syncUI();
        return true;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    return false;
  }

  async function trackPipeline(targetSha, commitUrl) {
    state.busy = true;
    state.targetSha = targetSha;
    syncUI();

    const shortSha = targetSha.slice(0, 7);
    setMetaLink('tracking ', shortSha, commitUrl, '...');

    for (let attempt = 0; attempt < 90; attempt++) {
      let data = null;
      try {
        data = await pollStatus(targetSha);
      } catch (_) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      const run = data && data.run;
      const jobs = run ? run.jobs : [];
      const done = Boolean(run && run.status === 'completed');

      const sVerify = mapJobState(jobs, 'verify', done, ['gitleaks', 'run tests']);
      const sBuild = mapJobState(jobs, 'build', done, ['build static site']);
      const sDeploy = mapJobState(jobs, 'deploy', done, ['cache wrangler', 'install wrangler', 'deploy to cloudflare']);

      const steps = [
        { label: `1. Commit site/state.json (${shortSha})`, state: 'ok', detail: 'committed' },
        { label: '2. Gitleaks scan & tests (verify)', state: sVerify.state, detail: sVerify.detail },
        { label: '3. Build static site (build)', state: sBuild.state, detail: sBuild.detail },
        { label: '4. Deploy to Cloudflare Pages (deploy)', state: sDeploy.state, detail: sDeploy.detail },
        { label: '5. Verify live /build-info.json SHA', state: 'wait', detail: done ? 'skipped' : 'waiting' },
      ];
      renderSteps(steps);

      if (run) {
        setMetaLink('', `run #${run.run_number}`, run.html_url, ` · ${run.status}`);
      }

      if (done) {
        if (run.conclusion === 'success') {
          steps[4] = { label: '5. Verify live /build-info.json SHA', state: 'run', detail: 'checking' };
          renderSteps(steps);
          const matched = await waitForLiveSha(targetSha, 20);
          if (matched) {
            steps[4] = { label: '5. Verify live /build-info.json SHA', state: 'ok', detail: shortSha };
            renderSteps(steps);
            setMetaLink('live · ', `run #${run.run_number}`, run.html_url, '');
            state.lastOutcome = { text: `deployed ${shortSha} -> theme=${state.liveTheme}`, cls: 'ok' };
            setNotice(state.lastOutcome.text, 'ok');
          } else {
            steps[4] = { label: '5. Verify live /build-info.json SHA', state: 'run', detail: 'propagating' };
            renderSteps(steps);
            setMetaLink('deployed · ', `run #${run.run_number}`, run.html_url, ' (propagating)');
            state.lastOutcome = { text: `deploy ${shortSha} finished, waiting for CDN cache`, cls: 'warn' };
            setNotice(state.lastOutcome.text, 'warn');
          }
        } else {
          setMetaLink(`failed (${run.conclusion}) · `, `run #${run.run_number}`, run.html_url, '');
          state.lastOutcome = { text: `pipeline concluded: ${run.conclusion}`, cls: 'err' };
          setNotice(state.lastOutcome.text, 'err');
        }
        state.busy = false;
        syncUI();
        return;
      }

      await new Promise((r) => setTimeout(r, 2000));
    }

    state.busy = false;
    setNotice('timed out waiting for pipeline, check GitHub Actions directly', 'warn');
    syncUI();
  }

  async function trigger(action) {
    if (state.busy || state.readonly) return;
    const payload =
      action === 'rollback'
        ? { action: 'rollback' }
        : { action: 'deploy', theme: state.pickedTheme, status: state.pickedStatus };

    state.busy = true;
    state.lastOutcome = null;
    syncUI();
    setNotice('committing site/state.json to main...', '');

    try {
      const res = await fetch('/api/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));

      if (res.status === 429) {
        state.busy = false;
        startCooldown(body.retry_after || 90);
        setNotice(body.error || 'cooldown active', 'warn');
        return;
      }
      if (res.status === 503 && body.mode === 'readonly') {
        state.busy = false;
        state.readonly = true;
        syncUI();
        setNotice('local/readonly mode: configure GITHUB_TOKEN in Cloudflare Pages to enable live triggers', 'warn');
        return;
      }
      if (!res.ok) {
        state.busy = false;
        syncUI();
        setNotice(body.error || `deploy rejected (HTTP ${res.status})`, 'err');
        return;
      }

      startCooldown(body.cooldown_seconds || 90);
      await trackPipeline(body.commit_sha, body.commit_url);
    } catch (err) {
      state.busy = false;
      syncUI();
      setNotice(`network error: ${err.message}`, 'err');
    }
  }

  async function bootstrap() {
    document.querySelectorAll('[data-theme-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.pickedTheme = btn.getAttribute('data-theme-pick');
        syncUI();
      });
    });
    document.querySelectorAll('[data-status-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.pickedStatus = btn.getAttribute('data-status-pick');
        syncUI();
      });
    });
    $('btn-deploy').addEventListener('click', () => trigger('deploy'));
    $('btn-rollback').addEventListener('click', () => trigger('rollback'));
    $('lang-ru').addEventListener('click', () => applyLang('ru'));
    $('lang-en').addEventListener('click', () => applyLang('en'));

    try {
      const saved = localStorage.getItem('site_lang');
      if (saved === 'en' || saved === 'ru') applyLang(saved);
    } catch (_) {}

    await syncFromLiveBuildInfo();

    try {
      const data = await pollStatus('');
      if (data.mode === 'readonly') {
        state.readonly = true;
        setNotice('readonly preview: API works live when deployed on Cloudflare Pages with GITHUB_TOKEN', 'warn');
      }
      if (data.cooldown_remaining > 0) {
        startCooldown(data.cooldown_remaining);
      }
      if (data.run) {
        const run = data.run;
        const done = run.status === 'completed';
        setMetaLink('last ', `run #${run.run_number}`, run.html_url, ` · ${run.conclusion || run.status}`);
        const jobs = run.jobs || [];
        const sVerify = mapJobState(jobs, 'verify', done, ['gitleaks', 'run tests']);
        const sBuild = mapJobState(jobs, 'build', done, ['build static site']);
        const sDeploy = mapJobState(jobs, 'deploy', done, ['cache wrangler', 'install wrangler', 'deploy to cloudflare']);
        const liveStep =
          done && run.conclusion === 'success'
            ? { state: 'ok', detail: 'live' }
            : { state: 'wait', detail: done ? 'skipped' : 'waiting' };
        renderSteps([
          { label: `1. Commit site/state.json (${(run.head_sha || '').slice(0, 7)})`, state: 'ok', detail: 'committed' },
          { label: '2. Gitleaks scan & tests (verify)', state: sVerify.state, detail: sVerify.detail },
          { label: '3. Build static site (build)', state: sBuild.state, detail: sBuild.detail },
          { label: '4. Deploy to Cloudflare Pages (deploy)', state: sDeploy.state, detail: sDeploy.detail },
          { label: '5. Verify live /build-info.json SHA', state: liveStep.state, detail: liveStep.detail },
        ]);

        if (!done && run.head_sha) {
          const commitUrl = `https://github.com/${state.repo}/commit/${run.head_sha}`;
          trackPipeline(run.head_sha, commitUrl);
        }
      }
    } catch (_) {
      state.readonly = true;
      setNotice('static preview: Pages Functions (/api/deploy) active on Cloudflare Pages', 'warn');
    }

    syncUI();
  }

  bootstrap();
})();
