(function () {
  'use strict';

  const rootEl = document.documentElement;
  const ds = rootEl.dataset || {};

  function hasOwn(obj, key) {
    return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function dict(entries) {
    return Object.assign(Object.create(null), entries);
  }

  const THEMES = ['gruvbox', 'paper', 'nord', 'terminal'];
  const SAFE_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
  const SAFE_HEX_SHA_RE = /^[0-9a-f]{7,64}$/i;
  const SAFE_FULL_SHA_RE = /^(?:[0-9a-f]{7,64}|localdev)$/i;
  const SAFE_SHORT_SHA_RE = /^(?:[0-9a-f]{7,12}|local|localde|localdev)$/i;

  function validTheme(t, fallback) {
    return typeof t === 'string' && THEMES.indexOf(t) !== -1 ? t : fallback;
  }

  function validRepo(r, fallback) {
    if (typeof r !== 'string' || !SAFE_REPO_RE.test(r) || r.indexOf('..') !== -1) return fallback;
    const parts = r.split('/');
    if (parts[0] === '.' || parts[1] === '.') return fallback;
    return r;
  }

  function validFullSha(s, fallback) {
    return typeof s === 'string' && SAFE_FULL_SHA_RE.test(s) ? s : fallback;
  }

  function validShortSha(s, fallback) {
    return typeof s === 'string' && SAFE_SHORT_SHA_RE.test(s) ? s : fallback;
  }

  const initSha = validFullSha(ds.sha, 'localdev');
  const DEPLOYED = {
    theme: validTheme(ds.theme, 'gruvbox'),
    prevTheme: validTheme(ds.prevTheme, 'nord'),
    sha: initSha,
    rev: validShortSha(ds.shortSha, initSha.slice(0, 7)),
    runNumber: typeof ds.run === 'string' && /^\d+$/.test(ds.run) ? ds.run : '0',
    repo: validRepo(ds.repo, 'Dusyachkin/site'),
    gzipKb: typeof ds.gzip === 'string' && /^\d+(?:\.\d+)?$/.test(ds.gzip) ? ds.gzip : ''
  };

  const WORK_ITEMS = dict({
    '01': {
      id: '01',
      title: 'cnpg-mint - Kubernetes DR Operator',
      kpi: 'Open-Source Go Operator (Apache-2.0) · Multi-arch GHCR & SLSA OCI Helm',
      repo: 'https://github.com/Dusyachkin/cnpg-mint',
      stack: 'Go, controller-runtime, client-go, CloudNativePG API, pgx/v5, Prometheus, Helm OCI, SLSA',
      notes: [
        'Defines RecoveryPolicy & RecoveryRun CRDs (cnpg-mint.io/v1alpha1) to continuously prove CloudNativePG backups restore.',
        'Provisions isolated quarantine namespaces (zero-egress NetworkPolicy + restricted PSS) and restores from Barman ObjectStore.',
        'Executes pg_amcheck B-tree/heap corruption checks, schema-only dump checks, and fail-closed read-only SQL assertions.',
        'Exports WAL-derived technical RPO & RTO gauges to Prometheus/Grafana SLAs.'
      ]
    },
    '02': {
      id: '02',
      title: 'Production HA Kubernetes Platform',
      kpi: '45+ services · GitOps HA · Cilium eBPF · gVisor',
      stack: 'Kubernetes (bare-metal/vSphere, Talos, vSphere CSI), ArgoCD, Cilium eBPF, Terraform, CloudNativePG, Strimzi, gVisor, Azure',
      notes: [
        'Provisioned immutable HA clusters via Terraform running 45+ services across prod and staging.',
        'Cilium eBPF replaces kube-proxy and enforces default-deny policies; untrusted workloads run in gVisor (runsc) sandboxes.',
        'Stateful data runs on CloudNativePG and Strimzi Kafka operators with ArgoCD reconciliation and ESO / Key Vault secret sync.'
      ]
    },
    '03': {
      id: '03',
      title: 'Multi-Cloud GitOps & Outage DR',
      kpi: 'Live DC outage rebuild · Cross-provider PostgreSQL PITR',
      stack: 'Terraform, FluxCD, CloudNativePG, Barman ObjectStore WAL / PITR, Multi-Cloud',
      notes: [
        'Engineered FluxCD delivery where database schema migrations execute as blocking pre-rollout health gates.',
        'Streamed continuous PostgreSQL WAL archives across cloud providers for low-RPO point-in-time recovery.',
        'Proven during an unplanned primary datacenter outage: stood up a clean cloud environment from Terraform and restored via PITR.'
      ]
    },
    '04': {
      id: '04',
      title: 'Internal Platform & NetOps Services',
      kpi: 'Least-privilege Rust control/edge split · Zero-downtime NAC/MAB cutover',
      stack: 'Rust, Python, Kubernetes, Envoy Gateway, FreeRADIUS, 802.1X / MAB switches',
      notes: [
        'Built an isolated Rust web-artifact publishing service separating authenticated control-plane ingestion from a zero-privilege read-only edge.',
        'Wrote a Python NetOps orchestrator (port diffing, canary switch batches, instant rollback) to migrate enterprise NAC/MAB to FreeRADIUS with zero downtime.'
      ]
    }
  });

  const STACK_ROWS = [
    { key: 'k8s', name: 'Kubernetes', items: 'AKS, YMK, Talos, k3s · Cilium eBPF · Envoy Gateway (Gateway API) · Helm, Kustomize' },
    { key: 'gitops', name: 'GitOps & Cloud', items: 'ArgoCD, FluxCD, Terraform, Ansible · Azure, OpenStack, Yandex Cloud, vSphere, Cloudflare' },
    { key: 'data', name: 'Data & Security', items: 'CloudNativePG (WAL / PITR), Strimzi Kafka · gVisor, NetworkPolicy, ESO / Key Vault, Trivy, Gitleaks' },
    { key: 'obs', name: 'Observability', items: 'Prometheus, VictoriaMetrics / Logs, Grafana, Loki, OpenTelemetry (Tempo), k6' },
    { key: 'code', name: 'Code', items: 'Go (controller-runtime) · Rust (control/edge services) · Python (NetOps) · Linux' }
  ];

  let uiFaulted = false;
  let deployBusy = false;
  let cooldownUntil = 0;
  let cooldownTimer = null;

  const prefersReduced = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const coarsePointer = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

  function isPageHidden() {
    return Boolean(document.hidden || document.visibilityState === 'hidden');
  }

  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // DOM Elements
  const laserBar = document.getElementById('laser-scanbar');
  const railLed = document.getElementById('rail-led');
  const railGitMeta = document.getElementById('rail-git-meta');
  const railCommitLink = document.getElementById('rail-commit-link');
  const railEdgeMeta = document.getElementById('rail-edge-meta');
  const btnJumpConsole = document.getElementById('btn-jump-console');
  const faultBanner = document.getElementById('fault-banner');
  const btnBannerReconcile = document.getElementById('btn-banner-reconcile');
  const copyEmailBtn = document.getElementById('copy-email-btn');
  const emailCopyLabel = document.getElementById('email-copy-label');
  const consoleSection = document.getElementById('console');
  const consoleSub = document.getElementById('console-sub');
  const btnBreakUi = document.getElementById('btn-break-ui');
  const btnClearTerm = document.getElementById('btn-clear-term');
  const termOut = document.getElementById('term-output');
  const btnRollback = document.getElementById('btn-rollback');
  const termForm = document.getElementById('term-form');
  const ghostHint = document.getElementById('ghost-hint');
  const termInput = document.getElementById('term-input');
  const footerMeta = document.getElementById('footer-meta');
  const footerRepoLink = document.getElementById('footer-repo-link');
  const toastEl = document.getElementById('toast');

  let toastTimer = null;
  function showToast(msg, isErr) {
    toastEl.textContent = msg;
    toastEl.classList.toggle('err', Boolean(isErr));
    toastEl.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('visible');
    }, 2600);
  }

  function triggerLaserSweep() {
    if (prefersReduced) return;
    laserBar.classList.remove('sweeping');
    void laserBar.offsetWidth;
    laserBar.classList.add('sweeping');
  }

  function withWavefront(mutateFn) {
    if (prefersReduced || isPageHidden() || typeof document.startViewTransition !== 'function') {
      triggerLaserSweep();
      mutateFn();
      return;
    }
    triggerLaserSweep();
    let applied = false;
    const runOnce = function () {
      if (!applied) {
        applied = true;
        mutateFn();
      }
    };
    try {
      const vt = document.startViewTransition(runOnce);
      if (vt && vt.ready && typeof vt.ready.catch === 'function') vt.ready.catch(function () {});
      if (vt && vt.finished && typeof vt.finished.catch === 'function') vt.finished.catch(function () {});
    } catch (_) {
      runOnce();
    }
  }

  async function fetchWithTimeout(url, options, timeoutMs) {
    const opts = Object.assign({}, options || {});
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const tid = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs) : null;
    if (ctrl) opts.signal = ctrl.signal;
    try {
      return await fetch(url, opts);
    } finally {
      if (tid !== null) clearTimeout(tid);
    }
  }

  function isSafeGithubUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return false;
    const safeRepo = validRepo(DEPLOYED.repo, '');
    if (!safeRepo) return false;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return false;
      const expectedPrefix = '/' + safeRepo.toLowerCase() + '/';
      return parsed.pathname.toLowerCase().indexOf(expectedPrefix) === 0;
    } catch (_) {
      return false;
    }
  }

  // Cooldown timer (only runs while cooldown is active)
  function cooldownLeft() {
    return cooldownUntil > Date.now() ? Math.ceil((cooldownUntil - Date.now()) / 1000) : 0;
  }

  function stopCooldownTicker() {
    clearInterval(cooldownTimer);
    cooldownTimer = null;
  }

  function startCooldown(seconds) {
    if (!seconds || seconds <= 0) return;
    cooldownUntil = Date.now() + seconds * 1000;
    updateUI();
    stopCooldownTicker();
    if (isPageHidden()) return;
    cooldownTimer = setInterval(function () {
      if (cooldownLeft() <= 0) {
        cooldownUntil = 0;
        stopCooldownTicker();
      }
      updateUI();
    }, 1000);
  }

  // UI Sync (Git is the single source of truth for theme)
  function updateUI() {
    railLed.className = 'led' + (uiFaulted ? ' fault' : (deployBusy ? ' busy' : ''));
    railGitMeta.textContent = deployBusy
      ? 'git: deploying...'
      : ('git: ' + DEPLOYED.theme + ' @ ' + DEPLOYED.rev);

    const safeRepo = validRepo(DEPLOYED.repo, '');
    const safeSha = validFullSha(DEPLOYED.sha, '');
    if (safeRepo) {
      footerRepoLink.setAttribute('href', 'https://github.com/' + safeRepo);
      if (safeSha && SAFE_HEX_SHA_RE.test(safeSha)) {
        railCommitLink.setAttribute('href', 'https://github.com/' + safeRepo + '/commit/' + safeSha);
      } else {
        railCommitLink.setAttribute('href', 'https://github.com/' + safeRepo);
      }
    }

    if (DEPLOYED.gzipKb) {
      footerMeta.textContent = 'static · ' + DEPLOYED.gzipKb + ' KB gzip · $ curl -sL · press [ / ] for console';
    }

    const cool = cooldownLeft();
    const coolNote = cool > 0 ? (' · cooldown ' + cool + 's') : '';
    consoleSub.textContent = 'site/state.json · theme=' + DEPLOYED.theme + ' · rev=' + DEPLOYED.rev + coolNote;

    document.querySelectorAll('[data-deploy-theme]').forEach(function (btn) {
      const t = btn.getAttribute('data-deploy-theme');
      const isLive = t === DEPLOYED.theme;
      btn.classList.toggle('is-current', isLive);
      btn.textContent = isLive ? (t + ' (live)') : ('deploy ' + t);
      btn.disabled = deployBusy;
    });

    btnRollback.textContent = 'rollback (' + DEPLOYED.prevTheme + ')';
    btnRollback.disabled = deployBusy || DEPLOYED.prevTheme === DEPLOYED.theme;

    faultBanner.classList.toggle('visible', uiFaulted);
    btnBreakUi.textContent = uiFaulted ? 'reconcile' : 'break-ui';
    btnBreakUi.classList.toggle('is-fault', uiFaulted);
  }

  function setUiFault(nextFault, silent) {
    const target = Boolean(nextFault);
    if (uiFaulted === target) {
      if (!silent) {
        appendLine('<span class="t-muted">[ui]</span> Wireframe fault is already ' + (uiFaulted ? 'active' : 'clear') + '.');
      }
      return;
    }
    withWavefront(function () {
      uiFaulted = target;
      rootEl.setAttribute('data-fault-ui', String(uiFaulted));
      updateUI();
    });
    if (!silent) {
      if (uiFaulted) {
        enqueueBlock(
          '<span class="t-err">[ui fault]</span> Theme skin stripped -> raw wireframe active.\n' +
          '  Run ' + cmdChipHtml('reconcile') + ' to restore palette (' + esc(DEPLOYED.theme) + ').'
        );
      } else {
        enqueueBlock('<span class="t-ok">[reconciled]</span> Restored Git theme <span class="t-bold">' + esc(DEPLOYED.theme) + '</span> (@ ' + esc(DEPLOYED.rev) + ').');
      }
    }
  }

  // Cloudflare /api/edge telemetry
  const edgeInfo = {
    connected: false,
    badge: 'STATIC-PREVIEW',
    apiMode: 'live',
    colo: 'LOCAL',
    country: '',
    proto: 'HTTP/2',
    tls: 'TLSv1.3',
    tcpRtt: null,
    lastRtt: 1.2,
    samples: []
  };

  try {
    const navEntry = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
    if (navEntry && navEntry.nextHopProtocol) {
      const p = navEntry.nextHopProtocol.toUpperCase();
      if (p === 'H3') edgeInfo.proto = 'HTTP/3';
      else if (p === 'H2') edgeInfo.proto = 'HTTP/2';
    }
  } catch (_) {}

  function updateEdgePill() {
    if (!edgeInfo.connected) {
      railEdgeMeta.textContent = 'local preview';
      return;
    }
    const pop = edgeInfo.country ? (edgeInfo.colo + ' (' + edgeInfo.country + ')') : edgeInfo.colo;
    railEdgeMeta.textContent = pop + ' · ' + edgeInfo.proto + ' · ' + Math.round(edgeInfo.lastRtt) + 'ms';
  }

  let edgeProbeInFlight = null;
  async function probeEdgeOnce() {
    if (edgeProbeInFlight) return edgeProbeInFlight;
    edgeProbeInFlight = (async function () {
      if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
        const t0 = performance.now();
        try {
          const res = await fetchWithTimeout('/api/edge', { method: 'GET', cache: 'no-store' }, 2500);
          const dt = Math.max(0.4, performance.now() - t0);
          const ctype = (res.headers.get('content-type') || '').toLowerCase();
          if (res.ok && ctype.indexOf('application/json') !== -1) {
            const data = await res.json();
            if (data && data.ok) {
              edgeInfo.connected = true;
              edgeInfo.badge = 'LIVE-EDGE';
              edgeInfo.apiMode = data.mode === 'readonly' ? 'readonly' : 'live';
              edgeInfo.colo = String(data.colo || 'EDGE').toUpperCase();
              edgeInfo.country = data.country ? String(data.country).toUpperCase() : '';
              edgeInfo.proto = String(data.http_protocol || edgeInfo.proto || 'HTTP/2').toUpperCase();
              edgeInfo.tls = String(data.tls_version || 'TLSv1.3');
              edgeInfo.tcpRtt = typeof data.client_tcp_rtt_ms === 'number' ? data.client_tcp_rtt_ms : null;
              edgeInfo.lastRtt = dt;
              edgeInfo.samples.push(dt);
              if (edgeInfo.samples.length > 20) edgeInfo.samples.shift();
              if (typeof data.cooldown_remaining === 'number' && data.cooldown_remaining > 0) {
                startCooldown(data.cooldown_remaining);
              }
              updateEdgePill();
              return { ok: true, connected: true, rtt: dt, colo: edgeInfo.colo };
            }
          }
        } catch (_) {}
      }
      edgeInfo.connected = false;
      edgeInfo.badge = 'STATIC-PREVIEW';
      edgeInfo.colo = 'LOCAL';
      edgeInfo.country = '';
      const localRtt = +(0.9 + Math.random() * 0.8).toFixed(2);
      edgeInfo.lastRtt = localRtt;
      updateEdgePill();
      return { ok: true, connected: false, rtt: localRtt, colo: 'LOCAL' };
    })();

    try {
      return await edgeProbeInFlight;
    } finally {
      edgeProbeInFlight = null;
    }
  }

  let edgePollTimer = null;
  function stopEdgePoll() {
    clearInterval(edgePollTimer);
    edgePollTimer = null;
  }

  function startEdgePoll() {
    stopEdgePoll();
    if (isPageHidden()) return;
    edgePollTimer = setInterval(function () {
      if (!isPageHidden()) probeEdgeOnce();
    }, 30000);
  }

  document.addEventListener('visibilitychange', function () {
    if (isPageHidden()) {
      stopEdgePoll();
      stopCooldownTicker();
    } else {
      probeEdgeOnce();
      startEdgePoll();
      if (cooldownLeft() > 0) startCooldown(cooldownLeft());
      else updateUI();
    }
  });

  async function syncBuildInfoOnBoot() {
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return null;
    try {
      const res = await fetchWithTimeout('/build-info.json?t=' + Date.now(), { cache: 'no-store' }, 4000);
      if (!res.ok) return null;
      const info = await res.json();
      if (!info || !info.state) return null;
      DEPLOYED.theme = validTheme(info.state.theme, DEPLOYED.theme);
      if (info.state.previous) {
        DEPLOYED.prevTheme = validTheme(info.state.previous.theme, DEPLOYED.prevTheme);
      }
      if (typeof info.commit_sha === 'string' && SAFE_FULL_SHA_RE.test(info.commit_sha)) {
        DEPLOYED.sha = info.commit_sha;
        DEPLOYED.rev = validShortSha(info.short_sha, info.commit_sha.slice(0, 7));
      } else if (typeof info.short_sha === 'string' && SAFE_SHORT_SHA_RE.test(info.short_sha)) {
        DEPLOYED.rev = info.short_sha;
      }
      if (typeof info.repo === 'string') {
        DEPLOYED.repo = validRepo(info.repo, DEPLOYED.repo);
      }
      if (typeof info.homepage_gzip_bytes === 'number' && Number.isFinite(info.homepage_gzip_bytes) && info.homepage_gzip_bytes > 0) {
        DEPLOYED.gzipKb = (info.homepage_gzip_bytes / 1024).toFixed(1);
      }
      if (!deployBusy && rootEl.getAttribute('data-theme') !== DEPLOYED.theme) {
        rootEl.setAttribute('data-theme', DEPLOYED.theme);
      }
      updateUI();
      return info;
    } catch (_) {
      return null;
    }
  }

  // Console output helpers
  function appendLine(html) {
    const div = document.createElement('div');
    div.className = 'term-line';
    div.innerHTML = html || '&nbsp;';
    termOut.appendChild(div);
    termOut.scrollTop = termOut.scrollHeight;
  }

  function enqueueBlock(rawHtml) {
    String(rawHtml).split('\n').forEach(function (ln) {
      appendLine(ln);
    });
    const gap = document.createElement('div');
    gap.className = 'term-gap';
    termOut.appendChild(gap);
    termOut.scrollTop = termOut.scrollHeight;
  }

  function clearTerminal() {
    termOut.innerHTML = '';
  }

  function cmdChipHtml(cmd, label) {
    return '<button type="button" class="t-cmd-inline" data-run-cmd="' + esc(cmd) + '">' + esc(label || cmd) + '</button>';
  }

  function printMotd() {
    const otherThemes = THEMES.filter(function (t) { return t !== DEPLOYED.theme; });
    enqueueBlock(
      '<span class="t-acc t-bold">Live GitOps Console</span> <span class="t-dim">(HEAD ' + esc(DEPLOYED.rev) + ' · theme=' + esc(DEPLOYED.theme) + ')</span>\n' +
      '<span class="t-muted">This site has no local theme toggle: its theme lives in</span> <span class="t-bold">site/state.json</span> <span class="t-muted">on GitHub.</span>\n' +
      '<span class="t-muted">Deploying below commits to main, runs GitHub Actions, and updates the site globally.</span>\n' +
      '<span class="t-dim">Try:</span> ' +
      otherThemes.map(function (t) { return cmdChipHtml('deploy ' + t); }).join(' ') +
      ' ' + cmdChipHtml('edge') + ' ' + cmdChipHtml('curl') + ' ' + cmdChipHtml('break-ui') +
      ' ' + cmdChipHtml('fractal')
    );
  }

  // Edge, Ping & Curl commands
  async function runEdgeCommand() {
    const res = await probeEdgeOnce();
    const arr = edgeInfo.samples.length ? edgeInfo.samples : [edgeInfo.lastRtt];
    const min = Math.min.apply(null, arr).toFixed(1);
    const avg = (arr.reduce(function (a, b) { return a + b; }, 0) / arr.length).toFixed(1);
    const max = Math.max.apply(null, arr).toFixed(1);
    const popDetail = edgeInfo.country ? (edgeInfo.colo + ' (' + edgeInfo.country + ')') : edgeInfo.colo;
    const tcpLine = edgeInfo.tcpRtt !== null ? (' · cf_tcp_rtt=' + edgeInfo.tcpRtt + 'ms') : '';
    const cool = cooldownLeft();
    enqueueBlock(
      '<span class="t-bold">CLOUDFLARE EDGE</span> <span class="t-acc">[' + esc(edgeInfo.badge) + ']</span>\n' +
      '  endpoint   : ' + (res.connected ? '/api/edge (' + esc(edgeInfo.apiMode) + ' Pages Function)' : 'local static preview') + '\n' +
      '  colo / pop : <span class="t-bold">' + esc(popDetail) + '</span>\n' +
      '  transport  : ' + esc(edgeInfo.proto + ' · ' + edgeInfo.tls + tcpLine) + '\n' +
      '  rtt        : last=<span class="t-ok">' + edgeInfo.lastRtt.toFixed(1) + 'ms</span> · min=' + min + 'ms · avg=' + avg + 'ms · max=' + max + 'ms\n' +
      '  git_state  : rev=' + esc(DEPLOYED.rev) + ' · theme=' + esc(DEPLOYED.theme) + (cool > 0 ? ' · cooldown=' + cool + 's' : '')
    );
  }

  async function runPingCommand() {
    const targetHost = edgeInfo.connected ? '/api/edge (' + edgeInfo.colo + ')' : 'local-origin';
    appendLine('<span class="t-muted">PING ' + esc(targetHost) + ' via ' + esc(edgeInfo.proto) + ':</span>');
    const samples = [];
    for (let seq = 1; seq <= 4; seq++) {
      const r = await probeEdgeOnce();
      samples.push(r.rtt);
      appendLine('  <span class="t-ok">64 bytes</span> from ' + esc(r.colo.toLowerCase()) + ': seq=' + seq + ' tls=' + esc(edgeInfo.tls) + ' time=<span class="t-bold">' + r.rtt.toFixed(2) + ' ms</span>');
      if (seq < 4) {
        await new Promise(function (resolve) { setTimeout(resolve, 180); });
      }
    }
    const avg = (samples.reduce(function (a, b) { return a + b; }, 0) / samples.length).toFixed(2);
    enqueueBlock('<span class="t-dim">--- 4 probes transmitted, 4 received, avg ' + avg + ' ms ---</span>');
  }

  function padCol(text, width) {
    const s = String(text);
    return s.length >= width ? s.slice(0, width) : s + ' '.repeat(width - s.length);
  }

  function curlBoxRow(styledHtml, visLen) {
    const pad = ' '.repeat(Math.max(0, 72 - visLen));
    return '<span class="t-acc">│</span>' + styledHtml + pad + '<span class="t-acc">│</span>';
  }

  function curlKvRow(label, styledValHtml, visValLen) {
    const keyCol = esc(padCol(' ' + label, 11));
    return curlBoxRow('<span class="t-dim">' + keyCol + '</span>' + styledValHtml, 11 + visValLen);
  }

  function runCurlPreview() {
    const host = (window.location && window.location.host) ? window.location.host : 'evtushenko.pages.dev';
    const rule = '─'.repeat(72);
    const gzipLabel = DEPLOYED.gzipKb ? (DEPLOYED.gzipKb + ' KB') : '-- KB';
    const gitopsVis = 'theme=' + DEPLOYED.theme + ' · rev=' + DEPLOYED.rev + ' · gzip=' + gzipLabel;
    const gitopsHtml =
      'theme=<span class="t-bold">' + esc(DEPLOYED.theme) + '</span>' +
      '<span class="t-dim"> · </span>rev=<span class="t-acc">' + esc(DEPLOYED.rev) + '</span>' +
      '<span class="t-dim"> · </span>gzip=' + esc(gzipLabel);

    const h1Vis = ' IVAN EVTUSHENKO · DevOps / Platform Engineer';
    const h1Html = ' <span class="t-bold">IVAN EVTUSHENKO</span><span class="t-dim"> · </span><span class="t-acc">DevOps / Platform Engineer</span>';
    const h2Vis = ' Kubernetes (HA, Cilium eBPF) · GitOps (ArgoCD, FluxCD) · Terraform';
    const h3Vis = ' Kubernetes Operators & Platform Tooling in Go, Rust, Python';
    const webUrl = 'https://evtushenko.pages.dev';
    const ossUrl = 'https://github.com/Dusyachkin/cnpg-mint';
    const ossNote = ' (Go K8s DR Operator)';
    const ghUrl = 'https://github.com/Dusyachkin';
    const tgUrl = 'https://t.me/Dusyachkin';
    const tgNote = ' (@Dusyachkin)';
    const email = 'dusyachkin@gmail.com';

    enqueueBlock(
      '<span class="t-dim"># $ curl -sL ' + esc(host) + ' (Cloudflare Pages _middleware.js)</span>\n' +
      '<span class="t-acc">┌' + rule + '┐</span>\n' +
      curlBoxRow(h1Html, h1Vis.length) + '\n' +
      curlBoxRow(esc(h2Vis), h2Vis.length) + '\n' +
      curlBoxRow(esc(h3Vis), h3Vis.length) + '\n' +
      '<span class="t-acc">├' + rule + '┤</span>\n' +
      curlKvRow('gitops', gitopsHtml, gitopsVis.length) + '\n' +
      '<span class="t-acc">├' + rule + '┤</span>\n' +
      curlKvRow('web', esc(webUrl), webUrl.length) + '\n' +
      curlKvRow('oss', '<span class="t-acc">' + esc(ossUrl) + '</span><span class="t-dim">' + esc(ossNote) + '</span>', ossUrl.length + ossNote.length) + '\n' +
      curlKvRow('github', esc(ghUrl), ghUrl.length) + '\n' +
      curlKvRow('telegram', esc(tgUrl) + '<span class="t-dim">' + esc(tgNote) + '</span>', tgUrl.length + tgNote.length) + '\n' +
      curlKvRow('email', esc(email), email.length) + '\n' +
      '<span class="t-acc">└' + rule + '┘</span>'
    );
  }

  // Git-only Theme Rollout Pipeline (Zero Local Preview)
  function setDeployBusy(nextBusy) {
    deployBusy = Boolean(nextBusy);
    rootEl.setAttribute('data-deploy-busy', String(deployBusy));
    updateUI();
  }

  function hasCompletedStep(jobs, stepKeywords) {
    const allSteps = [];
    (jobs || []).forEach(function (j) {
      if (Array.isArray(j.steps)) {
        j.steps.forEach(function (s) { allSteps.push(s); });
      }
    });
    if (!allSteps.length) return null;
    const matched = allSteps.filter(function (s) {
      const lower = String(s.name || '').toLowerCase();
      return stepKeywords.some(function (kw) { return lower.indexOf(kw) !== -1; });
    });
    if (!matched.length) return null;
    if (matched.some(function (s) { return s.status === 'completed' && s.conclusion && s.conclusion !== 'success' && s.conclusion !== 'skipped'; })) {
      return 'failed';
    }
    if (matched.every(function (s) { return s.status === 'completed'; })) {
      return 'done';
    }
    if (matched.some(function (s) { return s.status === 'in_progress' || s.status === 'completed'; })) {
      return 'running';
    }
    return 'queued';
  }

  function logStepTransition(stepNum, label, state, seenMap, key, runTag) {
    if (!state || state === 'queued') return;
    if (seenMap[key] === state) return;
    if (seenMap[key] === 'done' || seenMap[key] === 'failed') return;
    seenMap[key] = state;
    if (state === 'failed') {
      appendLine('  <span class="t-err">[' + stepNum + '/5]</span> ' + runTag + ': ' + label + ' ... <span class="t-err">FAILED</span>');
    } else if (state === 'done') {
      appendLine('  <span class="t-ok">[' + stepNum + '/5]</span> ' + runTag + ': ' + label + ' ... <span class="t-ok">' + (stepNum === 4 ? 'done' : 'pass') + '</span>');
    } else if (state === 'running') {
      appendLine('  <span class="t-ok">[' + stepNum + '/5]</span> ' + runTag + ': ' + label + ' ... <span class="t-ok">' + (stepNum === 4 ? 'deploying' : 'running') + '</span>');
    }
  }

  async function waitForLiveBuildSha(targetSha, maxAttempts) {
    for (let i = 0; i < maxAttempts; i++) {
      try {
        const res = await fetchWithTimeout('/build-info.json?t=' + Date.now(), { cache: 'no-store' }, 4000);
        if (res.ok) {
          const info = await res.json();
          if (info && info.commit_sha === targetSha) {
            return info;
          }
        }
      } catch (_) {}
      await new Promise(function (r) { setTimeout(r, 1500); });
    }
    return null;
  }

  async function runDryRunSimulation(targetTheme) {
    const steps = [
      { delay: 220, msg: '<span class="t-ok">[1/5]</span> <span class="t-warn">[dry-run]</span> commit site/state.json (theme=' + esc(targetTheme) + ') -> main' },
      { delay: 320, msg: '<span class="t-ok">[2/5]</span> <span class="t-warn">[dry-run]</span> Gitleaks scan &amp; unit tests ... <span class="t-ok">pass</span>' },
      { delay: 300, msg: '<span class="t-ok">[3/5]</span> <span class="t-warn">[dry-run]</span> Build static site (scripts/build_site.py) ... <span class="t-ok">pass</span>' },
      { delay: 320, msg: '<span class="t-ok">[4/5]</span> <span class="t-warn">[dry-run]</span> Deploy to Cloudflare Pages ... <span class="t-ok">done</span>' },
      { delay: 220, msg: '<span class="t-ok">[5/5]</span> <span class="t-warn">[dry-run]</span> Verify /build-info.json ... <span class="t-acc t-bold">SIMULATED</span>' }
    ];
    for (let i = 0; i < steps.length; i++) {
      await new Promise(function (r) { setTimeout(r, prefersReduced ? 25 : steps[i].delay); });
      appendLine('  ' + steps[i].msg);
    }
    showToast('Dry-run complete (HEAD unchanged at ' + DEPLOYED.rev + ')');
    enqueueBlock(
      '<span class="t-ok">[dry-run complete]</span> HEAD remains at <span class="t-bold">' + esc(DEPLOYED.rev) + '</span> (theme=<span class="t-bold">' + esc(DEPLOYED.theme) + '</span>; theme only changes via real Git deploy).\n' +
      '  Run ' + cmdChipHtml('deploy ' + targetTheme) + ' on Cloudflare Pages to commit live.'
    );
  }

  function finalizeRollout(fullSha, newShortSha, nextTheme, liveInfo) {
    const oldTheme = DEPLOYED.theme;
    DEPLOYED.prevTheme = liveInfo && liveInfo.state && liveInfo.state.previous
      ? validTheme(liveInfo.state.previous.theme, oldTheme)
      : oldTheme;
    DEPLOYED.theme = validTheme(nextTheme, DEPLOYED.theme);
    DEPLOYED.sha = validFullSha(fullSha, DEPLOYED.sha);
    DEPLOYED.rev = validShortSha(newShortSha, DEPLOYED.sha.slice(0, 7));
    if (liveInfo && typeof liveInfo.homepage_gzip_bytes === 'number' && Number.isFinite(liveInfo.homepage_gzip_bytes) && liveInfo.homepage_gzip_bytes > 0) {
      DEPLOYED.gzipKb = (liveInfo.homepage_gzip_bytes / 1024).toFixed(1);
    }

    withWavefront(function () {
      rootEl.setAttribute('data-theme', DEPLOYED.theme);
      updateUI();
    });

    showToast('Live at rev ' + DEPLOYED.rev + ' -> theme=' + DEPLOYED.theme);
    enqueueBlock(
      '<span class="t-ok">[synced]</span> HEAD is now <span class="t-bold">' + esc(DEPLOYED.rev) + '</span> (theme=<span class="t-bold">' + esc(DEPLOYED.theme) + '</span>, rollback=' + esc(DEPLOYED.prevTheme) + ')'
    );
  }

  async function tailLiveGithubActions(targetSha, targetTheme) {
    const shortSha = targetSha.slice(0, 7);
    const seenSteps = dict({ verify: '', build: '', deploy: '' });
    let consecutiveErrors = 0;

    for (let attempt = 0; attempt < 90; attempt++) {
      await new Promise(function (r) { setTimeout(r, 2000); });
      let res = null;
      let data = null;
      try {
        res = await fetchWithTimeout('/api/status?sha=' + encodeURIComponent(targetSha), { cache: 'no-store' }, 6000);
        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        if (ctype.indexOf('application/json') !== -1) {
          data = await res.json().catch(function () { return null; });
        }
      } catch (_) {
        consecutiveErrors++;
        if (consecutiveErrors >= 5) {
          enqueueBlock('  <span class="t-err">[status offline]</span> Lost contact with /api/status; check GitHub Actions for commit ' + esc(shortSha) + '.');
          showToast('Lost contact with /api/status', true);
          return;
        }
        continue;
      }

      if (data && data.mode === 'readonly') {
        enqueueBlock('  <span class="t-warn">[readonly]</span> /api/status is in readonly mode; cannot tail workflow run for ' + esc(shortSha) + '.');
        return;
      }

      if (!res || !res.ok || !data) {
        if (res && res.status === 400) {
          enqueueBlock('  <span class="t-err">[status rejected]</span> ' + esc((data && data.error) || 'Invalid status query (HTTP 400).'));
          return;
        }
        consecutiveErrors++;
        if (consecutiveErrors >= 5) {
          enqueueBlock('  <span class="t-err">[status unavailable]</span> /api/status returned HTTP ' + (res ? res.status : 'ERR') + ' repeatedly.');
          showToast('Status polling unavailable', true);
          return;
        }
        continue;
      }

      consecutiveErrors = 0;
      if (typeof data.cooldown_remaining === 'number' && data.cooldown_remaining > 0) {
        startCooldown(data.cooldown_remaining);
      }

      const run = data.run;
      if (!run) continue;

      const jobs = run.jobs || [];
      const runTag = isSafeGithubUrl(run.html_url)
        ? '<a class="t-link" href="' + esc(run.html_url) + '" target="_blank" rel="noopener">run #' + esc(run.run_number) + '</a>'
        : 'run #' + esc(run.run_number);

      logStepTransition(2, 'Gitleaks scan &amp; tests', hasCompletedStep(jobs, ['gitleaks', 'run tests']), seenSteps, 'verify', runTag);
      logStepTransition(3, 'Build static site', hasCompletedStep(jobs, ['build static site']), seenSteps, 'build', runTag);
      logStepTransition(4, 'Deploy to Cloudflare Pages', hasCompletedStep(jobs, ['deploy to cloudflare']), seenSteps, 'deploy', runTag);

      if (run.status === 'completed') {
        if (run.conclusion === 'success') {
          appendLine('  <span class="t-acc">[5/5]</span> Verifying live /build-info.json SHA == ' + esc(shortSha) + ' ...');
          const liveInfo = await waitForLiveBuildSha(targetSha, 24);
          if (liveInfo) {
            appendLine('  <span class="t-ok">[5/5]</span> /build-info.json propagated (' + esc(shortSha) + ') -> <span class="t-acc t-bold">LIVE</span>');
            finalizeRollout(targetSha, shortSha, targetTheme, liveInfo);
          } else {
            appendLine('  <span class="t-warn">[5/5]</span> Build succeeded; edge cache propagating (' + esc(shortSha) + ')');
            finalizeRollout(targetSha, shortSha, targetTheme, null);
          }
        } else {
          enqueueBlock('  <span class="t-err">[failed]</span> GitHub Actions ' + runTag + ' concluded with: ' + esc(run.conclusion || 'failure'));
          showToast('Pipeline failed: ' + (run.conclusion || 'error'), true);
        }
        return;
      }
    }

    enqueueBlock('  <span class="t-warn">[timeout]</span> Still propagating on GitHub Actions; check repository workflow runs.');
  }

  async function runGitDeploy(mode, requestedTheme, dryRun) {
    if (deployBusy) {
      appendLine('<span class="t-warn">[pipeline]</span> A GitOps rollout is already in progress.');
      return;
    }

    const isRollback = mode === 'rollback';
    const targetTheme = isRollback ? DEPLOYED.prevTheme : requestedTheme;

    if (!isRollback && (!targetTheme || THEMES.indexOf(targetTheme) === -1)) {
      enqueueBlock(
        '<span class="t-err">Unknown theme "' + esc(requestedTheme || '') + '".</span> Choose: ' +
        THEMES.filter(function (t) { return t !== DEPLOYED.theme; }).map(function (t) { return cmdChipHtml('deploy ' + t); }).join(' ')
      );
      return;
    }

    if (targetTheme === DEPLOYED.theme) {
      enqueueBlock(
        isRollback
          ? '<span class="t-warn">[no-op]</span> Previous theme already matches live HEAD (<span class="t-bold">' + esc(DEPLOYED.theme) + '</span>).'
          : '<span class="t-warn">[no-op]</span> Theme <span class="t-bold">' + esc(DEPLOYED.theme) + '</span> is already live at HEAD (' + esc(DEPLOYED.rev) + ').\n' +
            '  Deploy another theme: ' + THEMES.filter(function (t) { return t !== DEPLOYED.theme; }).map(function (t) { return cmdChipHtml('deploy ' + t); }).join(' ')
      );
      return;
    }

    if (!dryRun && cooldownLeft() > 0) {
      const left = cooldownLeft();
      enqueueBlock('<span class="t-warn">[429 cooldown]</span> Deploy cooldown active (' + left + 's remaining). Or run ' + cmdChipHtml('deploy ' + targetTheme + ' --dry-run') + '.');
      showToast('Cooldown active: ' + left + 's remaining', true);
      return;
    }

    setDeployBusy(true);
    try {
      if (dryRun) {
        appendLine('<span class="t-acc">[gitops]</span> Simulating pipeline -> theme=<span class="t-bold">' + esc(targetTheme) + '</span> ...');
        await runDryRunSimulation(targetTheme);
        return;
      }

      const payload = isRollback
        ? { action: 'rollback' }
        : { action: 'deploy', theme: targetTheme };

      appendLine('<span class="t-acc">[gitops]</span> POST /api/deploy (' + esc(payload.action) + ' -> theme=<span class="t-bold">' + esc(targetTheme) + '</span>) ...');

      if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') {
        enqueueBlock(
          '<span class="t-warn">[static-preview]</span> /api/deploy unavailable over file://.\n' +
          '  Run ' + cmdChipHtml('deploy ' + targetTheme + ' --dry-run') + ' to test locally.'
        );
        return;
      }

      try {
        const res = await fetchWithTimeout('/api/deploy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }, 12000);
        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        const body = ctype.indexOf('application/json') !== -1 ? await res.json().catch(function () { return {}; }) : {};

        if (res.status === 404 || res.status === 405 || ctype.indexOf('application/json') === -1) {
          enqueueBlock(
            '<span class="t-warn">[static-preview]</span> Cloudflare Pages Functions (/api/deploy) not mounted on this static server.\n' +
            '  Run ' + cmdChipHtml('deploy ' + targetTheme + ' --dry-run') + ' to simulate locally.'
          );
          return;
        }

        if (res.status === 503 && body.mode === 'readonly') {
          enqueueBlock(
            '<span class="t-warn">[readonly]</span> ' + esc(body.error || 'Live GitHub commits disabled (GITHUB_TOKEN not configured).') + '\n' +
            '  Run ' + cmdChipHtml('deploy ' + targetTheme + ' --dry-run') + ' to simulate locally.'
          );
          showToast('Readonly mode: GITHUB_TOKEN not configured', true);
          return;
        }

        if (res.status === 429) {
          const retry = Number(body.retry_after) || 90;
          startCooldown(retry);
          enqueueBlock('<span class="t-warn">[429 cooldown]</span> ' + esc(body.error || ('Cooldown active. Try again in ' + retry + 's.')));
          showToast('Cooldown active: ' + retry + 's remaining', true);
          return;
        }

        if (res.status === 409) {
          enqueueBlock('<span class="t-warn">[409 conflict]</span> ' + esc(body.error || 'Another deploy is already in progress. Retry shortly.'));
          showToast('409 Conflict: another deploy is in progress', true);
          return;
        }

        if (!res.ok || !body.ok || typeof body.commit_sha !== 'string' || !SAFE_HEX_SHA_RE.test(body.commit_sha)) {
          enqueueBlock('<span class="t-err">[deploy rejected]</span> ' + esc(body.error || ('HTTP ' + res.status)));
          showToast(body.error || ('Deploy failed (HTTP ' + res.status + ')'), true);
          return;
        }

        const fullSha = body.commit_sha;
        const shortSha = fullSha.slice(0, 7);
        const committedTheme = body.state ? validTheme(body.state.theme, targetTheme) : targetTheme;
        startCooldown(Number(body.cooldown_seconds) || 90);

        const shaHtml = isSafeGithubUrl(body.commit_url)
          ? '<a class="t-link" href="' + esc(body.commit_url) + '" target="_blank" rel="noopener">' + esc(shortSha) + ' ↗</a>'
          : '<span class="t-acc">' + esc(shortSha) + '</span>';

        appendLine('  <span class="t-ok">[1/5]</span> Committed <span class="t-bold">site/state.json</span> (theme=' + esc(committedTheme) + ') to main (' + shaHtml + ')');
        await tailLiveGithubActions(fullSha, committedTheme);
      } catch (err) {
        const isTimeout = err && err.name === 'AbortError';
        enqueueBlock(
          '<span class="t-err">[network]</span> ' + (isTimeout ? 'Timed out contacting /api/deploy.' : ('Could not reach /api/deploy (' + esc(err && err.message ? err.message : 'offline') + ').'))
        );
      }
    } finally {
      setDeployBusy(false);
    }
  }

  function runDeployOverview() {
    const cool = cooldownLeft();
    const coolNote = cool > 0 ? (' <span class="t-warn">(cooldown ' + cool + 's)</span>') : '';
    const candidates = THEMES.filter(function (t) { return t !== DEPLOYED.theme; });
    enqueueBlock(
      '<span class="t-bold">GITOPS STATE // site/state.json</span>' + coolNote + '\n' +
      '  live HEAD  : <span class="t-bold">' + esc(DEPLOYED.theme) + '</span> @ <span class="t-acc">' + esc(DEPLOYED.rev) + '</span> (previous: ' + esc(DEPLOYED.prevTheme) + ')\n' +
      '  deploy new : ' + candidates.map(function (t) { return cmdChipHtml('deploy ' + t); }).join('  ') + '  ' + cmdChipHtml('rollback')
    );
  }

  function executeWorkDetail(rawId) {
    const clean = String(rawId || '').replace(/^0+/, '');
    const norm = clean.length === 1 ? '0' + clean : clean;
    if (!hasOwn(WORK_ITEMS, norm)) {
      enqueueBlock('<span class="t-err">Unknown case "' + esc(rawId) + '".</span> Choose: ' + ['01', '02', '03', '04'].map(function (k) { return cmdChipHtml('work ' + k, k); }).join(' '));
      return;
    }
    const item = WORK_ITEMS[norm];
    const bullets = item.notes.map(function (n) { return '  <span class="t-acc">▪</span> ' + esc(n); }).join('\n');
    const repoLine = item.repo
      ? '\n<span class="t-muted">Repo:</span>   <a class="t-link" href="' + esc(item.repo) + '" target="_blank" rel="noopener">' + esc(item.repo) + ' ↗</a>'
      : '';
    enqueueBlock(
      '<span class="t-acc t-bold">' + item.id + ' // ' + esc(item.title) + '</span>\n' +
      '<span class="t-muted">Impact:</span> ' + esc(item.kpi) + '\n' +
      '<span class="t-muted">Stack:</span>  ' + esc(item.stack) + repoLine + '\n' +
      bullets
    );
  }

  // Lazy /fractal.js loader
  let fractalLoading = false;
  let fractalLaunchPending = false;
  const fractalWaiters = [];
  const fractalHost = {
    prefersReduced: prefersReduced,
    coarsePointer: coarsePointer,
    log: enqueueBlock,
    chip: cmdChipHtml,
    sweep: triggerLaserSweep,
    focusInput: function () {
      if (!coarsePointer) termInput.focus();
    }
  };

  function isFractalOpen() {
    return Boolean(fractalLaunchPending || (window.siteFractal && window.siteFractal.isActive()));
  }

  function loadFractalScript(cb, reportError) {
    if (window.siteFractal) {
      if (cb) cb(window.siteFractal);
      return;
    }
    if (cb) {
      fractalWaiters.push({ cb: cb, reportError: Boolean(reportError) });
    }
    if (fractalLoading) return;
    fractalLoading = true;

    const script = document.createElement('script');
    script.src = '/fractal.js';
    script.async = true;
    script.addEventListener('load', function () {
      fractalLoading = false;
      const api = window.siteFractal;
      while (fractalWaiters.length) {
        const waiter = fractalWaiters.shift();
        if (api) {
          waiter.cb(api);
        } else if (waiter.reportError) {
          enqueueBlock('<span class="t-err">[fractal]</span> Failed to initialize /fractal.js.');
        }
      }
    });
    script.addEventListener('error', function () {
      fractalLoading = false;
      fractalLaunchPending = false;
      if (script.parentElement && typeof script.parentElement.removeChild === 'function') {
        script.parentElement.removeChild(script);
      }
      while (fractalWaiters.length) {
        const waiter = fractalWaiters.shift();
        if (waiter.reportError) {
          enqueueBlock('<span class="t-err">[fractal]</span> Could not load /fractal.js over ' + esc(window.location.protocol) + '.');
        }
      }
    });
    document.body.appendChild(script);
  }

  function preloadFractalScript() {
    loadFractalScript(null, false);
  }

  function launchFractal() {
    if (fractalLaunchPending) return;
    fractalLaunchPending = true;
    if (typeof termInput.blur === 'function') {
      termInput.blur();
    }
    loadFractalScript(function (api) {
      fractalLaunchPending = false;
      api.launch(fractalHost);
    }, true);
  }

  function closeFractal(silent) {
    fractalLaunchPending = false;
    if (window.siteFractal) {
      window.siteFractal.close(silent);
    }
  }

  // Shell command dispatcher
  const cmdHistory = ['edge', 'curl', 'cnpg-mint'];
  let histCursor = cmdHistory.length;

  const COMMAND_NAMES = [
    'help', 'deploy', 'rollback', 'edge', 'ping', 'curl',
    'break-ui', 'reconcile', 'fractal',
    'cnpg-mint', 'work', 'stack', 'whoami', 'contact', 'clear'
  ];

  const COMPLETION_POOLS = dict({
    deploy: THEMES,
    work: ['01', '02', '03', '04'],
    stack: ['k8s', 'gitops', 'data', 'obs', 'code', 'go', 'rust', 'python']
  });

  function executeCommand(rawLine) {
    const line = String(rawLine || '').trim();
    appendLine('<span class="t-acc">ivan@edge:~$</span> ' + esc(line));
    if (!line) return;

    if (cmdHistory[cmdHistory.length - 1] !== line) {
      cmdHistory.push(line);
    }
    histCursor = cmdHistory.length;

    const tokens = line.split(/\s+/);
    const cmd = tokens[0].toLowerCase();
    const arg1 = (tokens[1] || '').toLowerCase();
    const arg2 = (tokens[2] || '').toLowerCase();
    const hasDryFlag = arg1 === '--dry-run' || arg2 === '--dry-run' || arg2 === 'dry-run';

    if (cmd === 'cnpg-mint') {
      executeWorkDetail('01');
      return;
    }

    if (cmd === 'cat' && line.toLowerCase().indexOf('state.json') !== -1) {
      enqueueBlock(
        '<span class="t-muted">{\n' +
        '  "theme": "' + esc(DEPLOYED.theme) + '",\n' +
        '  "head_rev": "' + esc(DEPLOYED.rev) + '",\n' +
        '  "previous": { "theme": "' + esc(DEPLOYED.prevTheme) + '" }\n' +
        '}</span>'
      );
      return;
    }

    switch (cmd) {
      case 'help':
      case '?':
        enqueueBlock(
          '<span class="t-bold">COMMANDS</span>\n' +
          '  ' + cmdChipHtml('deploy') + ' <span class="t-dim">&lt;theme&gt;</span>   Commit theme to Git (' + THEMES.map(function (t) { return cmdChipHtml('deploy ' + t, t); }).join(' ') + ')\n' +
          '  ' + cmdChipHtml('rollback') + '         Roll back site/state.json to previous theme (' + esc(DEPLOYED.prevTheme) + ')\n' +
          '  ' + cmdChipHtml('edge') + ' / ' + cmdChipHtml('ping') + '      Cloudflare edge PoP, TLS &amp; live RTT probes\n' +
          '  ' + cmdChipHtml('curl') + '             Preview $ curl -sL ANSI terminal card\n' +
          '  ' + cmdChipHtml('break-ui') + '         Strip CSS skin into raw dashed wireframe (' + cmdChipHtml('reconcile') + ' to restore)\n' +
          '  ' + cmdChipHtml('fractal') + '          3D ASCII Menger sponge raymarcher (Esc to exit)\n' +
          '  ' + cmdChipHtml('cnpg-mint') + '        Go Kubernetes DR operator architecture\n' +
          '  ' + cmdChipHtml('work') + ' <span class="t-dim">[01..04]</span>    Engineering case studies\n' +
          '  ' + cmdChipHtml('stack') + ' <span class="t-dim">[filter]</span>   Platform &amp; languages matrix\n' +
          '  ' + cmdChipHtml('whoami') + ' / ' + cmdChipHtml('contact') + ' Profile &amp; direct links\n' +
          '  ' + cmdChipHtml('clear') + '            Clear console <span class="t-dim">(Ctrl+L)</span>'
        );
        break;

      case 'deploy':
        if (!arg1) {
          runDeployOverview();
        } else if (arg1 === '--dry-run' || arg1 === 'dry-run') {
          const fallbackTarget = THEMES.find(function (t) { return t !== DEPLOYED.theme; }) || 'paper';
          runGitDeploy('deploy', fallbackTarget, true);
        } else {
          runGitDeploy('deploy', arg1, hasDryFlag);
        }
        break;

      case 'rollback':
        runGitDeploy('rollback', '', hasDryFlag);
        break;

      case 'theme':
        if (!arg1) {
          runDeployOverview();
        } else if (THEMES.indexOf(arg1) !== -1) {
          enqueueBlock(
            '<span class="t-warn">[git-only]</span> Local theme preview is disabled: theme changes happen strictly via Git.\n' +
            '  Commit <span class="t-bold">' + esc(arg1) + '</span> via ' + cmdChipHtml('deploy ' + arg1) + '.'
          );
        } else {
          enqueueBlock('<span class="t-err">Unknown theme "' + esc(arg1) + '".</span> Allowed: ' + THEMES.join(', '));
        }
        break;

      case 'edge':
        runEdgeCommand();
        break;

      case 'ping':
        runPingCommand();
        break;

      case 'curl':
        runCurlPreview();
        break;

      case 'break-ui':
      case 'fault':
      case 'panic':
      case 'wireframe':
        setUiFault(true, false);
        break;

      case 'reconcile':
      case 'restore':
      case 'heal':
        closeFractal(true);
        setUiFault(false, false);
        break;

      case 'fractal':
      case 'menger':
      case 'ascii':
        launchFractal();
        break;

      case 'work':
      case 'projects':
        if (arg1) {
          executeWorkDetail(arg1);
        } else {
          enqueueBlock(
            '<span class="t-bold">SELECTED WORK</span>\n' +
            '  ' + cmdChipHtml('work 01', '01') + '  <span class="t-bold">cnpg-mint - Kubernetes DR Operator</span>  <span class="t-acc">OSS Go</span> <span class="t-dim">· pg_amcheck · RTO/RPO</span>\n' +
            '  ' + cmdChipHtml('work 02', '02') + '  <span class="t-bold">Production HA Kubernetes Platform</span>   <span class="t-dim">45+ services · ArgoCD · Cilium</span>\n' +
            '  ' + cmdChipHtml('work 03', '03') + '  <span class="t-bold">Multi-Cloud GitOps &amp; Outage DR</span>      <span class="t-dim">FluxCD · Terraform · PITR</span>\n' +
            '  ' + cmdChipHtml('work 04', '04') + '  <span class="t-bold">Internal Platform &amp; NetOps Services</span> <span class="t-dim">Rust control/edge · Python</span>'
          );
        }
        break;

      case 'stack': {
        const rows = arg1
          ? STACK_ROWS.filter(function (r) {
              return r.key.indexOf(arg1) !== -1 || r.name.toLowerCase().indexOf(arg1) !== -1 || r.items.toLowerCase().indexOf(arg1) !== -1;
            })
          : STACK_ROWS;
        if (!rows.length) {
          enqueueBlock('<span class="t-warn">No stack row matching "' + esc(arg1) + '".</span> Try: k8s, gitops, data, obs, code, go, rust');
          break;
        }
        const lines = rows.map(function (r) {
          const pad = (r.name + '                ').slice(0, 15);
          return '  <span class="t-bold">' + esc(pad) + '</span> <span class="t-muted">' + esc(r.items) + '</span>';
        }).join('\n');
        enqueueBlock('<span class="t-bold">STACK</span>\n' + lines);
        break;
      }

      case 'whoami':
        enqueueBlock(
          '<span class="t-bold">Ivan Evtushenko</span> <span class="t-acc">· DevOps / Platform Engineer</span>\n' +
          'Declarative HA Kubernetes platforms across on-prem &amp; cloud, GitOps (ArgoCD, FluxCD),\n' +
          'Cilium eBPF, CloudNativePG, and Kubernetes operators / tooling in Go, Rust, Python.'
        );
        break;

      case 'contact':
      case 'links':
        enqueueBlock(
          '<span class="t-bold">CONTACT</span>\n' +
          '  telegram   <a class="t-link" href="https://t.me/Dusyachkin" target="_blank" rel="noopener">https://t.me/Dusyachkin</a>\n' +
          '  github     <a class="t-link" href="https://github.com/Dusyachkin" target="_blank" rel="noopener">https://github.com/Dusyachkin</a>\n' +
          '  cnpg-mint  <a class="t-link" href="https://github.com/Dusyachkin/cnpg-mint" target="_blank" rel="noopener">https://github.com/Dusyachkin/cnpg-mint</a>\n' +
          '  email      <a class="t-link" href="mailto:dusyachkin@gmail.com">dusyachkin@gmail.com</a>'
        );
        break;

      case 'clear':
      case 'cls':
        clearTerminal();
        break;

      default:
        enqueueBlock('<span class="t-err">command not found: ' + esc(cmd) + '</span> <span class="t-dim">(try</span> ' + cmdChipHtml('help') + '<span class="t-dim">)</span>');
        break;
    }
  }

  // Autocomplete & keyboard handling
  function computeCompletion(raw) {
    const trimmedLead = raw.replace(/^\s+/, '');
    if (!trimmedLead) return null;
    const hasTrailingSpace = /\s$/.test(trimmedLead);
    const parts = trimmedLead.trim().split(/\s+/);

    if (parts.length === 1 && !hasTrailingSpace) {
      const prefix = parts[0].toLowerCase();
      const matches = COMMAND_NAMES.filter(function (c) { return c.indexOf(prefix) === 0; });
      return { token: parts[0], matches: matches, base: '' };
    }

    const cmd = parts[0].toLowerCase();
    const argPrefix = hasTrailingSpace ? '' : (parts[1] || '').toLowerCase();
    if (parts.length > 2 || (parts.length === 2 && hasTrailingSpace)) return null;

    const pool = hasOwn(COMPLETION_POOLS, cmd) ? COMPLETION_POOLS[cmd] : null;
    if (!pool || !pool.length) return null;
    const matches = pool.filter(function (item) { return item.indexOf(argPrefix) === 0; });
    return { token: hasTrailingSpace ? '' : parts[1], matches: matches, base: parts[0] + ' ' };
  }

  function updateGhost() {
    const val = termInput.value;
    if (!val) {
      ghostHint.innerHTML = '';
      return;
    }
    const comp = computeCompletion(val);
    if (!comp || !comp.matches.length) {
      ghostHint.innerHTML = '';
      return;
    }
    const best = comp.matches[0];
    const typed = comp.token;
    if (best.toLowerCase().indexOf(typed.toLowerCase()) !== 0 || best.length <= typed.length) {
      ghostHint.innerHTML = '';
      return;
    }
    ghostHint.innerHTML = esc(val) + '<i>' + esc(best.slice(typed.length)) + '</i>';
  }

  let tabSession = null;

  termForm.addEventListener('submit', function (e) {
    e.preventDefault();
    if (isFractalOpen()) return;
    const val = termInput.value;
    termInput.value = '';
    tabSession = null;
    updateGhost();
    executeCommand(val);
  });

  termInput.addEventListener('input', function () {
    if (isFractalOpen()) return;
    tabSession = null;
    updateGhost();
  });

  termInput.addEventListener('keydown', function (e) {
    if (isFractalOpen()) return;
    if (e.key !== 'Tab') tabSession = null;

    if (e.key === 'Tab') {
      e.preventDefault();
      if (tabSession && tabSession.matches.length > 1) {
        tabSession.idx = (tabSession.idx + (e.shiftKey ? tabSession.matches.length - 1 : 1)) % tabSession.matches.length;
        const pick = tabSession.matches[tabSession.idx];
        const suffix = tabSession.base === '' && hasOwn(COMPLETION_POOLS, pick) ? ' ' : '';
        termInput.value = tabSession.base + pick + suffix;
        updateGhost();
        return;
      }
      const comp = computeCompletion(termInput.value);
      if (!comp || !comp.matches.length) return;
      if (comp.matches.length === 1) {
        const suffix = comp.base === '' && hasOwn(COMPLETION_POOLS, comp.matches[0]) ? ' ' : '';
        termInput.value = comp.base + comp.matches[0] + suffix;
      } else {
        tabSession = { base: comp.base, matches: comp.matches, idx: 0 };
        const first = comp.matches[0];
        const suffix = comp.base === '' && hasOwn(COMPLETION_POOLS, first) ? ' ' : '';
        termInput.value = comp.base + first + suffix;
      }
      updateGhost();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!cmdHistory.length) return;
      histCursor = Math.max(0, histCursor - 1);
      termInput.value = cmdHistory[histCursor] || '';
      updateGhost();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (histCursor < cmdHistory.length - 1) {
        histCursor++;
        termInput.value = cmdHistory[histCursor];
      } else {
        histCursor = cmdHistory.length;
        termInput.value = '';
      }
      updateGhost();
    } else if (e.ctrlKey && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      clearTerminal();
    } else if (e.ctrlKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      appendLine('<span class="t-acc">ivan@edge:~$</span> ' + esc(termInput.value) + '<span class="t-err">^C</span>');
      termInput.value = '';
      updateGhost();
    }
  });

  // UI buttons wiring
  btnJumpConsole.addEventListener('click', function () {
    if (consoleSection && typeof consoleSection.scrollIntoView === 'function') {
      consoleSection.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth' });
    }
    termInput.focus();
  });

  btnBreakUi.addEventListener('click', function () {
    setUiFault(!uiFaulted, false);
  });

  btnBannerReconcile.addEventListener('click', function () {
    setUiFault(false, false);
  });

  btnClearTerm.addEventListener('click', function () {
    clearTerminal();
    if (!coarsePointer) termInput.focus();
  });

  document.querySelectorAll('[data-deploy-theme]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const target = btn.getAttribute('data-deploy-theme');
      executeCommand('deploy ' + target);
    });
  });

  btnRollback.addEventListener('click', function () {
    executeCommand('rollback');
  });

  document.querySelectorAll('[data-cmd]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      executeCommand(btn.getAttribute('data-cmd'));
      if (!coarsePointer && !isFractalOpen()) termInput.focus();
    });
  });

  termOut.addEventListener('click', function (e) {
    const btn = e.target.closest('[data-run-cmd]');
    if (btn) {
      executeCommand(btn.getAttribute('data-run-cmd'));
      if (!coarsePointer && !isFractalOpen()) termInput.focus();
      return;
    }
    if (e.target.closest('a')) return;
    const sel = window.getSelection ? String(window.getSelection()) : '';
    if (!coarsePointer && !sel && !isFractalOpen()) termInput.focus();
  });

  copyEmailBtn.addEventListener('click', function () {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText('dusyachkin@gmail.com').then(function () {
        emailCopyLabel.textContent = 'copied!';
        showToast('Copied dusyachkin@gmail.com to clipboard');
        setTimeout(function () { emailCopyLabel.textContent = 'dusyachkin@gmail.com'; }, 1600);
      }).catch(function () {
        window.location.href = 'mailto:dusyachkin@gmail.com';
      });
    } else {
      window.location.href = 'mailto:dusyachkin@gmail.com';
    }
  });

  consoleSection.addEventListener('mouseenter', preloadFractalScript, { once: true });
  termInput.addEventListener('focus', preloadFractalScript, { once: true });

  document.addEventListener('keydown', function (e) {
    if (isFractalOpen()) return;
    if (e.key === '/' && document.activeElement !== termInput && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
      e.preventDefault();
      if (consoleSection && typeof consoleSection.scrollIntoView === 'function') {
        consoleSection.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth' });
      }
      termInput.focus();
    }
  });

  // Init
  updateUI();
  updateEdgePill();
  printMotd();
  syncBuildInfoOnBoot();
  if (!isPageHidden()) {
    probeEdgeOnce();
  }
  startEdgePoll();
})();
