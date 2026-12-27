(function () {
  'use strict';

  const rootEl = document.documentElement;
  const fractalOverlay = document.getElementById('fractal-overlay');
  let fractalCanvas = document.getElementById('fractal-canvas');
  const fractalHud = document.getElementById('fractal-hud');
  const fractalTelemetry = document.getElementById('fractal-telemetry');
  const btnFractalShatter = document.getElementById('btn-fractal-shatter');
  const btnFractalPause = document.getElementById('btn-fractal-pause');
  const btnFractalExit = document.getElementById('btn-fractal-exit');
  const hudButtons = [btnFractalShatter, btnFractalPause, btnFractalExit];

  function dict(entries) {
    return Object.assign(Object.create(null), entries);
  }

  function isPageHidden() {
    return Boolean(document.hidden || document.visibilityState === 'hidden');
  }

  // Atlas layout: 0 = space, 1..12 = luminance ramp, 13..15 = directional beams, 16..127 = DOM ASCII
  const FRACTAL_GLYPHS = ' ·:-=+*#%░▒▓█─│┼';
  const EXTRA_DOM_GLYPHS = '┌┐└┘├┤▪↗';
  const glyphCodeMap = new Uint16Array(65536);
  const atlasChars = [];

  for (let i = 0; i < FRACTAL_GLYPHS.length; i++) {
    const ch = FRACTAL_GLYPHS.charAt(i);
    atlasChars.push(ch);
    if (i > 0) {
      glyphCodeMap[ch.charCodeAt(0)] = i;
    }
  }
  for (let code = 33; code <= 126; code++) {
    if (!glyphCodeMap[code] && atlasChars.length < 128) {
      glyphCodeMap[code] = atlasChars.length;
      atlasChars.push(String.fromCharCode(code));
    }
  }
  for (let i = 0; i < EXTRA_DOM_GLYPHS.length; i++) {
    const code = EXTRA_DOM_GLYPHS.charCodeAt(i);
    if (!glyphCodeMap[code] && atlasChars.length < 128) {
      glyphCodeMap[code] = atlasChars.length;
      atlasChars.push(EXTRA_DOM_GLYPHS.charAt(i));
    }
  }

  function glyphIndex(ch) {
    if (!ch) return 0;
    const code = ch.charCodeAt(0);
    return code < 65536 ? glyphCodeMap[code] : 0;
  }

  const GLYPH_H = 13;
  const GLYPH_V = 14;
  const GLYPH_TL = glyphIndex('┌');
  const GLYPH_TR = glyphIndex('┐');
  const GLYPH_BL = glyphIndex('└');
  const GLYPH_BR = glyphIndex('┘');

  const state = {
    active: false,
    paused: false,
    rafId: null,
    host: null,
    gl: null,
    glReady: false,
    glFailed: false,
    glOpenedOnCanvas: false,
    ctx2d: null,
    progRay: null,
    progComp: null,
    quadBuf: null,
    fbo: null,
    cellTex: null,
    atlasTex: null,
    domTex: null,
    uRay: null,
    uComp: null,
    atlas2d: null,
    atlasKey: '',
    themeSig: '',
    domBuf: null,
    fboW: 0,
    fboH: 0,
    palCss: null,
    palRgb: null,
    vw: 1280,
    vh: 720,
    dpr: 1,
    screenW: 1280,
    screenH: 720,
    cellW: 8,
    cellH: 14,
    atlasCellW: 8,
    atlasCellH: 14,
    cols: 160,
    rows: 52,
    lastTs: 0,
    elapsed: 0,
    shatterT: 0,
    speed: 1.0,
    walked: 0,
    fps: 60,
    hudTick: 1,
    keys: dict({}),
    ptrActive: false,
    ptrDown: false,
    ptrId: null,
    lastX: 0,
    lastY: 0,
    lastInputAt: -9
  };

  const camera = {
    x: 0,
    y: 0,
    z: 0.25,
    vx: 0,
    vy: 0,
    vz: 1,
    yaw: 0,
    pitch: 0,
    targetYaw: 0,
    targetPitch: 0,
    fx: 0,
    fy: 0,
    fz: 1,
    rx: 1,
    ry: 0,
    rz: 0,
    ux: 0,
    uy: 1,
    uz: 0,
    c1: 1,
    s1: 0,
    c2: 1,
    s2: 0,
    fov: 0.94,
    aspect: 1.77
  };

  function currentThemeSig() {
    return (rootEl.getAttribute('data-theme') || '') + '|' + (rootEl.getAttribute('data-fault-ui') || '');
  }

  function parseColorRgb(str, fallback) {
    if (!str) return fallback;
    if (str.charAt(0) === '#') {
      const hex = str.slice(1);
      if (hex.length === 3) {
        return [
          parseInt(hex.charAt(0) + hex.charAt(0), 16) || 0,
          parseInt(hex.charAt(1) + hex.charAt(1), 16) || 0,
          parseInt(hex.charAt(2) + hex.charAt(2), 16) || 0
        ];
      }
      if (hex.length >= 6) {
        return [
          parseInt(hex.slice(0, 2), 16) || 0,
          parseInt(hex.slice(2, 4), 16) || 0,
          parseInt(hex.slice(4, 6), 16) || 0
        ];
      }
    }
    const match = str.match(/(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    if (!match) return fallback;
    return [Number(match[1]) & 255, Number(match[2]) & 255, Number(match[3]) & 255];
  }

  function refreshPalette() {
    const fallbackCss = ['#fabd2f', '#ece0c6', '#9c9282', '#6a6358', '#b8bb26', '#fe8019', '#171817'];
    const fallbackRgb = [
      [250, 189, 47],
      [236, 224, 198],
      [156, 146, 130],
      [106, 99, 88],
      [184, 187, 38],
      [254, 128, 25],
      [23, 24, 23]
    ];
    const props = ['--accent', '--text', '--muted', '--dim', '--ok', '--warn', '--bg'];
    const cssOut = [];
    const rgbOut = [];
    let computed = null;
    if (typeof window.getComputedStyle === 'function') {
      try {
        computed = window.getComputedStyle(rootEl);
      } catch (_) {}
    }
    for (let i = 0; i < 7; i++) {
      const raw = computed && typeof computed.getPropertyValue === 'function'
        ? computed.getPropertyValue(props[i]).trim()
        : '';
      const colorStr = raw || fallbackCss[i];
      cssOut.push(colorStr);
      rgbOut.push(parseColorRgb(colorStr, fallbackRgb[i]));
    }
    state.palCss = cssOut;
    state.palRgb = rgbOut;
    state.themeSig = currentThemeSig();
  }

  // Shared 3D Menger sponge SDF (used by camera navigation and 2D fallback)
  function smoothStep(e0, e1, x) {
    const t = x <= e0 ? 0 : (x >= e1 ? 1 : (x - e0) / (e1 - e0));
    return t * t * (3 - 2 * t);
  }

  function triFold(val, period) {
    const half = period * 0.5;
    let modVal = (val + half) % period;
    if (modVal < 0) modVal += period;
    return Math.abs(modVal - half);
  }

  function sdfMenger(px, py, pz, maxOctaves, cone) {
    const qx = triFold(px, 4.0);
    const qy = triFold(py, 4.0);
    const qz = triFold(pz, 4.0);

    const bx = qx - 1.52;
    const by = qy - 1.52;
    const bz = qz - 1.52;
    const ox = bx > 0 ? bx : 0;
    const oy = by > 0 ? by : 0;
    const oz = bz > 0 ? bz : 0;
    const bMax = bx > by ? (bx > bz ? bx : bz) : (by > bz ? by : bz);
    const dBox = (bMax < 0 ? bMax : 0) + Math.sqrt(ox * ox + oy * oy + oz * oz);

    const mxy = (qx > qy ? qx : qy) - 0.88;
    const myz = (qy > qz ? qy : qz) - 0.88;
    const mxz = (qx > qz ? qx : qz) - 0.88;
    const dBridge = mxy < myz ? (mxy < mxz ? mxy : mxz) : (myz < mxz ? myz : mxz);
    let dist = dBox < dBridge ? dBox : dBridge;

    const c1 = camera.c1;
    const s1 = camera.s1;
    const c2 = camera.c2;
    const s2 = camera.s2;
    let scale = 1.0;

    for (let i = 0; i < maxOctaves; i++) {
      const weight = cone > 0 ? smoothStep(0.48, 1.5, 1.0 / (scale * cone)) : 1.0;
      if (weight <= 0.002) break;

      const per = 3.0 / scale;
      let rx = triFold(px, per) * scale;
      let ry = triFold(py, per) * scale;
      let rz = triFold(pz, per) * scale;

      if (i >= 1) {
        const tx = Math.abs(rx * c1 - ry * s1);
        const ty = Math.abs(rx * s1 + ry * c1);
        rx = tx;
        ry = Math.abs(ty * c2 - rz * s2);
        rz = Math.abs(ty * s2 + rz * c2);
      }

      const da = rx > ry ? rx : ry;
      const db = ry > rz ? ry : rz;
      const dc = rz > rx ? rz : rx;
      const cross = da < db ? (da < dc ? da : dc) : (db < dc ? db : dc);
      const hole = i === 0 ? 0.60 : 0.53;
      const carve = ((hole - cross) / scale) * weight;
      if (carve > dist) dist = carve;
      scale *= 3.0;
    }
    return dist;
  }

  function navDistance(px, py, pz) {
    return sdfMenger(px, py, pz, 4, 0);
  }

  function navGradient(px, py, pz) {
    const eps = 0.025;
    const d1 = navDistance(px + eps, py - eps, pz - eps);
    const d2 = navDistance(px - eps, py - eps, pz + eps);
    const d3 = navDistance(px - eps, py + eps, pz - eps);
    const d4 = navDistance(px + eps, py + eps, pz + eps);
    const gx = d1 - d2 - d3 + d4;
    const gy = -d1 - d2 + d3 + d4;
    const gz = -d1 + d2 - d3 + d4;
    const inv = 1.0 / (Math.sqrt(gx * gx + gy * gy + gz * gz) || 1.0);
    return [gx * inv, gy * inv, gz * inv];
  }

  // WebGL 1.0 shaders (fp16-safe for devices without fragment highp)
  const PRECISION_HEADER =
    '#ifdef GL_FRAGMENT_PRECISION_HIGH\n' +
    'precision highp float;\n' +
    '#else\n' +
    'precision mediump float;\n' +
    '#endif\n';

  const VS_QUAD =
    'attribute vec2 aPos;' +
    'void main(){gl_Position=vec4(aPos,0.0,1.0);}';

  const FS_RAYMARCH =
    PRECISION_HEADER +
    'uniform vec2 uGrid;' +
    'uniform float uAspect,uFov,uWave,uShatter;' +
    'uniform vec3 uCam,uFwd,uRight,uUp;' +
    'uniform vec2 uRot1,uRot2;' +
    'uniform vec3 uAcc,uTxt,uMut,uDim,uOk;' +
    'uniform sampler2D uDom;' +
    'vec3 triFold(vec3 p,float per){float h=per*0.5;return abs(mod(p+h,per)-h);}' +
    'float map(vec3 p,float cone){' +
      'vec3 q=triFold(p,4.0);' +
      'vec3 b=q-1.52;' +
      'float dBox=min(max(b.x,max(b.y,b.z)),0.0)+length(max(b,0.0));' +
      'float dBr=min(max(q.x,q.y),min(max(q.y,q.z),max(q.x,q.z)))-0.88;' +
      'float d=min(dBox,dBr);' +
      'float s=1.0;' +
      'for(int i=0;i<8;i++){' +
        'float w=smoothstep(0.48,1.5,1.0/(s*max(cone,0.0002)));' +
        'if(w<0.003)break;' +
        'vec3 r=triFold(p,3.0/s)*s;' +
        'if(i>=1){' +
          'vec2 t1=abs(vec2(r.x*uRot1.x-r.y*uRot1.y,r.x*uRot1.y+r.y*uRot1.x));' +
          'r.x=t1.x;' +
          'r.yz=abs(vec2(t1.y*uRot2.x-r.z*uRot2.y,t1.y*uRot2.y+r.z*uRot2.x));' +
        '}' +
        'float cr=min(max(r.x,r.y),min(max(r.y,r.z),max(r.z,r.x)));' +
        'float hole=(i==0)?0.60:0.53;' +
        'd=max(d,((hole-cr)/s)*w);' +
        's*=3.0;' +
      '}' +
      'return d;' +
    '}' +
    'void main(){' +
      'vec2 cell=floor(gl_FragCoord.xy);' +
      'vec2 uv=(cell+0.5)/uGrid;' +
      'if(uShatter<1.0){' +
        'vec2 centered=(uv-0.5)*vec2(uAspect,1.0);' +
        'float rad=length(centered)/max(0.5,length(vec2(0.5*uAspect,0.5)));' +
        'vec2 hc=mod(cell,64.0);' +
        'float rnd=fract(sin(dot(hc,vec2(12.9898,78.233)))*437.5854);' +
        'float loc=uShatter*1.42-(rad*0.46+rnd*0.14);' +
        'if(loc<=0.0){' +
          'vec2 jit=vec2(0.0);' +
          'if(loc>-0.08)jit=vec2(rnd-0.5,fract(rnd*17.3)-0.5)/uGrid*1.6;' +
          'vec4 dom=texture2D(uDom,clamp(uv+jit,0.0,1.0));' +
          'if(dom.a>0.002){' +
            'vec3 c=(loc>-0.08)?uAcc:dom.rgb;' +
            'gl_FragColor=vec4(c,dom.a);return;' +
          '}' +
          'if(rad>uShatter*1.55){gl_FragColor=vec4(0.0);return;}' +
        '}else if(loc<0.68){' +
          'float p=loc/0.68;' +
          'float ang=p*(1.6*(rnd-0.5));' +
          'float ca=cos(ang);' +
          'float sa=sin(ang);' +
          'vec2 pull=centered/(1.0+p*p*2.6);' +
          'vec2 srcUv=vec2(pull.x*ca-pull.y*sa,pull.x*sa+pull.y*ca)/vec2(uAspect,1.0)+0.5;' +
          'if(srcUv.x>=0.0&&srcUv.x<=1.0&&srcUv.y>=0.0&&srcUv.y<=1.0){' +
            'vec4 sh=texture2D(uDom,srcUv);' +
            'if(sh.a>0.002&&fract(rnd+p*3.1)>p*0.82){' +
              'float dg=floor(max(1.0,8.0-p*7.0)+0.5)/255.0;' +
              'vec3 sc=mix(uAcc,uDim,p);' +
              'gl_FragColor=vec4(sc,(p<0.22)?sh.a:dg);return;' +
            '}' +
          '}' +
        '}' +
      '}' +
      'float u=(uv.x-0.5)*2.0*uAspect*uFov;' +
      'float v=(0.5-uv.y)*2.0*uFov;' +
      'vec3 rd=normalize(uFwd+uRight*u+uUp*v);' +
      'float pixCone=(2.0*uFov)/uGrid.y;' +
      'float t=0.08;' +
      'bool hit=false;' +
      'int steps=0;' +
      'for(int st=0;st<60;st++){' +
        'steps=st;' +
        'float cone=pixCone*t;' +
        'float d=map(uCam+rd*t,cone);' +
        'if(d<max(0.0006,cone*0.24)){hit=true;break;}' +
        't+=d;' +
        'if(t>24.0)break;' +
      '}' +
      'if(!hit){gl_FragColor=vec4(0.0);return;}' +
      'vec3 hp=uCam+rd*t;' +
      'float cone=pixCone*t;' +
      'float e=max(0.001,cone*0.38);' +
      'float d1=map(hp+vec3(e,-e,-e),cone);' +
      'float d2=map(hp+vec3(-e,-e,e),cone);' +
      'float d3=map(hp+vec3(-e,e,-e),cone);' +
      'float d4=map(hp+vec3(e,e,e),cone);' +
      'vec3 g4=vec3(d1-d2-d3+d4,-d1-d2+d3+d4,-d1+d2-d3+d4);' +
      'vec3 n=g4/max(length(g4),0.0001);' +
      'float diff=max(0.0,dot(n,vec3(0.43,0.70,-0.57)));' +
      'float fill=max(0.0,dot(n,vec3(-0.55,-0.25,0.40)))*0.22;' +
      'float head=max(0.0,-dot(n,rd))*0.34;' +
      'float rim=float(steps)/60.0;' +
      'float ao=clamp(1.0-rim*0.82,0.14,1.0);' +
      'float fog=exp(-t*0.115);' +
      'float lum=clamp(((0.14+diff*0.68+fill+head)*ao+rim*0.20)*fog,0.0,1.0);' +
      'if(lum<0.045){gl_FragColor=vec4(0.0);return;}' +
      'float g=floor(1.0+lum*11.95);' +
      'if(lum<0.45){' +
        'vec2 an=abs(n.xy);' +
        'if(rim>0.56)g=15.0;' +
        'else if(an.y>0.72&&an.y>an.x)g=13.0;' +
        'else if(an.x>0.72)g=14.0;' +
      '}' +
      'vec3 col=mix(uDim,uMut,smoothstep(0.05,0.42,lum));' +
      'col=mix(col,uTxt,smoothstep(0.42,0.86,lum)*exp(-t*0.08));' +
      'float wave=abs(mod(t-uWave+7.5,7.5)-3.75);' +
      'float pulse=smoothstep(0.16,0.0,wave)*exp(-t*0.09);' +
      'float edgeGlow=smoothstep(0.58,0.88,rim)*exp(-t*0.14)*0.65;' +
      'col=mix(col,uAcc,clamp(pulse+edgeGlow,0.0,1.0));' +
      'if(rim>0.72&&t<6.0)col=mix(col,uOk,0.28);' +
      'gl_FragColor=vec4(col,(g+0.5)/255.0);' +
    '}';

  const FS_COMPOSITE =
    PRECISION_HEADER +
    'uniform vec2 uScreenPx,uCellPx,uGrid;' +
    'uniform vec3 uBg;' +
    'uniform sampler2D uCells,uAtlas;' +
    'void main(){' +
      'vec2 frag=vec2(gl_FragCoord.x,uScreenPx.y-gl_FragCoord.y);' +
      'vec2 cc=floor(frag/uCellPx);' +
      'if(cc.x>=uGrid.x||cc.y>=uGrid.y){gl_FragColor=vec4(uBg,1.0);return;}' +
      'vec2 loc=frag-cc*uCellPx;' +
      'vec4 cell=texture2D(uCells,(cc+0.5)/uGrid);' +
      'float g=floor(cell.a*255.0+0.5);' +
      'if(g<0.5){gl_FragColor=vec4(uBg,1.0);return;}' +
      'vec2 slot=vec2(mod(g,16.0),floor(g/16.0));' +
      'vec2 auv=(slot*uCellPx+loc)/(vec2(16.0,8.0)*uCellPx);' +
      'float cov=texture2D(uAtlas,auv).a;' +
      'gl_FragColor=vec4(mix(uBg,cell.rgb,cov),1.0);' +
    '}';

  function compileGlProgram(gl, vsSrc, fsSrc) {
    function makeShader(type, src) {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    }
    const vs = makeShader(gl.VERTEX_SHADER, vsSrc);
    const fs = makeShader(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return null;
    }
    const prog = gl.createProgram();
    if (!prog) return null;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  function createNearestTexture(gl) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  function bindCanvasContextEvents(canvasEl) {
    if (!canvasEl || typeof canvasEl.addEventListener !== 'function') return;
    canvasEl.addEventListener('webglcontextlost', function (e) {
      e.preventDefault();
      state.glReady = false;
      pauseLoop();
    });
    canvasEl.addEventListener('webglcontextrestored', function () {
      state.gl = null;
      state.glReady = false;
      state.fboW = 0;
      state.fboH = 0;
      state.atlasKey = '';
      initBackend();
      if (state.active) {
        resizeViewport();
        captureDomSnapshot();
        resumeLoop();
      }
    });
  }

  bindCanvasContextEvents(fractalCanvas);

  // If getContext('webgl') succeeded once on a <canvas>, browsers lock that DOM node
  // away from getContext('2d'). Cloning a fresh <canvas> unlocks 2D fallback cleanly.
  function switchCanvasTo2dFallback() {
    state.glReady = false;
    state.glFailed = true;
    state.gl = null;
    if (state.glOpenedOnCanvas && fractalCanvas && fractalCanvas.parentElement && typeof document.createElement === 'function') {
      const replacement = document.createElement('canvas');
      replacement.className = 'fractal-canvas';
      replacement.id = 'fractal-canvas';
      if (typeof fractalCanvas.parentElement.replaceChild === 'function') {
        fractalCanvas.parentElement.replaceChild(replacement, fractalCanvas);
        fractalCanvas = replacement;
      }
      state.glOpenedOnCanvas = false;
    }
    if (fractalCanvas && typeof fractalCanvas.getContext === 'function') {
      state.ctx2d = fractalCanvas.getContext('2d', { alpha: false });
    }
  }

  function initBackend() {
    if (state.glReady || state.ctx2d) return;
    if (!fractalCanvas || typeof fractalCanvas.getContext !== 'function') return;

    if (!state.glFailed) {
      let gl = null;
      try {
        const opts = {
          alpha: false,
          depth: false,
          stencil: false,
          antialias: false,
          preserveDrawingBuffer: false
        };
        gl = fractalCanvas.getContext('webgl', opts) || fractalCanvas.getContext('experimental-webgl', opts);
      } catch (_) {}

      if (gl) {
        state.glOpenedOnCanvas = true;
        const lost = typeof gl.isContextLost === 'function' && gl.isContextLost();
        if (!lost && typeof gl.createShader === 'function') {
          const pRay = compileGlProgram(gl, VS_QUAD, FS_RAYMARCH);
          const pComp = compileGlProgram(gl, VS_QUAD, FS_COMPOSITE);
          if (pRay && pComp) {
            const buf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

            state.gl = gl;
            state.progRay = pRay;
            state.progComp = pComp;
            state.quadBuf = buf;
            state.cellTex = createNearestTexture(gl);
            state.atlasTex = createNearestTexture(gl);
            state.domTex = createNearestTexture(gl);
            state.fbo = gl.createFramebuffer();
            state.fboW = 0;
            state.fboH = 0;

            state.uRay = {
              uGrid: gl.getUniformLocation(pRay, 'uGrid'),
              uAspect: gl.getUniformLocation(pRay, 'uAspect'),
              uFov: gl.getUniformLocation(pRay, 'uFov'),
              uWave: gl.getUniformLocation(pRay, 'uWave'),
              uShatter: gl.getUniformLocation(pRay, 'uShatter'),
              uCam: gl.getUniformLocation(pRay, 'uCam'),
              uFwd: gl.getUniformLocation(pRay, 'uFwd'),
              uRight: gl.getUniformLocation(pRay, 'uRight'),
              uUp: gl.getUniformLocation(pRay, 'uUp'),
              uRot1: gl.getUniformLocation(pRay, 'uRot1'),
              uRot2: gl.getUniformLocation(pRay, 'uRot2'),
              uAcc: gl.getUniformLocation(pRay, 'uAcc'),
              uTxt: gl.getUniformLocation(pRay, 'uTxt'),
              uMut: gl.getUniformLocation(pRay, 'uMut'),
              uDim: gl.getUniformLocation(pRay, 'uDim'),
              uOk: gl.getUniformLocation(pRay, 'uOk'),
              uDom: gl.getUniformLocation(pRay, 'uDom')
            };
            state.uComp = {
              uScreenPx: gl.getUniformLocation(pComp, 'uScreenPx'),
              uCellPx: gl.getUniformLocation(pComp, 'uCellPx'),
              uGrid: gl.getUniformLocation(pComp, 'uGrid'),
              uBg: gl.getUniformLocation(pComp, 'uBg'),
              uCells: gl.getUniformLocation(pComp, 'uCells'),
              uAtlas: gl.getUniformLocation(pComp, 'uAtlas')
            };
            state.glReady = true;
            return;
          }
        }
      }
      switchCanvasTo2dFallback();
      return;
    }

    state.ctx2d = fractalCanvas.getContext('2d', { alpha: false });
  }

  function applyGlUploadState(gl) {
    if (typeof gl.pixelStorei !== 'function') return;
    if (gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    }
    if (gl.UNPACK_FLIP_Y_WEBGL) {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    }
    if (gl.UNPACK_ALIGNMENT) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    }
  }

  function ensureGlyphResources() {
    if (typeof document.createElement !== 'function') return;
    refreshPalette();
    const aw = state.atlasCellW;
    const ah = state.atlasCellH;
    const key = (state.glReady ? 'gl|' : state.palCss.join('|') + '|') + aw + 'x' + ah;
    if (state.atlasKey === key && (state.glReady || state.atlas2d)) return;

    const sheet = document.createElement('canvas');
    if (typeof sheet.getContext !== 'function') return;
    const sctx = sheet.getContext('2d');
    if (!sctx) return;

    const fontSpec = Math.max(9, Math.round(ah * 0.78)) + 'px "JetBrains Mono", "IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace';

    if (state.glReady) {
      sheet.width = 16 * aw;
      sheet.height = 8 * ah;
      sctx.clearRect(0, 0, sheet.width, sheet.height);
      sctx.fillStyle = '#ffffff';
      sctx.font = '550 ' + fontSpec;
      sctx.textAlign = 'center';
      sctx.textBaseline = 'middle';
      for (let i = 1; i < atlasChars.length; i++) {
        const col = i & 15;
        const row = i >> 4;
        sctx.fillText(atlasChars[i], col * aw + aw * 0.5, row * ah + ah * 0.52);
      }
      const gl = state.gl;
      gl.bindTexture(gl.TEXTURE_2D, state.atlasTex);
      applyGlUploadState(gl);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sheet);
    } else if (state.ctx2d) {
      sheet.width = atlasChars.length * aw;
      sheet.height = 6 * ah;
      sctx.clearRect(0, 0, sheet.width, sheet.height);
      sctx.textAlign = 'center';
      sctx.textBaseline = 'middle';
      for (let tier = 0; tier < 6; tier++) {
        sctx.fillStyle = state.palCss[tier];
        sctx.font = (tier === 0 ? '600 ' : '500 ') + fontSpec;
        const cy = tier * ah + ah * 0.52;
        for (let i = 1; i < atlasChars.length; i++) {
          sctx.fillText(atlasChars[i], i * aw + aw * 0.5, cy);
        }
      }
      state.atlas2d = sheet;
    }

    state.atlasKey = key;
  }

  function resizeViewport() {
    const vw = Math.max(320, Number(window.innerWidth) || 1280);
    const vh = Math.max(240, Number(window.innerHeight) || 720);
    const dpr = Math.min(2, Math.max(1, Number(window.devicePixelRatio) || 1));

    const maxCells = state.glReady ? 28000 : 4800;
    let cellW = vw < 640 ? 7 : 8;
    let cellH = vw < 640 ? 13 : 14;
    while (Math.ceil(vw / cellW) * Math.ceil(vh / cellH) > maxCells) {
      cellW += 1;
      cellH = Math.round(cellW * 1.75);
    }

    const aw = Math.max(6, Math.round(cellW * dpr));
    const ah = Math.max(10, Math.round(cellH * dpr));
    const screenW = Math.max(64, Math.round(vw * dpr));
    const screenH = Math.max(64, Math.round(vh * dpr));
    const cols = Math.max(32, Math.ceil(screenW / aw));
    const rows = Math.max(18, Math.ceil(screenH / ah));

    state.vw = vw;
    state.vh = vh;
    state.dpr = dpr;
    state.screenW = screenW;
    state.screenH = screenH;
    state.cellW = aw / dpr;
    state.cellH = ah / dpr;
    state.atlasCellW = aw;
    state.atlasCellH = ah;
    state.cols = cols;
    state.rows = rows;

    fractalCanvas.width = screenW;
    fractalCanvas.height = screenH;

    if (state.glReady && (state.fboW !== cols || state.fboH !== rows)) {
      const gl = state.gl;
      state.fboW = cols;
      state.fboH = rows;
      gl.bindTexture(gl.TEXTURE_2D, state.cellTex);
      applyGlUploadState(gl);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, state.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, state.cellTex, 0);
      const complete = !gl.checkFramebufferStatus || gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (!complete) {
        switchCanvasTo2dFallback();
        fractalCanvas.width = screenW;
        fractalCanvas.height = screenH;
        state.atlasKey = '';
      }
    }

    ensureGlyphResources();
  }

  // DOM viewport snapshot for initial fracture animation
  function classifyTier(el) {
    if (!el || !el.classList) return 2;
    const cl = el.classList;
    const tag = el.tagName || '';
    if (cl.contains('t-acc') || cl.contains('role-line') || cl.contains('work-link') || cl.contains('prompt-ps1') || cl.contains('is-current')) {
      return 0;
    }
    if (cl.contains('t-ok') || cl.contains('led')) return 4;
    if (cl.contains('t-warn') || cl.contains('t-err')) return 5;
    if (cl.contains('t-dim') || cl.contains('work-meta') || cl.contains('console-sub') || cl.contains('cmd-label')) {
      return 3;
    }
    if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'STRONG' || tag === 'A' || cl.contains('t-bold') || cl.contains('brand-id') || cl.contains('contact-btn')) {
      return 1;
    }
    return 2;
  }

  function captureDomSnapshot() {
    const cols = state.cols;
    const rows = state.rows;
    const cellW = state.cellW;
    const cellH = state.cellH;
    const vw = state.vw;
    const vh = state.vh;
    const byteLen = cols * rows * 4;

    if (!state.domBuf || state.domBuf.length !== byteLen) {
      state.domBuf = new Uint8Array(byteLen);
    } else {
      state.domBuf.fill(0);
    }

    const buf = state.domBuf;
    const pal = state.palRgb;

    function putCell(c, r, g, tierIdx, overwrite) {
      if (c < 0 || c >= cols || r < 0 || r >= rows || !g) return;
      const off = (r * cols + c) * 4;
      if (overwrite || buf[off + 3] === 0) {
        const rgb = pal[tierIdx] || pal[2];
        buf[off] = rgb[0];
        buf[off + 1] = rgb[1];
        buf[off + 2] = rgb[2];
        buf[off + 3] = g;
      }
    }

    if (typeof document.querySelectorAll === 'function') {
      const boxSelector = '.topbar, .site-shell, .resume-sec, .console-box, .console-head, .console-controls, .prompt-bar, .s-btn, .page-footer, .fault-banner.visible';
      document.querySelectorAll(boxSelector).forEach(function (box) {
        if (typeof box.getBoundingClientRect !== 'function') return;
        const rc = box.getBoundingClientRect();
        if (rc.width < 8 || rc.height < 8 || rc.bottom < 0 || rc.top > vh || rc.right < 0 || rc.left > vw) return;
        const c0 = Math.max(0, Math.floor(rc.left / cellW));
        const c1 = Math.min(cols - 1, Math.floor((rc.right - 1) / cellW));
        const r0 = Math.max(0, Math.floor(rc.top / cellH));
        const r1 = Math.min(rows - 1, Math.floor((rc.bottom - 1) / cellH));
        const tier = box.classList && box.classList.contains('is-current') ? 0 : 3;

        for (let c = c0 + 1; c < c1; c++) {
          putCell(c, r0, GLYPH_H, tier, false);
          putCell(c, r1, GLYPH_H, tier, false);
        }
        for (let r = r0 + 1; r < r1; r++) {
          putCell(c0, r, GLYPH_V, tier, false);
          putCell(c1, r, GLYPH_V, tier, false);
        }
        putCell(c0, r0, GLYPH_TL, tier, false);
        putCell(c1, r0, GLYPH_TR, tier, false);
        putCell(c0, r1, GLYPH_BL, tier, false);
        putCell(c1, r1, GLYPH_BR, tier, false);
      });

      const textSelector = '.brand-id, .git-pill, .edge-pill, h1, .role-line, .manifesto, .contact-btn, .sec-title, .work-item h3, .work-link, .work-meta, .work-desc, .stack-row dt, .stack-row dd, .console-title, .term-line, .deploy-label, .cmd-label, .s-btn, .prompt-ps1, .page-footer span, .footer-links a';
      document.querySelectorAll(textSelector).forEach(function (el) {
        if (typeof el.getBoundingClientRect !== 'function') return;
        const rc = el.getBoundingClientRect();
        if (rc.width < 4 || rc.height < 4 || rc.bottom < 0 || rc.top > vh) return;
        const txt = String(el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt) return;

        const tier = classifyTier(el);
        const startCol = Math.max(0, Math.floor((rc.left + 2) / cellW));
        const maxCol = Math.min(cols - 1, Math.max(startCol, Math.floor((rc.right - 2) / cellW)));
        let row = Math.floor((rc.top + Math.min(rc.height * 0.5, 11)) / cellH);
        const maxRow = Math.min(rows - 1, Math.floor(rc.bottom / cellH));
        let col = startCol;

        for (let i = 0; i < txt.length; i++) {
          if (row > maxRow) break;
          const ch = txt.charAt(i);
          if (ch !== ' ') {
            putCell(col, row, glyphIndex(ch) || 7, tier, true);
          }
          col += 1;
          if (col > maxCol) {
            col = startCol;
            row += 1;
          }
        }
      });
    }

    if (state.glReady) {
      const gl = state.gl;
      gl.bindTexture(gl.TEXTURE_2D, state.domTex);
      applyGlUploadState(gl);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    }
  }

  // Camera navigation with SDF look-ahead deflection
  function stepCamera(dt) {
    const keys = state.keys;
    const fwdKey = (keys.w || keys.arrowup ? 1 : 0) - (keys.s || keys.arrowdown ? 1 : 0);
    const sideKey = (keys.d || keys.arrowright ? 1 : 0) - (keys.a || keys.arrowleft ? 1 : 0);

    const lookBlend = 1 - Math.exp(-dt * 14);
    camera.yaw += (camera.targetYaw - camera.yaw) * lookBlend;
    camera.pitch += (camera.targetPitch - camera.pitch) * lookBlend;

    const cy = Math.cos(camera.yaw);
    const sy = Math.sin(camera.yaw);
    const cp = Math.cos(camera.pitch);
    const sp = Math.sin(camera.pitch);
    const fx = sy * cp;
    const fy = sp;
    const fz = cy * cp;

    const thrust = (state.paused ? 0 : state.speed) + fwdKey * 1.6;
    const strafe = sideKey * 1.25;
    const wantX = fx * thrust + cy * strafe;
    const wantY = fy * thrust;
    const wantZ = fz * thrust - sy * strafe;
    const wantSpeed = Math.sqrt(wantX * wantX + wantY * wantY + wantZ * wantZ);

    if (wantSpeed > 0.001) {
      let dx = wantX / wantSpeed;
      let dy = wantY / wantSpeed;
      let dz = wantZ / wantSpeed;

      const probeDists = [0.36, 0.78, 1.32];
      const probeRadii = [0.38, 0.44, 0.50];
      const probeWeights = [3.4, 2.5, 1.6];

      for (let i = 0; i < 3; i++) {
        const px = camera.x + dx * probeDists[i];
        const py = camera.y + dy * probeDists[i];
        const pz = camera.z + dz * probeDists[i];
        const dist = navDistance(px, py, pz);
        if (dist < probeRadii[i]) {
          const grad = navGradient(px, py, pz);
          const push = (probeRadii[i] - dist) * probeWeights[i];
          dx += grad[0] * push;
          dy += grad[1] * push;
          dz += grad[2] * push;
        }
      }

      const invDir = 1.0 / (Math.sqrt(dx * dx + dy * dy + dz * dz) || 1.0);
      dx *= invDir;
      dy *= invDir;
      dz *= invDir;

      const inertia = 1 - Math.exp(-dt * 6.5);
      camera.vx += (dx - camera.vx) * inertia;
      camera.vy += (dy - camera.vy) * inertia;
      camera.vz += (dz - camera.vz) * inertia;

      const invVel = 1.0 / (Math.sqrt(camera.vx * camera.vx + camera.vy * camera.vy + camera.vz * camera.vz) || 1.0);
      camera.vx *= invVel;
      camera.vy *= invVel;
      camera.vz *= invVel;

      const step = wantSpeed * 1.45 * dt;
      camera.x += camera.vx * step;
      camera.y += camera.vy * step;
      camera.z += camera.vz * step;
      state.walked += step;

      if (state.elapsed - state.lastInputAt > 0.35 && thrust > 0 && !sideKey) {
        const flowYaw = Math.atan2(camera.vx, camera.vz);
        let diffYaw = flowYaw - camera.targetYaw;
        while (diffYaw > Math.PI) diffYaw -= Math.PI * 2;
        while (diffYaw < -Math.PI) diffYaw += Math.PI * 2;
        const follow = 1 - Math.exp(-dt * 1.6);
        camera.targetYaw += diffYaw * follow;
        const clampedVy = Math.max(-0.85, Math.min(0.85, camera.vy));
        camera.targetPitch += (Math.asin(clampedVy) - camera.targetPitch) * follow;
      }
    }

    const clearance = navDistance(camera.x, camera.y, camera.z);
    if (clearance < 0.28) {
      const grad = navGradient(camera.x, camera.y, camera.z);
      const push = 0.28 - clearance;
      camera.x += grad[0] * push;
      camera.y += grad[1] * push;
      camera.z += grad[2] * push;
      const inward = camera.vx * grad[0] + camera.vy * grad[1] + camera.vz * grad[2];
      if (inward < 0) {
        camera.vx -= grad[0] * inward;
        camera.vy -= grad[1] * inward;
        camera.vz -= grad[2] * inward;
      }
    }

    camera.x = ((camera.x % 12.0) + 12.0) % 12.0;
    camera.y = ((camera.y % 12.0) + 12.0) % 12.0;
    camera.z = ((camera.z % 12.0) + 12.0) % 12.0;
  }

  function updateCameraBasis(reduced) {
    const cy = Math.cos(camera.yaw);
    const sy = Math.sin(camera.yaw);
    const cp = Math.cos(camera.pitch);
    const sp = Math.sin(camera.pitch);
    const roll = reduced ? 0 : Math.sin(state.elapsed * 0.22) * 0.04;
    const cr = Math.cos(roll);
    const sr = Math.sin(roll);

    camera.fx = sy * cp;
    camera.fy = sp;
    camera.fz = cy * cp;

    const ux0 = -sy * sp;
    const uy0 = cp;
    const uz0 = -cy * sp;

    camera.rx = cy * cr + ux0 * sr;
    camera.ry = uy0 * sr;
    camera.rz = -sy * cr + uz0 * sr;

    camera.ux = ux0 * cr - cy * sr;
    camera.uy = uy0 * cr;
    camera.uz = uz0 * cr + sy * sr;
    camera.aspect = state.vw / Math.max(1, state.vh);
  }

  function renderWebGlFrame() {
    const gl = state.gl;
    const cols = state.cols;
    const rows = state.rows;
    const pal = state.palRgb;
    const wavePhase = (state.elapsed * 2.8) % 7.5;

    gl.bindBuffer(gl.ARRAY_BUFFER, state.quadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, state.fbo);
    gl.viewport(0, 0, cols, rows);
    gl.useProgram(state.progRay);

    const ur = state.uRay;
    gl.uniform2f(ur.uGrid, cols, rows);
    gl.uniform1f(ur.uAspect, camera.aspect);
    gl.uniform1f(ur.uFov, camera.fov);
    gl.uniform1f(ur.uWave, wavePhase);
    gl.uniform1f(ur.uShatter, Math.min(1.0, state.shatterT / 1.15));
    gl.uniform3f(ur.uCam, camera.x, camera.y, camera.z);
    gl.uniform3f(ur.uFwd, camera.fx, camera.fy, camera.fz);
    gl.uniform3f(ur.uRight, camera.rx, camera.ry, camera.rz);
    gl.uniform3f(ur.uUp, camera.ux, camera.uy, camera.uz);
    gl.uniform2f(ur.uRot1, camera.c1, camera.s1);
    gl.uniform2f(ur.uRot2, camera.c2, camera.s2);
    gl.uniform3f(ur.uAcc, pal[0][0] / 255, pal[0][1] / 255, pal[0][2] / 255);
    gl.uniform3f(ur.uTxt, pal[1][0] / 255, pal[1][1] / 255, pal[1][2] / 255);
    gl.uniform3f(ur.uMut, pal[2][0] / 255, pal[2][1] / 255, pal[2][2] / 255);
    gl.uniform3f(ur.uDim, pal[3][0] / 255, pal[3][1] / 255, pal[3][2] / 255);
    gl.uniform3f(ur.uOk, pal[4][0] / 255, pal[4][1] / 255, pal[4][2] / 255);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, state.domTex);
    gl.uniform1i(ur.uDom, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, state.screenW, state.screenH);
    gl.useProgram(state.progComp);

    const uc = state.uComp;
    gl.uniform2f(uc.uScreenPx, state.screenW, state.screenH);
    gl.uniform2f(uc.uCellPx, state.atlasCellW, state.atlasCellH);
    gl.uniform2f(uc.uGrid, cols, rows);
    gl.uniform3f(uc.uBg, pal[6][0] / 255, pal[6][1] / 255, pal[6][2] / 255);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, state.cellTex);
    gl.uniform1i(uc.uCells, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, state.atlasTex);
    gl.uniform1i(uc.uAtlas, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function find2dColorTier(rByte, gByte, bByte) {
    const pal = state.palRgb;
    let best = 2;
    let bestDist = 1e9;
    for (let i = 0; i < 6; i++) {
      const dr = rByte - pal[i][0];
      const dg = gByte - pal[i][1];
      const db = bByte - pal[i][2];
      const d = dr * dr + dg * dg + db * db;
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  }

  function renderFallback2dFrame() {
    const ctx = state.ctx2d;
    const atlas = state.atlas2d;
    if (!ctx || !atlas) return;

    const cols = state.cols;
    const rows = state.rows;
    const aw = state.atlasCellW;
    const ah = state.atlasCellH;

    ctx.fillStyle = state.palCss[6];
    ctx.fillRect(0, 0, state.screenW, state.screenH);

    const shatterProg = Math.min(1.0, state.shatterT / 1.15);
    const shattering = shatterProg < 1.0 && Boolean(state.domBuf);
    const halfC = cols * 0.5;
    const halfR = rows * 0.5;
    const maxRad = Math.max(1, Math.sqrt(halfC * halfC + halfR * halfR));
    const portalR = shatterProg * 1.55;
    const pixCone = (2.0 * camera.fov) / rows;
    const wavePhase = (state.elapsed * 2.8) % 7.5;

    for (let r = 0; r < rows; r++) {
      const v = (0.5 - (r + 0.5) / rows) * 2.0 * camera.fov;
      for (let c = 0; c < cols; c++) {
        if (shattering) {
          const rad = Math.sqrt((c - halfC) * (c - halfC) + (r - halfR) * (r - halfR)) / maxRad;
          const off = (r * cols + c) * 4;
          const rawByte = state.domBuf[off + 3];
          const domGlyph = rawByte & 127;
          const loc = shatterProg * 1.42 - rad * 0.52;
          if (loc <= 0) {
            if (domGlyph > 0) {
              const tier = loc > -0.08 ? 0 : find2dColorTier(state.domBuf[off], state.domBuf[off + 1], state.domBuf[off + 2]);
              ctx.drawImage(atlas, domGlyph * aw, tier * ah, aw, ah, c * aw, r * ah, aw, ah);
              continue;
            }
            if (rad > portalR) continue;
          }
        }

        const u = ((c + 0.5) / cols - 0.5) * 2.0 * camera.aspect * camera.fov;
        let rdx = camera.fx + camera.rx * u + camera.ux * v;
        let rdy = camera.fy + camera.ry * u + camera.uy * v;
        let rdz = camera.fz + camera.rz * u + camera.uz * v;
        const invLen = 1.0 / Math.sqrt(rdx * rdx + rdy * rdy + rdz * rdz);
        rdx *= invLen;
        rdy *= invLen;
        rdz *= invLen;

        let t = 0.08;
        let hit = false;
        let steps = 0;
        for (; steps < 28; steps++) {
          const cone = pixCone * t;
          const d = sdfMenger(camera.x + rdx * t, camera.y + rdy * t, camera.z + rdz * t, 5, cone);
          if (d < Math.max(0.001, cone * 0.28)) {
            hit = true;
            break;
          }
          t += d;
          if (t > 20.0) break;
        }
        if (!hit) continue;

        const rim = steps / 28.0;
        const fog = Math.exp(-t * 0.12);
        const lum = Math.min(1.0, ((0.32 + (1.0 - rim) * 0.62) + rim * 0.18) * fog);
        if (lum < 0.06) continue;

        const glyph = Math.min(12, Math.max(1, Math.floor(1.0 + lum * 11.9)));
        let tier = t < 3.6 && lum > 0.55 ? 1 : (t < 8.5 ? 2 : 3);
        const wave = Math.abs(((t - wavePhase + 7.5) % 7.5) - 3.75);
        if (wave < 0.15 || (rim > 0.68 && t < 5.5)) {
          tier = 0;
        }
        ctx.drawImage(atlas, glyph * aw, tier * ah, aw, ah, c * aw, r * ah, aw, ah);
      }
    }
  }

  function formatTelemetryText() {
    const backendTag = state.glReady ? 'webgl' : '2d';
    const speedTag = state.paused ? 'paused' : (state.speed.toFixed(1) + 'x');
    const coarse = Boolean(state.host && state.host.coarsePointer);
    const controlsTag = coarse ? 'drag to look' : 'mouse / WASD / wheel';
    return (
      backendTag +
      ' · ' + state.walked.toFixed(1) + 'm' +
      ' · ' + speedTag +
      ' · ' + Math.round(state.fps) + ' fps' +
      ' · ' + controlsTag
    );
  }

  function renderFrame(ts) {
    if (!state.active) return;
    if (!state.glReady && !state.ctx2d) return;

    const dprNow = Math.min(2, Math.max(1, Number(window.devicePixelRatio) || 1));
    if (dprNow !== state.dpr) {
      resizeViewport();
    } else if (currentThemeSig() !== state.themeSig) {
      ensureGlyphResources();
    }

    if (!state.lastTs) state.lastTs = ts;
    const dt = Math.min(0.05, Math.max(0.001, (ts - state.lastTs) * 0.001));
    state.lastTs = ts;
    state.fps = state.fps * 0.9 + (0.1 / dt);
    state.elapsed += dt;
    if (state.shatterT < 1.25) {
      state.shatterT += dt;
    }

    const reduced = Boolean(state.host && state.host.prefersReduced);
    const a1 = reduced ? 0.08 : 0.14 * Math.sin(state.elapsed * 0.17);
    const a2 = reduced ? 0.06 : 0.11 * Math.cos(state.elapsed * 0.13);
    camera.c1 = Math.cos(a1);
    camera.s1 = Math.sin(a1);
    camera.c2 = Math.cos(a2);
    camera.s2 = Math.sin(a2);

    if (state.shatterT > 0.08) {
      stepCamera(dt);
    }
    updateCameraBasis(reduced);

    if (state.glReady) {
      renderWebGlFrame();
    } else {
      renderFallback2dFrame();
    }

    state.hudTick += dt;
    if (state.hudTick >= 0.18) {
      state.hudTick = 0;
      fractalTelemetry.textContent = formatTelemetryText();
    }

    if (!isPageHidden() && typeof window.requestAnimationFrame === 'function') {
      state.rafId = window.requestAnimationFrame(renderFrame);
    } else {
      state.rafId = null;
    }
  }

  function updateHudButtons() {
    btnFractalPause.textContent = state.paused ? '[space] resume' : '[space] pause';
    btnFractalPause.classList.toggle('is-current', state.paused);
  }

  function clearInputState() {
    state.keys = dict({});
    state.ptrDown = false;
    state.ptrActive = false;
    state.ptrId = null;
  }

  function pauseLoop() {
    if (state.rafId !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(state.rafId);
    }
    state.rafId = null;
    state.lastTs = 0;
  }

  function resumeLoop() {
    if (!state.active || isPageHidden()) return;
    ensureGlyphResources();
    if (state.rafId === null && (state.glReady || state.ctx2d) && typeof window.requestAnimationFrame === 'function') {
      state.lastTs = 0;
      state.rafId = window.requestAnimationFrame(renderFrame);
    }
  }

  function triggerSweep() {
    if (state.host && typeof state.host.sweep === 'function') {
      state.host.sweep();
    }
  }

  function replayShatter() {
    if (!state.active) return;
    fractalOverlay.classList.remove('active');
    ensureGlyphResources();
    captureDomSnapshot();
    fractalOverlay.classList.add('active');
    state.shatterT = 0;
    triggerSweep();
  }

  function launch(host) {
    if (host) state.host = host;
    if (state.active) return;

    initBackend();
    const reduced = Boolean(state.host && state.host.prefersReduced);

    state.paused = reduced;
    state.speed = reduced ? 0.6 : 1.0;
    state.walked = 0;
    state.elapsed = 0;
    state.shatterT = reduced ? 1.25 : 0;
    state.lastInputAt = -9;
    state.fps = 60;
    state.hudTick = 1;
    clearInputState();

    camera.x = 0;
    camera.y = 0;
    camera.z = 0.25;
    camera.vx = 0;
    camera.vy = 0;
    camera.vz = 1;
    camera.yaw = 0;
    camera.pitch = 0;
    camera.targetYaw = 0;
    camera.targetPitch = 0;

    resizeViewport();
    if (!reduced && (state.glReady || state.ctx2d)) {
      captureDomSnapshot();
    }

    state.active = true;
    rootEl.classList.add('fractal-lock');
    fractalOverlay.classList.add('active');
    fractalOverlay.setAttribute('aria-hidden', 'false');
    updateHudButtons();
    fractalTelemetry.textContent = formatTelemetryText();
    triggerSweep();

    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    if (btnFractalExit && typeof btnFractalExit.focus === 'function') {
      btnFractalExit.focus();
    }

    if (state.host && typeof state.host.log === 'function') {
      const backendLabel = state.glReady ? 'WebGL 1.0' : 'Canvas 2D';
      state.host.log(
        '<span class="t-acc">[fractal]</span> 3D ASCII Menger sponge (<span class="t-bold">' + backendLabel + '</span>).\n' +
        '  Controls: mouse / drag look · <span class="t-bold">WASD</span> / arrows move · wheel speed · <span class="t-bold">R</span> replay · <span class="t-bold">Esc</span> exit.'
      );
    }

    resumeLoop();
  }

  function close(silent) {
    if (!state.active) return;
    const distance = state.walked.toFixed(1);
    pauseLoop();
    state.active = false;
    clearInputState();
    fractalOverlay.classList.remove('active');
    fractalOverlay.setAttribute('aria-hidden', 'true');
    rootEl.classList.remove('fractal-lock');
    triggerSweep();

    if (!silent && state.host) {
      const chip = typeof state.host.chip === 'function' ? state.host.chip('fractal') : 'fractal';
      if (typeof state.host.log === 'function') {
        state.host.log('<span class="t-muted">[fractal]</span> Closed viewport (' + distance + 'm). Run ' + chip + ' to reopen.');
      }
      if (typeof state.host.focusInput === 'function') {
        state.host.focusInput();
      }
    }
  }

  function isHudTarget(target) {
    if (!target || !fractalHud) return false;
    if (target === fractalHud) return true;
    if (typeof target.closest === 'function') {
      return Boolean(target.closest('#fractal-hud'));
    }
    let cur = target;
    while (cur) {
      if (cur === fractalHud) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  document.addEventListener('keydown', function (e) {
    if (!state.active) return;
    const key = String(e.key || '').toLowerCase();

    if (e.ctrlKey && !e.metaKey && !e.altKey && key === 'c') {
      e.preventDefault();
      close(false);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (key === 'escape' || key === 'q') {
      e.preventDefault();
      close(false);
      return;
    }

    if (key === 'tab') {
      e.preventDefault();
      const curIdx = hudButtons.indexOf(document.activeElement);
      const step = e.shiftKey ? hudButtons.length - 1 : 1;
      const nextIdx = curIdx === -1 ? 0 : (curIdx + step) % hudButtons.length;
      if (hudButtons[nextIdx] && typeof hudButtons[nextIdx].focus === 'function') {
        hudButtons[nextIdx].focus();
      }
      return;
    }

    if (key === ' ' || key === 'spacebar') {
      if (document.activeElement === btnFractalShatter || document.activeElement === btnFractalExit) {
        return;
      }
      e.preventDefault();
      state.paused = !state.paused;
      updateHudButtons();
      fractalTelemetry.textContent = formatTelemetryText();
      return;
    }

    if (key === 'r') {
      e.preventDefault();
      replayShatter();
      return;
    }

    if (key === 'w' || key === 'a' || key === 's' || key === 'd' || key.indexOf('arrow') === 0) {
      e.preventDefault();
      state.keys[key] = true;
      state.lastInputAt = state.elapsed;
      if (state.paused) {
        state.paused = false;
        updateHudButtons();
      }
    }
  });

  document.addEventListener('keyup', function (e) {
    if (!state.active) return;
    const key = String(e.key || '').toLowerCase();
    state.keys[key] = false;
  });

  document.addEventListener('visibilitychange', function () {
    clearInputState();
    if (isPageHidden()) {
      pauseLoop();
    } else {
      resumeLoop();
    }
  });

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('blur', clearInputState);
    window.addEventListener('resize', function () {
      if (state.active) {
        resizeViewport();
      }
    });
  }

  btnFractalShatter.addEventListener('click', function () {
    replayShatter();
  });

  btnFractalPause.addEventListener('click', function () {
    state.paused = !state.paused;
    updateHudButtons();
    fractalTelemetry.textContent = formatTelemetryText();
  });

  btnFractalExit.addEventListener('click', function () {
    close(false);
  });

  function applyLookDelta(cx, cy, sensitivity) {
    if (!state.ptrActive) {
      state.ptrActive = true;
      state.lastX = cx;
      state.lastY = cy;
      return;
    }
    const dx = cx - state.lastX;
    const dy = cy - state.lastY;
    state.lastX = cx;
    state.lastY = cy;
    if (dx === 0 && dy === 0) return;

    camera.targetYaw += dx * sensitivity;
    camera.targetPitch = Math.max(-1.25, Math.min(1.25, camera.targetPitch - dy * sensitivity));
    state.lastInputAt = state.elapsed;
  }

  fractalOverlay.addEventListener('pointerdown', function (e) {
    if (!state.active || isHudTarget(e.target)) {
      state.ptrActive = false;
      return;
    }
    state.ptrDown = true;
    state.ptrActive = true;
    state.ptrId = e.pointerId;
    state.lastX = Number(e.clientX) || 0;
    state.lastY = Number(e.clientY) || 0;
    if (typeof fractalOverlay.setPointerCapture === 'function' && e.pointerId !== undefined) {
      try {
        fractalOverlay.setPointerCapture(e.pointerId);
      } catch (_) {}
    }
  });

  fractalOverlay.addEventListener('pointermove', function (e) {
    if (!state.active) return;
    if (isHudTarget(e.target) && !state.ptrDown) {
      state.ptrActive = false;
      return;
    }
    const isMouse = !e.pointerType || e.pointerType === 'mouse';
    if (isMouse || state.ptrDown) {
      const sens = state.ptrDown && !isMouse ? 0.0046 : 0.0034;
      applyLookDelta(Number(e.clientX) || 0, Number(e.clientY) || 0, sens);
    }
  });

  function endPointerDrag(e) {
    if (state.ptrDown && typeof fractalOverlay.releasePointerCapture === 'function' && e && e.pointerId !== undefined) {
      try {
        fractalOverlay.releasePointerCapture(e.pointerId);
      } catch (_) {}
    }
    state.ptrDown = false;
    state.ptrId = null;
  }

  fractalOverlay.addEventListener('pointerup', endPointerDrag);
  fractalOverlay.addEventListener('pointercancel', function (e) {
    endPointerDrag(e);
    state.ptrActive = false;
  });
  fractalOverlay.addEventListener('pointerleave', function () {
    if (!state.ptrDown) {
      state.ptrActive = false;
    }
  });

  fractalOverlay.addEventListener('wheel', function (e) {
    if (!state.active || e.ctrlKey) return;
    const rawDy = Number(e.deltaY) || 0;
    if (rawDy === 0) return;
    e.preventDefault();

    const pixelDy = e.deltaMode === 1 ? rawDy * 28 : (e.deltaMode === 2 ? rawDy * 320 : rawDy);
    const delta = Math.max(-0.35, Math.min(0.35, -pixelDy * 0.0025));
    state.speed = Math.max(-2.0, Math.min(4.0, +(state.speed + delta).toFixed(2)));
    if (state.paused) {
      state.paused = false;
      updateHudButtons();
    }
    fractalTelemetry.textContent = formatTelemetryText();
  }, { passive: false });

  window.siteFractal = {
    launch: launch,
    close: close,
    isActive: function () {
      return state.active;
    }
  };
})();
