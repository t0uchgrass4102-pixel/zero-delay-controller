/* ==========================================================================
   ZeroDelay — Controller Optimizer
   Vanilla JS, no dependencies, no smoothing.
   ========================================================================== */

(function () {
  'use strict';

  /* ------------------------------------------------------------------------
     Helpers
     ------------------------------------------------------------------------ */

  const $ = (selector, root) => (root || document).querySelector(selector);
  const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const numberOr = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
  const roundTo = (value, digits) => {
    const p = Math.pow(10, digits);
    return Math.round(value * p) / p;
  };
  const TWO_PI = Math.PI * 2;
  const STORAGE_KEY = 'zerodelay.profile.v2';
  const RING_CIRC = 2 * Math.PI * 92;

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function signedZero(value, digits) {
    const d = digits == null ? 3 : digits;
    if (!Number.isFinite(value)) value = 0;
    const s = Math.abs(value).toFixed(d);
    if (Number(value.toFixed(d)) === 0) return (0).toFixed(d);
    return (value > 0 ? '+' : '−') + s;
  }

  function fmtPct(value, digits) {
    return (value * 100).toFixed(digits || 0) + '%';
  }

  function fmtHz(hz) {
    if (hz == null || !Number.isFinite(hz)) return '—';
    return hz >= 99.5 ? String(Math.round(hz)) : hz.toFixed(1);
  }

  let toastTimer = 0;
  function toast(message) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => el.classList.remove('is-visible'), 3400);
  }

  /* ------------------------------------------------------------------------
     Profile model
     ------------------------------------------------------------------------ */

  const PRESETS = {
    balanced: {
      label: 'Balanced',
      desc: 'Linear response with a light anti-deadzone. A solid all-round starting point.',
      curve: 1.0, anti: 0.02, triggerCurve: 1.0
    },
    fps: {
      label: 'FPS precision',
      desc: 'Finer micro-aim around center with progressive triggers. Built for shooters.',
      curve: 1.45, anti: 0.03, triggerCurve: 1.25
    },
    racing: {
      label: 'Racing smooth',
      desc: 'Smoother initial steering and progressive throttle for cleaner cornering.',
      curve: 1.2, anti: 0.0, triggerCurve: 1.35
    }
  };

  function makeDefaultProfile() {
    return {
      version: 2,
      preset: 'balanced',
      left: { deadzone: 0.06, outer: 0.96, anti: 0.02, curve: 1.0, biasX: 0, biasY: 0 },
      right: { deadzone: 0.06, outer: 0.96, anti: 0.02, curve: 1.0, biasX: 0, biasY: 0 },
      triggers: { inner: 0.02, outer: 0.98, curve: 1.0 }
    };
  }

  function sanitizeProfile(data) {
    const base = makeDefaultProfile();
    if (!data || typeof data !== 'object') return base;

    base.preset = data.preset === 'custom' || PRESETS[data.preset] ? data.preset : 'balanced';

    ['left', 'right'].forEach((side) => {
      const src = data[side];
      if (!src || typeof src !== 'object') return;
      const cfg = base[side];
      cfg.deadzone = clamp(numberOr(src.deadzone, cfg.deadzone), 0, 0.35);
      cfg.outer = clamp(numberOr(src.outer, cfg.outer), 0.5, 1);
      if (cfg.outer < cfg.deadzone + 0.05) cfg.outer = Math.min(1, cfg.deadzone + 0.05);
      cfg.anti = clamp(numberOr(src.anti, cfg.anti), 0, 0.25);
      cfg.curve = clamp(numberOr(src.curve, cfg.curve), 0.5, 2.5);
      cfg.biasX = clamp(numberOr(src.biasX, 0), -0.25, 0.25);
      cfg.biasY = clamp(numberOr(src.biasY, 0), -0.25, 0.25);
    });

    const tr = data.triggers && typeof data.triggers === 'object' ? data.triggers : {};
    base.triggers.inner = clamp(numberOr(tr.inner, base.triggers.inner), 0, 0.4);
    base.triggers.outer = clamp(numberOr(tr.outer, base.triggers.outer), 0.5, 1);
    if (base.triggers.outer < base.triggers.inner + 0.05) {
      base.triggers.outer = Math.min(1, base.triggers.inner + 0.1);
    }
    base.triggers.curve = clamp(numberOr(tr.curve, base.triggers.curve), 0.5, 2.5);
    return base;
  }

  function loadProfile() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return makeDefaultProfile();
      return sanitizeProfile(JSON.parse(raw));
    } catch (err) {
      return makeDefaultProfile();
    }
  }

  function persistProfile(showError) {
    const status = $('#profileStatus');
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state.profile));
      if (status) {
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        status.textContent = 'Saved on this device · ' + hh + ':' + mm;
      }
      return true;
    } catch (err) {
      if (status) status.textContent = 'Storage unavailable — changes last for this session';
      if (showError !== false) toast('Could not save to this browser. Changes still work for this session.');
      return false;
    }
  }

  const state = {
    tab: 'optimizer',
    activeIndex: null,
    pads: [],
    padSignature: '__init__',
    activePadKey: '',
    lastPadScan: 0,
    profile: loadProfile(),
    latest: null,
    lastUiAt: 0
  };

  function getProfileValue(path) {
    const parts = path.split('.');
    return state.profile[parts[0]][parts[1]];
  }

  function setProfileValue(path, value) {
    const parts = path.split('.');
    state.profile[parts[0]][parts[1]] = value;
  }

  /* ------------------------------------------------------------------------
     Input shaping — pure arithmetic, no smoothing
     ------------------------------------------------------------------------ */

  function shapeStick(rawX, rawY, cfg) {
    const relX = rawX - cfg.biasX;
    const relY = rawY - cfg.biasY;
    const rawMag = Math.hypot(relX, relY);
    if (rawMag <= cfg.deadzone || rawMag < 1e-7) {
      return { x: 0, y: 0, mag: 0, rawMag, relX, relY, active: false };
    }
    const span = Math.max(0.05, cfg.outer - cfg.deadzone);
    const n = clamp((rawMag - cfg.deadzone) / span, 0, 1);
    const shaped = Math.pow(n, cfg.curve);
    const outMag = clamp(cfg.anti + shaped * (1 - cfg.anti), 0, 1);
    return {
      x: (relX / rawMag) * outMag,
      y: (relY / rawMag) * outMag,
      mag: outMag,
      rawMag,
      relX,
      relY,
      active: true
    };
  }

  function shapeMag(rawMag, cfg) {
    if (rawMag <= cfg.deadzone) return 0;
    const span = Math.max(0.05, cfg.outer - cfg.deadzone);
    const n = clamp((rawMag - cfg.deadzone) / span, 0, 1);
    return clamp(cfg.anti + Math.pow(n, cfg.curve) * (1 - cfg.anti), 0, 1);
  }

  function shapeTrigger(raw, cfg) {
    const r = clamp(raw, 0, 1);
    if (r <= cfg.inner) return 0;
    const span = Math.max(0.05, cfg.outer - cfg.inner);
    const n = clamp((r - cfg.inner) / span, 0, 1);
    return clamp(Math.pow(n, cfg.curve), 0, 1);
  }

  function readRaw(gp) {
    const axes = gp && gp.axes ? gp.axes : [];
    const buttons = gp && gp.buttons ? gp.buttons : [];
    const axis = (i) => (Number.isFinite(Number(axes[i])) ? Number(axes[i]) : 0);
    const buttonVal = (i) => {
      const b = buttons[i];
      if (!b) return 0;
      if (typeof b === 'number') return clamp(b, 0, 1);
      const v = Number(b.value);
      if (Number.isFinite(v)) return clamp(v, 0, 1);
      return b.pressed ? 1 : 0;
    };

    let l2 = buttonVal(6);
    let r2 = buttonVal(7);
    if (buttons.length < 8 && axes.length >= 6) {
      l2 = clamp((axis(4) + 1) / 2, 0, 1);
      r2 = clamp((axis(5) + 1) / 2, 0, 1);
    }

    return {
      left: { x: axis(0), y: axis(1) },
      right: { x: axes.length >= 4 ? axis(2) : 0, y: axes.length >= 4 ? axis(3) : 0 },
      l2,
      r2
    };
  }

  /* ------------------------------------------------------------------------
     Controller detection
     ------------------------------------------------------------------------ */

  let vibrationBroken = false;

  const BUTTON_LABELS = [
    'Cross', 'Circle', 'Square', 'Triangle',
    'L1', 'R1', 'L2', 'R2',
    'Create', 'Options', 'L3', 'R3',
    'D-Pad Up', 'D-Pad Down', 'D-Pad Left', 'D-Pad Right', 'PS Button'
  ];

  function describeGamepad(gp) {
    const id = gp && gp.id ? String(gp.id) : 'PlayStation Controller';
    const compact = id.replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
    let family = 'PlayStation';
    let model = compact || 'PlayStation Controller';
    if (/dualsense|0ce6|ps5/i.test(id)) {
      family = 'DualSense'; model = 'DualSense';
    } else if (/dualshock|054c.*09cc|ps4/i.test(id)) {
      family = 'DualShock'; model = 'DualShock 4';
    } else if (/wireless controller/i.test(id)) {
      family = 'PlayStation'; model = 'PlayStation Controller';
    }
    model = model.replace(/^standard gamepad\s*/i, '').trim() || 'PlayStation Controller';
    return { family, model: model.slice(0, 48), id };
  }

  function getActivePad() {
    if (state.activeIndex == null || !navigator.getGamepads) return null;
    try {
      const list = navigator.getGamepads();
      const gp = list ? list[state.activeIndex] : null;
      return gp && gp.connected ? gp : null;
    } catch (err) {
      return null;
    }
  }

  function scanGamepads(force) {
    const now = performance.now();
    if (!force && now - state.lastPadScan < 500) return;
    state.lastPadScan = now;

    let pads = [];
    if (navigator.getGamepads) {
      try {
        pads = Array.from(navigator.getGamepads()).filter((p) => p && p.connected);
      } catch (err) {
        pads = [];
      }
    }
    pads.sort((a, b) => a.index - b.index);
    state.pads = pads;

    if (state.activeIndex == null || !pads.some((p) => p.index === state.activeIndex)) {
      state.activeIndex = pads.length ? pads[0].index : null;
    }

    const activePad = pads.find((p) => p.index === state.activeIndex) || null;
    const activeKey = activePad ? activePad.index + ':' + activePad.id : '';
    if (activeKey !== state.activePadKey) {
      state.activePadKey = activeKey;
      vibrationBroken = false;
      telemetryReset();
      clearTrails();
      state.latest = null;
      resetDriftMonitor();
    }

    const sig = pads.map((p) => p.index + ':' + p.id).join('|') + '::' + state.activeIndex;
    if (sig !== state.padSignature) {
      state.padSignature = sig;
      syncControllerUI();
    }
  }

  function syncControllerUI() {
    const pad = state.pads.find((p) => p.index === state.activeIndex) || null;
    const desc = pad ? describeGamepad(pad) : null;
    const select = $('#controllerSelect');

    if (pad) {
      const html = state.pads.map((p) => {
        const d = describeGamepad(p);
        const suffix = state.pads.length > 1 ? ' · #' + (p.index + 1) : '';
        return '<option value="' + p.index + '">' + escapeHtml(d.model + suffix) + '</option>';
      }).join('');
      if (select && select.dataset.html !== html) {
        select.innerHTML = html;
        select.dataset.html = html;
      }
      if (select) {
        select.disabled = false;
        select.value = String(pad.index);
      }
    } else if (select) {
      select.innerHTML = '<option value="">No controller detected</option>';
      select.dataset.html = '';
      select.disabled = true;
    }

    const connected = !!pad;
    const badge = $('#connBadge');
    if (badge) badge.classList.toggle('is-connected', connected);
    updateConnectorButton(pad);
    const side = $('#sideStatus');
    if (side) side.classList.toggle('is-connected', connected);
    setText($('#sideStatusName'), connected ? desc.model : 'No controller');
    setText($('#sideStatusMeta'), connected
      ? (state.pads.length > 1 ? desc.family + ' · slot ' + (pad.index + 1) : desc.family + ' · connected')
      : 'Tap to connect a controller');

    const labNoPad = $('#labNoPad');
    if (labNoPad) labNoPad.hidden = connected;
    setText($('#labDevice'), connected
      ? desc.family + ' · ' + (pad.mapping === 'standard' ? 'standard mapping' : 'raw mapping')
      : '—');

    const tileCount = connected && pad.buttons ? Math.max(17, Math.min(20, pad.buttons.length)) : 17;
    buildButtonGrid(tileCount);
    refreshVibrationSupport(pad);
    if (connector.open) renderConnector();
  }

  /* ------------------------------------------------------------------------
     Trails, telemetry & timing
     ------------------------------------------------------------------------ */

  const trails = { optLeft: [], optRight: [], labLeft: [], labRight: [] };
  const telemetry = {
    lastTs: 0,
    hasTimestamp: false,
    intervals: [],
    ages: [],
    frameTimes: [],
    slowFrames: [],
    lastFrameAt: 0
  };

  function clearTrails() {
    trails.optLeft.length = 0;
    trails.optRight.length = 0;
    trails.labLeft.length = 0;
    trails.labRight.length = 0;
  }

  function pushTrail(list, x, y, max) {
    const limit = max || 26;
    const last = list[list.length - 1];
    if (last && Math.hypot(last.x - x, last.y - y) < 0.004) return;
    list.push({ x, y });
    if (list.length > limit) list.splice(0, list.length - limit);
  }

  function telemetryReset() {
    telemetry.lastTs = 0;
    telemetry.hasTimestamp = false;
    telemetry.intervals.length = 0;
    telemetry.ages.length = 0;
    telemetry.frameTimes.length = 0;
    telemetry.slowFrames.length = 0;
    telemetry.lastFrameAt = 0;
  }

  function quantileSorted(sorted, q) {
    if (!sorted.length) return 0;
    const idx = clamp((sorted.length - 1) * q, 0, sorted.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  function quantile(values, q) {
    const sorted = values.slice().sort((a, b) => a - b);
    return quantileSorted(sorted, q);
  }

  function standardDeviation(values) {
    if (values.length < 2) return 0;
    let sum = 0;
    for (let i = 0; i < values.length; i++) sum += values[i];
    const mean = sum / values.length;
    let variance = 0;
    for (let i = 0; i < values.length; i++) {
      const d = values[i] - mean;
      variance += d * d;
    }
    return Math.sqrt(variance / values.length);
  }

  function recordFrame(now) {
    if (telemetry.lastFrameAt > 0) {
      const delta = now - telemetry.lastFrameAt;
      if (delta > 34) telemetry.slowFrames.push(now);
    }
    telemetry.lastFrameAt = now;
    telemetry.frameTimes.push(now);
    while (telemetry.frameTimes.length && telemetry.frameTimes[0] < now - 1000) telemetry.frameTimes.shift();
    while (telemetry.slowFrames.length && telemetry.slowFrames[0] < now - 10000) telemetry.slowFrames.shift();
  }

  function sampleTelemetry(now, gp) {
    const ts = Number(gp.timestamp);
    if (!Number.isFinite(ts) || ts <= 0) {
      telemetry.hasTimestamp = false;
      return;
    }
    telemetry.hasTimestamp = true;

    if (ts !== telemetry.lastTs) {
      if (telemetry.lastTs > 0) {
        const dt = ts - telemetry.lastTs;
        if (dt > 0.25 && dt < 120) {
          telemetry.intervals.push({ at: now, ms: dt });
          if (telemetry.intervals.length > 240) telemetry.intervals.shift();
        }
      }
      telemetry.lastTs = ts;

      const age = now - ts;
      if (age >= -1 && age < 1000) {
        telemetry.ages.push({ at: now, ms: Math.max(0, age) });
        if (telemetry.ages.length > 240) telemetry.ages.shift();
      }
    }
  }

  function computeMetrics(now) {
    const cutoff = now - 2000;
    while (telemetry.intervals.length && telemetry.intervals[0].at < cutoff) telemetry.intervals.shift();
    while (telemetry.ages.length && telemetry.ages[0].at < cutoff) telemetry.ages.shift();

    const intervals = telemetry.intervals.map((item) => item.ms);
    const ages = telemetry.ages.map((item) => item.ms);

    let pollHz = null;
    let reportMs = null;
    let jitter = null;
    if (intervals.length >= 2) {
      reportMs = quantile(intervals, 0.5);
      pollHz = reportMs > 0 ? 1000 / reportMs : null;
      jitter = standardDeviation(intervals);
    }

    let ageP50 = null;
    let ageP95 = null;
    if (ages.length >= 2) {
      ageP50 = quantile(ages, 0.5);
      ageP95 = quantile(ages, 0.95);
    }

    const fps = telemetry.frameTimes.length >= 2 ? telemetry.frameTimes.length : null;

    return {
      pollHz,
      reportMs,
      jitter,
      ageP50,
      ageP95,
      fps,
      slow: telemetry.slowFrames.length,
      intervalSamples: intervals.length,
      ageSamples: ages.length,
      hasTimestamp: telemetry.hasTimestamp
    };
  }

  /* ------------------------------------------------------------------------
     Vibration helpers
     ------------------------------------------------------------------------ */

  function getActuator(gp) {
    if (!gp || !gp.vibrationActuator) return null;
    const act = gp.vibrationActuator;
    return typeof act.playEffect === 'function' ? act : null;
  }

  function vibrationCapability(gp) {
    return !!(gp && getActuator(gp) && !vibrationBroken);
  }

  function playRumble(gp, strong, weak, durationMs) {
    const act = getActuator(gp);
    if (!act || vibrationBroken) return false;
    let result;
    try {
      result = act.playEffect('dual-rumble', {
        type: 'dual-rumble',
        duration: Math.max(0, Math.round(durationMs)),
        startDelay: 0,
        strongMagnitude: clamp(strong, 0, 1),
        weakMagnitude: clamp(weak, 0, 1)
      });
    } catch (err) {
      vibrationBroken = true;
      refreshVibrationSupport(gp);
      return false;
    }
    if (result && typeof result.catch === 'function') {
      result.catch(() => {
        vibrationBroken = true;
        refreshVibrationSupport(getActivePad());
      });
    }
    return true;
  }

  function stopRumble(gp) {
    if (!gp || !gp.vibrationActuator) return;
    const act = gp.vibrationActuator;
    try {
      if (typeof act.reset === 'function') {
        const result = act.reset();
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } else if (typeof act.playEffect === 'function') {
        const result = act.playEffect('dual-rumble', {
          type: 'dual-rumble', duration: 0, startDelay: 0, strongMagnitude: 0, weakMagnitude: 0
        });
        if (result && typeof result.catch === 'function') result.catch(() => {});
      }
    } catch (err) {
      // Best effort only.
    }
  }

  function refreshVibrationSupport(pad) {
    const pill = $('#driftSupportPill');
    const note = $('#rumbleTestNote');
    const actuator = getActuator(pad);
    let pillText = 'Connect a controller to check rumble';
    let pillClass = 'info-pill';
    let noteText = 'Rumble test fires both motors for 0.9 s when supported.';

    if (pad) {
      if (vibrationBroken) {
        pillText = 'Rumble unavailable on this connection';
        pillClass = 'info-pill is-off';
        noteText = 'Rumble was refused by this browser or controller. Everything else still works.';
      } else if (actuator) {
        pillText = 'Rumble ready';
        pillClass = 'info-pill is-on';
        noteText = 'Rumble test fires both motors for 0.9 s. Strongest support is in Chromium browsers.';
      } else {
        pillText = 'Rumble not exposed in this browser';
        pillClass = 'info-pill is-off';
        noteText = 'This browser or controller is not exposing vibrationActuator. The Drift Eraser still runs the guided sweep and software calibration.';
      }
    }

    if (pill) {
      setText(pill, pillText);
      if (pill.className !== pillClass) pill.className = pillClass;
    }
    setText(note, noteText);
  }

  /* ------------------------------------------------------------------------
     Canvas drawing
     ------------------------------------------------------------------------ */

  function prepareCanvas(canvas) {
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return null;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelW = Math.round(rect.width * dpr);
    const pixelH = Math.round(rect.height * dpr);
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    return { ctx, w: rect.width, h: rect.height };
  }

  function drawStickMap(canvas, opts) {
    const prepared = prepareCanvas(canvas);
    if (!prepared) return;
    const ctx = prepared.ctx;
    const w = prepared.w;
    const h = prepared.h;
    const size = Math.min(w, h) - 18;
    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.max(22, size / 2);
    const toX = (v) => cx + v * radius;
    const toY = (v) => cy - v * radius;

    const plate = ctx.createRadialGradient(cx, cy, radius * 0.05, cx, cy, radius * 1.1);
    plate.addColorStop(0, 'rgba(22, 33, 46, 0.9)');
    plate.addColorStop(1, 'rgba(5, 8, 12, 0.9)');
    ctx.fillStyle = plate;
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 6, 0, TWO_PI);
    ctx.fill();

    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    [0.33, 0.66, 1].forEach((f) => {
      ctx.beginPath();
      ctx.arc(cx, cy, radius * f, 0, TWO_PI);
      ctx.stroke();
    });

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.055)';
    ctx.beginPath();
    ctx.moveTo(cx - radius, cy);
    ctx.lineTo(cx + radius, cy);
    ctx.moveTo(cx, cy - radius);
    ctx.lineTo(cx, cy + radius);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.13)';
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TWO_PI);
    ctx.stroke();

    if (opts.showZones && opts.cfg) {
      const cfg = opts.cfg;
      ctx.save();
      ctx.strokeStyle = 'rgba(63, 227, 255, 0.58)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(cx, cy, clamp(cfg.outer, 0.01, 1) * radius, 0, TWO_PI);
      ctx.stroke();
      ctx.restore();

      const dzRadius = Math.max(2, clamp(cfg.deadzone, 0, 1) * radius);
      ctx.fillStyle = 'rgba(255, 189, 74, 0.06)';
      ctx.beginPath();
      ctx.arc(cx, cy, dzRadius, 0, TWO_PI);
      ctx.fill();
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 189, 74, 0.88)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.arc(cx, cy, dzRadius, 0, TWO_PI);
      ctx.stroke();
      ctx.restore();
    }

    const trail = opts.trail || [];
    for (let i = 0; i < trail.length; i++) {
      const p = trail[i];
      const alpha = ((i + 1) / (trail.length + 1)) * 0.34;
      ctx.fillStyle = opts.trailColor
        ? 'rgba(201, 255, 79, ' + alpha.toFixed(3) + ')'
        : 'rgba(146, 160, 175, ' + alpha.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(toX(clamp(p.x, -1.03, 1.03)), toY(clamp(p.y, -1.03, 1.03)), 1.6, 0, TWO_PI);
      ctx.fill();
    }

    if (opts.raw) {
      const rx = clamp(opts.raw.x, -1.03, 1.03);
      const ry = clamp(opts.raw.y, -1.03, 1.03);
      const rawColor = opts.rawColor || '#9ba8b6';
      ctx.save();
      if (opts.rawGlow) {
        ctx.shadowColor = rawColor;
        ctx.shadowBlur = 13;
      }
      ctx.fillStyle = rawColor;
      ctx.beginPath();
      ctx.arc(toX(rx), toY(ry), 4.3, 0, TWO_PI);
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = 'rgba(5, 10, 14, 0.9)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(toX(rx), toY(ry), 4.3, 0, TWO_PI);
      ctx.stroke();
    }

    if (opts.tuned) {
      const tx = clamp(opts.tuned.x, -1.03, 1.03);
      const ty = clamp(opts.tuned.y, -1.03, 1.03);
      const px = toX(tx);
      const py = toY(ty);
      ctx.save();
      ctx.shadowColor = 'rgba(63, 227, 255, 0.95)';
      ctx.shadowBlur = 16;
      ctx.fillStyle = '#3fe3ff';
      ctx.beginPath();
      ctx.arc(px, py, 5.5, 0, TWO_PI);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = '#eaffff';
      ctx.beginPath();
      ctx.arc(px, py, 1.9, 0, TWO_PI);
      ctx.fill();
    }

    ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
    ctx.beginPath();
    ctx.arc(cx, cy, 1.5, 0, TWO_PI);
    ctx.fill();
  }

  function drawCurveChart() {
    const prepared = prepareCanvas($('#curveCanvas'));
    if (!prepared) return;
    const ctx = prepared.ctx;
    const w = prepared.w;
    const h = prepared.h;
    const padL = 32;
    const padR = 12;
    const padT = 12;
    const padB = 22;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.lineWidth = 1;

    for (let i = 0; i <= 4; i++) {
      const x = padL + (pw * i) / 4;
      const y = padT + ph * (1 - i / 4);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.fillStyle = 'rgba(140, 155, 170, 0.75)';
    ctx.textAlign = 'center';
    ctx.fillText('0', padL, h - 6);
    ctx.fillText('INPUT', padL + pw / 2, h - 6);
    ctx.fillText('1', padL + pw, h - 6);
    ctx.save();
    ctx.translate(10, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('OUTPUT', 0, 0);
    ctx.restore();

    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.beginPath();
    ctx.moveTo(padL, padT + ph);
    ctx.lineTo(padL + pw, padT);
    ctx.stroke();
    ctx.restore();

    const drawCurve = (cfg, color, dash) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      if (dash) ctx.setLineDash(dash);
      ctx.beginPath();
      const steps = 120;
      for (let i = 0; i <= steps; i++) {
        const raw = i / steps;
        const out = shapeMag(raw, cfg);
        const x = padL + pw * raw;
        const y = padT + ph * (1 - clamp(out, 0, 1));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    };

    const p = state.profile;
    drawCurve(p.left, '#3fe3ff');
    drawCurve(p.right, '#c9ff4f', [5, 4]);
    drawCurve({
      deadzone: p.triggers.inner,
      outer: p.triggers.outer,
      anti: 0,
      curve: p.triggers.curve
    }, 'rgba(255, 189, 74, 0.62)', [2, 4]);
  }

  function drawVisible(now) {
    const latest = state.latest && state.latest.connected ? state.latest : null;
    if (state.tab === 'optimizer') {
      if (latest) {
        drawStickMap($('#optLeftCanvas'), {
          showZones: true, cfg: state.profile.left,
          raw: { x: latest.left.relX, y: latest.left.relY },
          tuned: { x: latest.left.x, y: latest.left.y },
          trail: trails.optLeft
        });
        drawStickMap($('#optRightCanvas'), {
          showZones: true, cfg: state.profile.right,
          raw: { x: latest.right.relX, y: latest.right.relY },
          tuned: { x: latest.right.x, y: latest.right.y },
          trail: trails.optRight
        });
      } else {
        drawStickMap($('#optLeftCanvas'), { showZones: true, cfg: state.profile.left, trail: [] });
        drawStickMap($('#optRightCanvas'), { showZones: true, cfg: state.profile.right, trail: [] });
      }
    } else if (state.tab === 'lab') {
      if (latest) {
        drawStickMap($('#labLeftCanvas'), {
          showZones: false,
          raw: { x: latest.raw.left.x, y: latest.raw.left.y },
          trail: trails.labLeft, trailColor: '#c9ff4f', rawColor: '#c9ff4f', rawGlow: true
        });
        drawStickMap($('#labRightCanvas'), {
          showZones: false,
          raw: { x: latest.raw.right.x, y: latest.raw.right.y },
          trail: trails.labRight, trailColor: '#c9ff4f', rawColor: '#c9ff4f', rawGlow: true
        });
      } else {
        drawStickMap($('#labLeftCanvas'), { showZones: false, trail: [] });
        drawStickMap($('#labRightCanvas'), { showZones: false, trail: [] });
      }
    }
  }

  /* ------------------------------------------------------------------------
     Profile UI
     ------------------------------------------------------------------------ */

  const STICK_CONTROLS = [
    { key: 'deadzone', label: 'Inner deadzone', min: 0, max: 35, step: 1, divisor: 100 },
    { key: 'outer', label: 'Outer threshold', min: 50, max: 100, step: 1, divisor: 100 },
    { key: 'anti', label: 'Anti-deadzone', min: 0, max: 25, step: 1, divisor: 100 },
    { key: 'curve', label: 'Response curve', min: 50, max: 250, step: 5, divisor: 100 }
  ];

  const TRIGGER_CONTROLS = [
    { key: 'inner', label: 'Inner threshold', min: 0, max: 40, step: 1, divisor: 100 },
    { key: 'outer', label: 'Outer threshold', min: 50, max: 100, step: 1, divisor: 100 },
    { key: 'curve', label: 'Trigger curve', min: 50, max: 250, step: 5, divisor: 100 }
  ];

  function controlHtml(prefix, controls) {
    return controls.map((c) => {
      const id = prefix + '-' + c.key;
      return '<div class="tuner-control">' +
        '<label for="' + id + '">' + c.label + '</label>' +
        '<input id="' + id + '" type="range" min="' + c.min + '" max="' + c.max + '" step="' + c.step +
        '" value="0" data-bind="' + prefix + '.' + c.key + '" data-divisor="' + c.divisor + '">' +
        '<output class="tuner-out" data-out="' + prefix + '.' + c.key + '">—</output>' +
        '</div>';
    }).join('');
  }

  function buildTuners() {
    const stickHtml = ['left', 'right'].map((side) => {
      const title = side === 'left' ? 'Left stick' : 'Right stick';
      const dotClass = side === 'right' ? 'right' : '';
      return '<div class="tuner-card" data-tuner="' + side + '">' +
        '<div class="tuner-head">' +
          '<span class="tuner-title"><i class="' + dotClass + '"></i>' + title + '</span>' +
          '<span class="tuner-bias" data-bias-head="' + side + '">No center bias captured</span>' +
        '</div>' +
        controlHtml(side, STICK_CONTROLS) +
        '<div class="bias-row">' +
          '<span data-bias-row="' + side + '">Center correction off</span>' +
          '<button class="bias-clear" type="button" data-action="clear-bias" data-side="' + side + '" disabled>Clear bias</button>' +
        '</div>' +
      '</div>';
    }).join('');
    $('#stickTuners').innerHTML = stickHtml;
    $('#triggerTuners').innerHTML = controlHtml('triggers', TRIGGER_CONTROLS);
  }

  function formatProfileOutput(path, value) {
    if (path.slice(-5) === 'curve') return value.toFixed(2) + '×';
    return Math.round(value * 100) + '%';
  }

  function snapshotProfile() {
    return JSON.parse(JSON.stringify(state.profile));
  }

  function presetMatches(presetName) {
    const preset = PRESETS[presetName];
    if (!preset) return false;
    const p = state.profile;
    const same = (a, b) => Math.abs(a - b) < 0.001;
    return same(p.left.curve, preset.curve) && same(p.right.curve, preset.curve) &&
      same(p.left.anti, preset.anti) && same(p.right.anti, preset.anti) &&
      same(p.triggers.curve, preset.triggerCurve);
  }

  function refreshProfileUI() {
    const p = state.profile;
    const preset = PRESETS[p.preset] || null;

    $$('#presetChips .preset-chip').forEach((btn) => {
      const active = btn.dataset.preset === p.preset;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    setText($('#presetBadge'), preset ? preset.label : 'Custom');
    setText($('#presetDesc'), preset
      ? preset.desc
      : (p.preset === 'custom'
        ? 'Custom curve and anti-deadzone values. Pick a preset any time to start again.'
        : 'Linear response with a light anti-deadzone. A solid all-round starting point.'));

    $$('input[data-bind]').forEach((input) => {
      const path = input.dataset.bind;
      const divisor = Number(input.dataset.divisor) || 1;
      const value = getProfileValue(path);
      const sliderValue = Math.round(value * divisor);
      const min = Number(input.min) || 0;
      const max = Number(input.max) || 100;
      const safeValue = clamp(sliderValue, min, max);
      if (Number(input.value) !== safeValue) input.value = String(safeValue);
      const pct = ((safeValue - min) / Math.max(1, max - min)) * 100;
      input.style.setProperty('--fill', pct.toFixed(1) + '%');
      const out = document.querySelector('[data-out="' + path + '"]');
      if (out) out.textContent = formatProfileOutput(path, value);
    });

    ['left', 'right'].forEach((side) => {
      const cfg = p[side];
      const hasBias = Math.abs(cfg.biasX) > 0.0005 || Math.abs(cfg.biasY) > 0.0005;
      const head = document.querySelector('[data-bias-head="' + side + '"]');
      const row = document.querySelector('[data-bias-row="' + side + '"]');
      const btn = document.querySelector('.bias-clear[data-side="' + side + '"]');
      if (head) {
        head.textContent = hasBias
          ? 'Bias X ' + signedZero(cfg.biasX) + ' · Y ' + signedZero(cfg.biasY)
          : 'No center bias captured';
      }
      if (row) row.textContent = hasBias ? 'Center correction active' : 'Center correction off';
      if (btn) btn.disabled = !hasBias;
    });

    setText($('#triggerSummary'), 'L2/R2 · ' + Math.round(p.triggers.inner * 100) + '% → ' + Math.round(p.triggers.outer * 100) + '%');

    updateGuideContent();
    drawCurveChart();
  }

  function handleProfileInput(input) {
    const path = input.dataset.bind;
    if (!path) return;
    const parts = path.split('.');
    const group = parts[0];
    const key = parts[1];
    const divisor = Number(input.dataset.divisor) || 1;
    let value = Number(input.value) / divisor;

    if (group === 'left' || group === 'right') {
      if (key === 'deadzone') value = clamp(value, 0, 0.35);
      else if (key === 'outer') value = clamp(value, 0.5, 1);
      else if (key === 'anti') value = clamp(value, 0, 0.25);
      else if (key === 'curve') value = clamp(value, 0.5, 2.5);
      state.profile[group][key] = value;
      if (key === 'curve' || key === 'anti') {
        if (state.profile.preset !== 'custom' && !presetMatches(state.profile.preset)) {
          state.profile.preset = 'custom';
        }
      }
    } else if (group === 'triggers') {
      if (key === 'inner') value = clamp(value, 0, 0.4);
      else if (key === 'outer') value = clamp(value, 0.5, 1);
      else if (key === 'curve') value = clamp(value, 0.5, 2.5);
      state.profile.triggers[key] = value;
      if (key === 'curve' && state.profile.preset !== 'custom' && !presetMatches(state.profile.preset)) {
        state.profile.preset = 'custom';
      }
    }

    persistProfile(false);
    refreshProfileUI();
  }

  function applyPreset(name) {
    const preset = PRESETS[name];
    if (!preset) return;
    ['left', 'right'].forEach((side) => {
      state.profile[side].curve = preset.curve;
      state.profile[side].anti = preset.anti;
    });
    state.profile.triggers.curve = preset.triggerCurve;
    state.profile.preset = name;
    persistProfile(false);
    refreshProfileUI();
    toast(preset.label + ' response applied.');
  }

  function guideSummaryText() {
    const p = state.profile;
    const preset = PRESETS[p.preset] || null;
    const fmtBias = (cfg) => (Math.abs(cfg.biasX) > 0.0005 || Math.abs(cfg.biasY) > 0.0005)
      ? 'bias ' + signedZero(cfg.biasX) + ', ' + signedZero(cfg.biasY) : 'no bias correction';
    const lines = [
      'ZeroDelay controller profile (' + (preset ? preset.label : 'Custom') + ')',
      'Left stick: deadzone ' + Math.round(p.left.deadzone * 100) + '%, outer ' + Math.round(p.left.outer * 100) +
        '%, anti-deadzone ' + Math.round(p.left.anti * 100) + '%, curve ' + p.left.curve.toFixed(2) + 'x, ' + fmtBias(p.left),
      'Right stick: deadzone ' + Math.round(p.right.deadzone * 100) + '%, outer ' + Math.round(p.right.outer * 100) +
        '%, anti-deadzone ' + Math.round(p.right.anti * 100) + '%, curve ' + p.right.curve.toFixed(2) + 'x, ' + fmtBias(p.right),
      'Triggers: inner ' + Math.round(p.triggers.inner * 100) + '%, outer ' + Math.round(p.triggers.outer * 100) +
        '%, curve ' + p.triggers.curve.toFixed(2) + 'x',
      'PS5: enter the deadzone percentages in each game; if center bias is listed, add those offsets in games without bias correction or use the calibration tool in the guide. PC: use the same values in Steam Input or your controller tool.'
    ];
    return lines.join('\n');
  }

  function updateGuideContent() {
    const p = state.profile;
    const preset = PRESETS[p.preset] || null;
    const presetLabel = preset ? preset.label : 'Custom';
    setText($('#guidePs5Left'), Math.round(p.left.deadzone * 100) + '%');
    setText($('#guidePs5Right'), Math.round(p.right.deadzone * 100) + '%');
    setText($('#guidePs5Preset'), presetLabel);
    setText($('#guidePcLeft'), Math.round(p.left.deadzone * 100) + '%');
    setText($('#guidePcRight'), Math.round(p.right.deadzone * 100) + '%');
    setText($('#guidePcOuterL'), Math.round(p.left.outer * 100) + '%');
    setText($('#guidePcOuterR'), Math.round(p.right.outer * 100) + '%');
    setText($('#guidePcCurveL'), p.left.curve.toFixed(2) + '×');
    setText($('#guidePcCurveR'), p.right.curve.toFixed(2) + '×');

    const hasBias = (cfg) => Math.abs(cfg.biasX) > 0.0005 || Math.abs(cfg.biasY) > 0.0005;
    const biasExtra = (cfg) => Math.ceil(Math.hypot(cfg.biasX, cfg.biasY) * 100);
    const biasText = hasBias(p.left) || hasBias(p.right)
      ? 'L ' + signedZero(p.left.biasX) + ', ' + signedZero(p.left.biasY) +
        ' · R ' + signedZero(p.right.biasX) + ', ' + signedZero(p.right.biasY)
      : 'None';

    const biasNote = $('#guidePs5BiasNote');
    if (biasNote) {
      if (hasBias(p.left) || hasBias(p.right)) {
        const extraL = biasExtra(p.left);
        const extraR = biasExtra(p.right);
        biasNote.textContent = 'Center bias correction is active in this app. In a PS5 game that cannot correct center itself, add roughly ' +
          extraL + '% left and ' + extraR + '% right to these numbers, or recalibrate the controller\'s center with the DualShock Calibration GUI first.';
      } else {
        biasNote.textContent = 'No center bias correction is active, so these deadzones cover the full resting drift. Start there and lower only if you see no drift.';
      }
    }

    const rows = [
      ['Active preset', presetLabel, true],
      ['Left stick deadzone', Math.round(p.left.deadzone * 100) + '%', true],
      ['Right stick deadzone', Math.round(p.right.deadzone * 100) + '%', true],
      ['Outer thresholds', Math.round(p.left.outer * 100) + '% L · ' + Math.round(p.right.outer * 100) + '% R', false],
      ['Response curves', p.left.curve.toFixed(2) + '× L · ' + p.right.curve.toFixed(2) + '× R', false],
      ['Anti-deadzone', Math.round(p.left.anti * 100) + '% L · ' + Math.round(p.right.anti * 100) + '% R', false],
      ['Center bias correction', biasText, false],
      ['Trigger window', Math.round(p.triggers.inner * 100) + '% → ' + Math.round(p.triggers.outer * 100) + '% · ' + p.triggers.curve.toFixed(2) + '×', false]
    ];

    const summary = $('#guideSummary');
    if (summary) {
      summary.innerHTML = rows.map((row) =>
        '<div class="gs-row"><span>' + row[0] + '</span><strong' + (row[2] ? ' class="hl"' : '') + '>' + escapeHtml(row[1]) + '</strong></div>'
      ).join('');
    }
  }

  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (err) {
      return false;
    }
  }

  function exportProfile() {
    try {
      const payload = {
        app: 'ZeroDelay Controller Optimizer',
        exportedAt: new Date().toISOString(),
        profile: state.profile
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'zerodelay-profile.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast('Profile JSON exported.');
    } catch (err) {
      toast('Export is not available in this browser. Use Copy settings instead.');
    }
  }

  /* ------------------------------------------------------------------------
     L3 / R3 stick drift monitor
     ------------------------------------------------------------------------ */

  const DRIFT_MONITOR = {
    windowMs: 2400,
    minSpanMs: 2200,
    minSamples: 24,
    restLimit: 0.4,
    maxNoise: 0.15,
    driftDetect: 0.02,
    driftModerate: 0.06,
    driftSevere: 0.12,
    jitterDetect: 0.03,
    jitterModerate: 0.06,
    jitterSevere: 0.12,
    meterMax: 0.15,
    evalEveryMs: 220,
    toastCooldownMs: 45000
  };

  const SEVERITY_RANK = { clear: 0, mild: 1, moderate: 2, severe: 3 };

  function classifyDrift(value) {
    if (value >= DRIFT_MONITOR.driftSevere) return 'severe';
    if (value >= DRIFT_MONITOR.driftModerate) return 'moderate';
    if (value >= DRIFT_MONITOR.driftDetect) return 'mild';
    return 'clear';
  }

  function classifyJitter(value) {
    if (value >= DRIFT_MONITOR.jitterSevere) return 'severe';
    if (value >= DRIFT_MONITOR.jitterModerate) return 'moderate';
    if (value >= DRIFT_MONITOR.jitterDetect) return 'mild';
    return 'clear';
  }

  function maxSeverity(a, b) {
    return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
  }

  function restKind(offset, noise) {
    const driftLevel = classifyDrift(offset);
    const jitterLevel = classifyJitter(noise);
    const hasDrift = driftLevel !== 'clear';
    const hasJitter = jitterLevel !== 'clear';
    return {
      driftLevel,
      jitterLevel,
      kind: hasDrift && hasJitter ? 'mixed' : hasDrift ? 'drift' : hasJitter ? 'jitter' : 'clear',
      severity: hasDrift || hasJitter ? maxSeverity(driftLevel, jitterLevel) : 'clear'
    };
  }

  function capWord(word) {
    return word.charAt(0).toUpperCase() + word.slice(1);
  }

  function makeDriftChannel(side) {
    return { side, samples: [], status: 'idle', result: null, evaluatedAt: 0, lastToastAt: 0, span: 0 };
  }

  const driftMonitor = {
    left: makeDriftChannel('left'),
    right: makeDriftChannel('right')
  };

  function resetDriftMonitor() {
    ['left', 'right'].forEach((side) => {
      const channel = driftMonitor[side];
      channel.samples.length = 0;
      channel.status = 'idle';
      channel.result = null;
      channel.evaluatedAt = 0;
      channel.lastToastAt = 0;
      channel.span = 0;
    });
  }

  function evaluateDriftChannel(channel, x, y, now) {
    const monitor = DRIFT_MONITOR;
    const mag = Math.hypot(x, y);

    if (mag > monitor.restLimit) {
      if (channel.samples.length) channel.samples.length = 0;
      channel.status = 'moving';
      channel.result = null;
      channel.evaluatedAt = 0;
      channel.span = 0;
      return;
    }

    const cutoff = now - monitor.windowMs;
    let drop = 0;
    while (drop < channel.samples.length && channel.samples[drop].t < cutoff) drop++;
    if (drop > 0) channel.samples.splice(0, drop);
    channel.samples.push({ x, y, t: now });
    const span = now - channel.samples[0].t;
    channel.span = span;

    if (span < monitor.minSpanMs || channel.samples.length < monitor.minSamples) {
      channel.status = 'collecting';
      channel.result = null;
      return;
    }
    if (now - channel.evaluatedAt < monitor.evalEveryMs) return;
    channel.evaluatedAt = now;

    const n = channel.samples.length;
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < n; i++) {
      sx += channel.samples[i].x;
      sy += channel.samples[i].y;
    }
    const meanX = sx / n;
    const meanY = sy / n;
    const residuals = new Array(n);
    const mags = new Array(n);
    for (let i = 0; i < n; i++) {
      const sample = channel.samples[i];
      residuals[i] = Math.hypot(sample.x - meanX, sample.y - meanY);
      mags[i] = Math.hypot(sample.x, sample.y);
    }
    residuals.sort((a, b) => a - b);
    mags.sort((a, b) => a - b);
    const noise = quantileSorted(residuals, 0.95);
    const drift = quantileSorted(mags, 0.95);

    if (noise > monitor.maxNoise) {
      channel.status = 'collecting';
      channel.result = null;
      return;
    }

    const offset = Math.hypot(meanX, meanY);
    const rest = restKind(offset, noise);
    const detected = rest.kind !== 'clear';
    channel.result = {
      drift,
      offset,
      noise,
      biasX: meanX,
      biasY: meanY,
      kind: rest.kind,
      driftLevel: rest.driftLevel,
      jitterLevel: rest.jitterLevel,
      severity: rest.severity,
      detected,
      samples: n,
      span
    };
    channel.status = detected ? 'detected' : 'clear';

    if (detected && now - channel.lastToastAt >= monitor.toastCooldownMs) {
      channel.lastToastAt = now;
      const tag = channel.side === 'left' ? 'L3 (left stick)' : 'R3 (right stick)';
      let message;
      if (rest.kind === 'jitter') {
        message = tag + ' stick jitter detected: ±' + fmtPct(noise, 1) + ' noise · ' + rest.jitterLevel + '.';
      } else if (rest.kind === 'mixed') {
        message = tag + ' drift + jitter detected: ' + fmtPct(offset, 1) + ' offset, ±' + fmtPct(noise, 1) + ' noise · ' + rest.severity + '.';
      } else {
        message = tag + ' steady drift detected: ' + fmtPct(offset, 1) + ' offset · ' + rest.driftLevel + '.';
      }
      toast(message);
    }
  }

  function updateDriftMonitor(now, gp) {
    if (!gp || !state.latest || !state.latest.connected) return;
    const raw = state.latest.raw;
    evaluateDriftChannel(driftMonitor.left, raw.left.x, raw.left.y, now);
    evaluateDriftChannel(driftMonitor.right, raw.right.x, raw.right.y, now);
  }

  function restCompensated(side, result) {
    const cfg = state.profile[side];
    const reach = clamp(result.offset + result.noise, 0, 1);
    const dirX = result.offset > 1e-6 ? result.biasX / result.offset : 1;
    const dirY = result.offset > 1e-6 ? result.biasY / result.offset : 0;
    return !shapeStick(dirX * reach, dirY * reach, cfg).active;
  }

  function updateDriftMonitorUI(gp) {
    const hasPad = !!gp && state.latest && state.latest.connected;
    const detected = [];

    ['left', 'right'].forEach((side) => {
      const prefix = side === 'left' ? 'Left' : 'Right';
      const tag = side === 'left' ? 'L3' : 'R3';
      const channel = driftMonitor[side];
      const card = $('#monitorCard' + prefix);
      const chip = $('#monitorChip' + prefix);
      const valueEl = $('#monitorValue' + prefix);
      const valueLabel = $('#monitorValueLabel' + prefix);
      const meter = $('#monitorMeter' + prefix);
      const detail = $('#monitorDetail' + prefix);

      let level = 'idle';
      let chipText = 'Waiting';
      let valueText = '—';
      let valueLabelText = 'resting drift';
      let meterPct = 0;
      let detailText = 'Connect a controller to scan ' + tag + ' drift and jitter.';

      if (hasPad) {
        if (channel.status === 'detected' && channel.result) {
          const r = channel.result;
          const fixed = restCompensated(side, r);
          level = r.severity;
          if (r.kind === 'jitter') {
            chipText = 'Jitter';
            valueText = '±' + fmtPct(r.noise, 1);
            valueLabelText = 'stick jitter';
            meterPct = clamp(r.noise / DRIFT_MONITOR.meterMax, 0, 1) * 100;
            detailText = capWord(r.jitterLevel) + ' stick jitter · offset ' + fmtPct(r.offset, 1) +
              ' · noise ±' + fmtPct(r.noise, 1) + ' · ' + (fixed ? 'compensated in your profile' : 'not fully compensated');
          } else {
            chipText = r.kind === 'mixed' ? 'Drift + jitter' : 'Drift';
            valueText = fmtPct(r.offset, 1);
            valueLabelText = r.kind === 'mixed' ? 'drift + jitter' : 'steady drift';
            meterPct = clamp(r.offset / DRIFT_MONITOR.meterMax, 0, 1) * 100;
            const lead = r.kind === 'mixed'
              ? capWord(r.severity) + ' drift + ' + r.jitterLevel + ' jitter'
              : capWord(r.driftLevel) + ' steady drift';
            detailText = lead + ' · offset ' + fmtPct(r.offset, 1) +
              ' · noise ±' + fmtPct(r.noise, 1) + ' · ' + (fixed ? 'compensated in your profile' : 'not fully compensated');
          }
          detected.push({ tag, kind: r.kind, offset: r.offset, noise: r.noise, fixed });
        } else if (channel.status === 'clear' && channel.result) {
          const r = channel.result;
          level = 'clear';
          chipText = 'Clear';
          valueText = fmtPct(r.drift, 1);
          valueLabelText = 'resting drift';
          meterPct = clamp(r.drift / DRIFT_MONITOR.meterMax, 0, 1) * 100;
          detailText = 'Clear · steady offset ' + fmtPct(r.offset, 1) + ' · jitter ±' + fmtPct(r.noise, 1) +
            ' · under 2% drift / 3% jitter thresholds.';
        } else if (channel.status === 'moving') {
          level = 'checking';
          chipText = 'In use';
          detailText = tag + ' is moving. Release the stick to scan for drift and jitter.';
        } else {
          level = 'checking';
          chipText = 'Scanning';
          meterPct = clamp((channel.span || 0) / DRIFT_MONITOR.minSpanMs, 0, 1) * 100;
          detailText = 'Hold ' + tag + ' free for a moment — reading steady drift and jitter.';
        }
      }

      if (card) card.dataset.level = level;
      setText(chip, chipText);
      setText(valueEl, valueText);
      setText(valueLabel, valueLabelText);
      if (meter) meter.style.width = meterPct.toFixed(1) + '%';
      setText(detail, detailText);
    });

    const alertEl = $('#driftAlert');
    if (!alertEl) return;
    if (!hasPad || !detected.length) {
      alertEl.hidden = true;
      return;
    }

    alertEl.hidden = false;
    const parts = detected.map((d) => {
      if (d.kind === 'jitter') return d.tag + ' jitter ±' + fmtPct(d.noise, 1);
      if (d.kind === 'mixed') return d.tag + ' drift ' + fmtPct(d.offset, 1) + ' + jitter ±' + fmtPct(d.noise, 1);
      return d.tag + ' drift ' + fmtPct(d.offset, 1);
    });
    const hasDrift = detected.some((d) => d.kind === 'drift' || d.kind === 'mixed');
    const hasJitter = detected.some((d) => d.kind === 'jitter' || d.kind === 'mixed');
    const anyUncompensated = detected.some((d) => !d.fixed);
    const baseTitle = hasDrift && hasJitter ? 'Stick drift and jitter detected' : hasDrift ? 'Stick drift detected' : 'Stick jitter detected';
    setText($('#driftAlertTitle'), anyUncompensated ? baseTitle : baseTitle + ' — currently compensated');
    setText($('#driftAlertText'), anyUncompensated
      ? parts.join(' · ') + ' resting issue. Run Drift Eraser to vibrate L3 and R3 and apply a fresh software fix.'
      : parts.join(' · ') + ' is already corrected by your active profile. Re-run Drift Eraser any time for a fresh hardware reset.');
    const alertBtn = $('#driftAlertBtn');
    if (alertBtn) {
      alertBtn.textContent = anyUncompensated ? 'Open Drift Eraser' : 'Open Optimizer';
      alertBtn.dataset.driftAlertAction = anyUncompensated ? 'drift' : 'optimizer';
    }
  }

  /* ------------------------------------------------------------------------
     Auto-Tune
     ------------------------------------------------------------------------ */

  const AUTO_DURATION = { rest: 3, range: 4 };

  const autoTune = {
    active: false,
    phase: 'idle',
    phaseStart: 0,
    restSamples: { left: [], right: [] },
    restTrigger: { l: 0, r: 0 },
    range: { l: 0, r: 0, trigL: 0, trigR: 0 },
    result: null
  };

  let atRefs = null;

  function analyzeRest(samples) {
    const n = samples.length;
    if (!n) {
      return { n: 0, meanX: 0, meanY: 0, biasX: 0, biasY: 0, noise: 0, driftP95: 0, maxResidual: 0, moved: false };
    }
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < n; i++) {
      sx += samples[i].x;
      sy += samples[i].y;
    }
    const meanX = sx / n;
    const meanY = sy / n;
    const biasX = clamp(meanX, -0.25, 0.25);
    const biasY = clamp(meanY, -0.25, 0.25);
    const rawMags = new Array(n);
    const residuals = new Array(n);
    let maxResidual = 0;
    for (let i = 0; i < n; i++) {
      const x = samples[i].x;
      const y = samples[i].y;
      rawMags[i] = Math.hypot(x, y);
      const r = Math.hypot(x - biasX, y - biasY);
      residuals[i] = r;
      if (r > maxResidual) maxResidual = r;
    }
    rawMags.sort((a, b) => a - b);
    residuals.sort((a, b) => a - b);
    return {
      n,
      meanX,
      meanY,
      biasX,
      biasY,
      noise: quantileSorted(residuals, 0.98),
      driftP95: quantileSorted(rawMags, 0.95),
      maxResidual,
      moved: maxResidual > 0.25
    };
  }

  function recommendedDeadzone(noise) {
    return clamp(Math.ceil((noise + 0.015) * 100 - 1e-9) / 100, 0.02, 0.35);
  }

  function recommendedOuter(maxReach) {
    if (maxReach < 0.8) return null;
    return clamp(Math.floor(Math.min(1, maxReach) * 100 + 1e-6) / 100, 0.8, 1);
  }

  function autoTuneIdleHtml() {
    return '' +
      '<div class="at-head">' +
        '<div>' +
          '<span class="eyebrow"><span class="eyebrow-dot lime"></span> Guided calibration</span>' +
          '<h3>Auto-Tune L3 and R3</h3>' +
          '<p>Two short captures find each stick\'s true rest point, check it for steady drift and jitter, map its full range, then apply center-bias correction and the tightest safe deadzone.</p>' +
        '</div>' +
        '<button class="btn btn-primary" type="button" data-at="start">Start Auto-Tune</button>' +
      '</div>' +
      '<ol class="at-flow">' +
        '<li><span>1</span><div><strong>Read center · 3 s</strong><small>Hands off both sticks. Captures drift and resting noise.</small></div></li>' +
        '<li><span>2</span><div><strong>Map range · 4 s</strong><small>Roll both sticks around the outer edge and pull L2/R2 fully.</small></div></li>' +
        '<li><span>3</span><div><strong>Apply &amp; save</strong><small>Bias correction and fresh deadzones go live instantly.</small></div></li>' +
      '</ol>';
  }

  function autoTuneRunningHtml() {
    const isRest = autoTune.phase === 'rest';
    const tag = isRest ? 'STEP 1 OF 2 · READ CENTER' : 'STEP 2 OF 2 · MAP RANGE';
    const title = isRest ? 'Let both sticks rest' : 'Roll both sticks around the outer edge';
    const sub = isRest
      ? 'Hands off both sticks and triggers. ZeroDelay is recording each stick\'s true rest point and drift.'
      : 'Circle both sticks smoothly around their full outer edge and pull L2 and R2 fully. This maps your real range.';
    const liveL = isRest ? 'Left drift' : 'Left range';
    const liveR = isRest ? 'Right drift' : 'Right range';
    return '' +
      '<div class="at-run-head">' +
        '<span class="eyebrow"><span class="eyebrow-dot lime"></span> ' + tag + '</span>' +
        '<h3 id="atStepTitle">' + title + '</h3>' +
        '<p id="atStepSub">' + sub + '</p>' +
      '</div>' +
      '<div class="at-live">' +
        '<div><span>' + liveL + '</span><strong id="atLiveL">0.000</strong></div>' +
        '<div><span>' + liveR + '</span><strong id="atLiveR">0.000</strong></div>' +
        '<div><span>Time left</span><strong id="atTime">' + (isRest ? AUTO_DURATION.rest : AUTO_DURATION.range).toFixed(1) + 's</strong></div>' +
      '</div>' +
      '<div class="at-progress"><i id="atBar"></i></div>' +
      '<div class="at-run-actions"><button class="btn btn-ghost btn-sm" type="button" data-at="cancel">Cancel</button></div>';
  }

  function deltaCell(oldValue, newValue, formatter) {
    const changed = Math.abs(oldValue - newValue) > 0.0005;
    if (!changed) return '<span class="new">' + formatter(newValue) + '</span>';
    return '<span class="old">' + formatter(oldValue) + '</span><span class="new">' + formatter(newValue) + '</span>';
  }

  function autoTuneResultCard(title, side, result) {
    const oldCfg = result.old[side];
    const info = result[side];
    if (!info.applied) {
      return '<div class="at-result-card"><div class="at-result-title">' + title + '</div>' +
        '<dl><div><dt>Status</dt><dd>Not enough samples</dd></div>' +
        '<div><dt>Deadzone</dt><dd>' + fmtPct(oldCfg.deadzone) + ' kept</dd></div></dl></div>';
    }
    const biasCell = info.hasBias
      ? 'X ' + signedZero(info.biasX) + ' · Y ' + signedZero(info.biasY)
      : 'None needed';
    const driftLevel = info.driftLevel || classifyDrift(info.offset || 0);
    const jitterLevel = info.jitterLevel || classifyJitter(info.noise);
    const driftCell = driftLevel === 'clear'
      ? 'None · ' + fmtPct(info.offset || 0, 1) + ' offset'
      : fmtPct(info.offset || 0, 1) + ' · ' + driftLevel;
    const jitterCell = jitterLevel === 'clear'
      ? 'None · ±' + fmtPct(info.noise, 1)
      : '±' + fmtPct(info.noise, 1) + ' · ' + jitterLevel;
    return '<div class="at-result-card">' +
      '<div class="at-result-title">' + title + '</div>' +
      '<dl>' +
        '<div><dt>Steady drift</dt><dd>' + driftCell + '</dd></div>' +
        '<div><dt>Jitter (noise)</dt><dd>' + jitterCell + '</dd></div>' +
        '<div><dt>Deadzone</dt><dd>' + deltaCell(oldCfg.deadzone, info.deadzone, (v) => fmtPct(v)) + '</dd></div>' +
        '<div><dt>Outer threshold</dt><dd>' + deltaCell(oldCfg.outer, info.outer, (v) => fmtPct(v)) + '</dd></div>' +
        '<div><dt>Center bias</dt><dd>' + biasCell + '</dd></div>' +
      '</dl>' +
    '</div>';
  }

  function autoTuneDoneHtml() {
    const result = autoTune.result;
    if (!result) return autoTuneIdleHtml();
    const warnings = result.warnings || [];
    const warningHtml = warnings.length
      ? '<div class="at-note"><strong>Heads-up:</strong> ' + warnings.map(escapeHtml).join(' ') + '</div>'
      : '<div class="at-note ok">Calibration applied and saved. Center-bias correction and fresh deadzones are live in the Optimizer right now.</div>';
    return '' +
      '<div class="at-head">' +
        '<div>' +
          '<span class="eyebrow"><span class="eyebrow-dot lime"></span> Calibration complete</span>' +
          '<h3>L3 and R3 calibrated</h3>' +
          '<p>Steady drift, jitter, rest points and full range were checked on both sticks and folded into your tuning profile. The current response preset was kept.</p>' +
        '</div>' +
        '<div class="at-done-actions">' +
          '<button class="btn btn-ghost btn-sm" type="button" data-at="restart">Run again</button>' +
          '<button class="btn btn-primary btn-sm" type="button" data-at="drift">Open Drift Eraser</button>' +
        '</div>' +
      '</div>' +
      '<div class="at-result-grid">' +
        autoTuneResultCard('L3 · Left stick', 'left', result) +
        autoTuneResultCard('R3 · Right stick', 'right', result) +
      '</div>' +
      warningHtml;
  }

  function renderAutoTune() {
    const panel = $('#autoTunePanel');
    if (!panel) return;
    if (autoTune.phase === 'rest' || autoTune.phase === 'range') {
      panel.innerHTML = autoTuneRunningHtml();
      atRefs = {
        bar: $('#atBar'),
        time: $('#atTime'),
        liveL: $('#atLiveL'),
        liveR: $('#atLiveR')
      };
    } else if (autoTune.phase === 'done') {
      panel.innerHTML = autoTuneDoneHtml();
      atRefs = null;
    } else {
      panel.innerHTML = autoTuneIdleHtml();
      atRefs = null;
    }
  }

  function startAutoTune() {
    const gp = getActivePad();
    if (!gp) {
      openConnector();
      return;
    }
    autoTune.active = true;
    autoTune.phase = 'rest';
    autoTune.phaseStart = performance.now();
    autoTune.restSamples = { left: [], right: [] };
    autoTune.restTrigger = { l: 0, r: 0 };
    autoTune.range = { l: 0, r: 0, trigL: 0, trigR: 0 };
    autoTune.result = null;
    renderAutoTune();
    const panel = $('#autoTunePanel');
    if (panel && panel.scrollIntoView) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function cancelAutoTune(silent, message) {
    const wasActive = autoTune.active;
    autoTune.active = false;
    autoTune.phase = 'idle';
    autoTune.result = null;
    atRefs = null;
    renderAutoTune();
    if (wasActive && !silent) toast(message || 'Auto-Tune cancelled. Profile unchanged.');
  }

  function updateAutoTuneRunningUI(elapsed, duration, valueL, valueR) {
    if (!atRefs) return;
    const pct = clamp(elapsed / duration, 0, 1) * 100;
    if (atRefs.bar) atRefs.bar.style.width = pct.toFixed(1) + '%';
    setText(atRefs.time, Math.max(0, duration - elapsed).toFixed(1) + 's');
    setText(atRefs.liveL, valueL.toFixed(3));
    setText(atRefs.liveR, valueR.toFixed(3));
  }

  function tickAutoTune(now, gp) {
    if (!autoTune.active || !gp || !state.latest || !state.latest.connected) return;
    const raw = state.latest.raw;

    if (autoTune.phase === 'rest') {
      const duration = AUTO_DURATION.rest;
      const elapsed = (now - autoTune.phaseStart) / 1000;
      if (elapsed >= duration) {
        autoTune.phase = 'range';
        autoTune.phaseStart = now;
        renderAutoTune();
        return;
      }
      if (autoTune.restSamples.left.length < 600) {
        autoTune.restSamples.left.push({ x: raw.left.x, y: raw.left.y });
        autoTune.restSamples.right.push({ x: raw.right.x, y: raw.right.y });
      }
      autoTune.restTrigger.l = Math.max(autoTune.restTrigger.l, raw.l2);
      autoTune.restTrigger.r = Math.max(autoTune.restTrigger.r, raw.r2);
      updateAutoTuneRunningUI(elapsed, duration, Math.hypot(raw.left.x, raw.left.y), Math.hypot(raw.right.x, raw.right.y));
    } else if (autoTune.phase === 'range') {
      const duration = AUTO_DURATION.range;
      const elapsed = (now - autoTune.phaseStart) / 1000;
      if (elapsed >= duration) {
        finishAutoTune(gp);
        return;
      }
      autoTune.range.l = Math.max(autoTune.range.l, Math.hypot(raw.left.x, raw.left.y));
      autoTune.range.r = Math.max(autoTune.range.r, Math.hypot(raw.right.x, raw.right.y));
      autoTune.range.trigL = Math.max(autoTune.range.trigL, raw.l2);
      autoTune.range.trigR = Math.max(autoTune.range.trigR, raw.r2);
      updateAutoTuneRunningUI(elapsed, duration, autoTune.range.l, autoTune.range.r);
    }
  }

  function finishAutoTune(gp) {
    autoTune.active = false;
    autoTune.phase = 'done';
    atRefs = null;

    const leftRest = analyzeRest(autoTune.restSamples.left);
    const rightRest = analyzeRest(autoTune.restSamples.right);
    const old = snapshotProfile();
    const warnings = [];
    const leftApplied = leftRest.n >= 5;
    const rightApplied = rightRest.n >= 5;
    if (!leftApplied || !rightApplied) warnings.push('Not enough resting samples were captured for one stick; its previous settings were kept.');

    const maxReachL = autoTune.range.l;
    const maxReachR = autoTune.range.r;
    const outerL = recommendedOuter(maxReachL);
    const outerR = recommendedOuter(maxReachR);
    if (outerL == null) warnings.push('Left stick never reached the outer edge, so its outer threshold was kept.');
    if (outerR == null) warnings.push('Right stick never reached the outer edge, so its outer threshold was kept.');

    const trigInnerL = clamp(Math.ceil((autoTune.restTrigger.l + 0.02) * 100 - 1e-9) / 100, 0.02, 0.2);
    const trigInnerR = clamp(Math.ceil((autoTune.restTrigger.r + 0.02) * 100 - 1e-9) / 100, 0.02, 0.2);
    const trigOuterL = autoTune.range.trigL >= 0.6 ? clamp(Math.floor(autoTune.range.trigL * 100 + 1e-6) / 100, 0.5, 1) : null;
    const trigOuterR = autoTune.range.trigR >= 0.6 ? clamp(Math.floor(autoTune.range.trigR * 100 + 1e-6) / 100, 0.5, 1) : null;
    const triggersApplied = trigOuterL != null && trigOuterR != null;
    if (gp && gp.buttons && gp.buttons.length > 7 && !triggersApplied) {
      warnings.push('L2/R2 were not pulled fully during the range pass, so trigger thresholds were kept.');
    }

    if (leftApplied) {
      state.profile.left.biasX = roundTo(leftRest.biasX, 4);
      state.profile.left.biasY = roundTo(leftRest.biasY, 4);
      state.profile.left.deadzone = recommendedDeadzone(leftRest.noise);
      if (outerL != null) state.profile.left.outer = outerL;
    }
    if (rightApplied) {
      state.profile.right.biasX = roundTo(rightRest.biasX, 4);
      state.profile.right.biasY = roundTo(rightRest.biasY, 4);
      state.profile.right.deadzone = recommendedDeadzone(rightRest.noise);
      if (outerR != null) state.profile.right.outer = outerR;
    }
    if (triggersApplied) {
      state.profile.triggers.inner = Math.max(trigInnerL, trigInnerR);
      state.profile.triggers.outer = Math.min(trigOuterL, trigOuterR);
      if (state.profile.triggers.outer < state.profile.triggers.inner + 0.05) {
        state.profile.triggers.outer = Math.min(1, state.profile.triggers.inner + 0.05);
      }
    }

    if (leftRest.moved || rightRest.moved) {
      warnings.push('Sticks moved during the center capture, so the deadzone may be larger than needed. Run again with hands off for a tighter tune.');
    }

    const leftOffset = Math.hypot(leftRest.meanX, leftRest.meanY);
    const rightOffset = Math.hypot(rightRest.meanX, rightRest.meanY);
    const infoL = {
      applied: leftApplied,
      n: leftRest.n,
      biasX: leftRest.biasX,
      biasY: leftRest.biasY,
      hasBias: Math.abs(leftRest.biasX) > 0.0005 || Math.abs(leftRest.biasY) > 0.0005,
      offset: leftOffset,
      noise: leftRest.noise,
      driftLevel: classifyDrift(leftOffset),
      jitterLevel: classifyJitter(leftRest.noise),
      driftP95: leftRest.driftP95,
      deadzone: leftApplied ? state.profile.left.deadzone : old.left.deadzone,
      outer: leftApplied ? state.profile.left.outer : old.left.outer
    };
    const infoR = {
      applied: rightApplied,
      n: rightRest.n,
      biasX: rightRest.biasX,
      biasY: rightRest.biasY,
      hasBias: Math.abs(rightRest.biasX) > 0.0005 || Math.abs(rightRest.biasY) > 0.0005,
      offset: rightOffset,
      noise: rightRest.noise,
      driftLevel: classifyDrift(rightOffset),
      jitterLevel: classifyJitter(rightRest.noise),
      driftP95: rightRest.driftP95,
      deadzone: rightApplied ? state.profile.right.deadzone : old.right.deadzone,
      outer: rightApplied ? state.profile.right.outer : old.right.outer
    };

    autoTune.result = {
      old,
      left: infoL,
      right: infoR,
      warnings
    };

    persistProfile(false);
    refreshProfileUI();
    renderAutoTune();
    toast('Auto-Tune complete — profile applied and saved.');
  }

  /* ------------------------------------------------------------------------
     Drift Eraser
     ------------------------------------------------------------------------ */

  const DRIFT_PHASES = [
    { id: 'baseline', label: 'Baseline', title: 'Read baseline drift', sub: 'Hands off L3 and R3. Measuring where both sticks rest right now.', dur: 3 },
    { id: 'loosen', label: 'Resonance', title: 'Resonance loosen', sub: 'Hold the controller normally. Both motors surge in opposing waves at maximum drive to free the L3 and R3 stick mechanics.', dur: 6 },
    { id: 'sweep', label: 'Full sweep', title: 'Full-range sweep', sub: 'Roll L3 and R3 around their full outer edge in steady circles while light vibration keeps them moving.', dur: 8 },
    { id: 'snap', label: 'Snap-back', title: 'Snap-back pulses', sub: 'Let go of L3 and R3 completely. Strong pulses snap the springs back to true center.', dur: 6 },
    { id: 'settle', label: 'Settle', title: 'Settle & measure', sub: 'Hands off. Vibration is off — reading the new resting drift on L3 and R3.', dur: 4 }
  ];
  const DRIFT_TOTAL = DRIFT_PHASES.reduce((sum, p) => sum + p.dur, 0);

  const drift = {
    active: false,
    phaseIndex: 0,
    phaseStart: 0,
    elapsedBefore: 0,
    before: { left: [], right: [] },
    after: { left: [], right: [] },
    nextVibeAt: 0,
    lastPulseKey: '',
    vibeOn: false,
    result: null
  };

  function buildPhaseList() {
    const list = $('#eraserPhaseList');
    if (!list) return;
    list.innerHTML = DRIFT_PHASES.map((p, i) =>
      '<li data-phase="' + i + '"><i></i><span>' + p.label + '</span></li>'
    ).join('');
  }

  function syncDriftPhaseList() {
    $$('#eraserPhaseList li').forEach((li, i) => {
      li.classList.toggle('is-active', drift.active && i === drift.phaseIndex);
      li.classList.toggle('is-done', drift.active ? i < drift.phaseIndex : true);
    });
  }

  function updateDriftPhaseUI() {
    const phase = DRIFT_PHASES[drift.phaseIndex];
    if (!phase) return;
    setText($('#eraserPhaseTag'), 'PHASE ' + (drift.phaseIndex + 1) + ' / ' + DRIFT_PHASES.length);
    setText($('#eraserPhaseTitle'), phase.title);
    setText($('#eraserPhaseSub'), phase.sub);
    syncDriftPhaseList();
  }

  function showDriftView(view) {
    const idle = $('#driftIdle');
    const run = $('#driftRun');
    const result = $('#driftResult');
    if (idle) idle.hidden = view !== 'idle';
    if (run) run.hidden = view !== 'run';
    if (result) result.hidden = view !== 'result';
  }

  function enterDriftPhase(index, now, gp) {
    drift.phaseIndex = index;
    drift.phaseStart = now;
    drift.nextVibeAt = 0;
    drift.lastPulseKey = '';
    drift.vibeOn = false;
    const phase = DRIFT_PHASES[index];
    if (phase && (phase.id === 'baseline' || phase.id === 'settle')) stopRumble(gp);
    updateDriftPhaseUI();
  }

  function startDriftRoutine() {
    const gp = getActivePad();
    if (!gp) {
      openConnector();
      return;
    }
    drift.active = true;
    drift.before = { left: [], right: [] };
    drift.after = { left: [], right: [] };
    drift.result = null;
    drift.nextVibeAt = 0;
    drift.lastPulseKey = '';
    drift.vibeOn = false;

    buildPhaseList();
    showDriftView('run');
    const visual = $('#eraserVisual');
    if (visual) visual.classList.remove('vibing');
    enterDriftPhase(0, performance.now(), gp);
    refreshVibrationSupport(gp);
  }

  function stopDriftRoutine(silent, message) {
    drift.active = false;
    drift.vibeOn = false;
    drift.nextVibeAt = 0;
    drift.lastPulseKey = '';
    stopRumble(getActivePad());
    const visual = $('#eraserVisual');
    if (visual) visual.classList.remove('vibing');
    showDriftView('idle');
    if (!silent) toast(message || 'Drift Eraser stopped. No changes applied.');
  }

  function driveDriftVibration(gp, phaseId, elapsed, now) {
    if (phaseId === 'baseline' || phaseId === 'settle') {
      drift.vibeOn = false;
      return 'OFF';
    }
    if (!vibrationCapability(gp)) {
      drift.vibeOn = false;
      return 'N/A';
    }

    if (phaseId === 'loosen') {
      if (now >= drift.nextVibeAt) {
        const wave = 0.5 + 0.5 * Math.sin(elapsed * Math.PI * 5);
        playRumble(gp, 0.22 + 0.78 * wave, 0.22 + 0.78 * (1 - wave), 220);
        drift.nextVibeAt = now + 100;
      }
      drift.vibeOn = true;
      return 'MAX';
    }

    if (phaseId === 'sweep') {
      if (now >= drift.nextVibeAt) {
        const wave = 0.5 + 0.5 * Math.sin(elapsed * Math.PI * 3);
        playRumble(gp, 0.45 + 0.2 * wave, 0.38 + 0.22 * (1 - wave), 240);
        drift.nextVibeAt = now + 110;
      }
      drift.vibeOn = true;
      return 'LIGHT';
    }

    if (phaseId === 'snap') {
      const cycle = 0.8;
      const t = elapsed % cycle;
      const key = String(Math.floor(elapsed / cycle));
      if (t < 0.16) {
        if (drift.lastPulseKey !== key) {
          playRumble(gp, 1.0, 0.85, 160);
          drift.lastPulseKey = key;
        }
        drift.vibeOn = true;
        return 'PULSE';
      }
      drift.vibeOn = false;
      return 'REST';
    }

    drift.vibeOn = false;
    return 'OFF';
  }

  function tickDrift(now, gp) {
    if (!drift.active || !gp || !state.latest || !state.latest.connected) return;
    const phase = DRIFT_PHASES[drift.phaseIndex];
    if (!phase) return;
    const elapsed = (now - drift.phaseStart) / 1000;

    if (elapsed >= phase.dur) {
      if (drift.phaseIndex >= DRIFT_PHASES.length - 1) {
        finishDriftRoutine(gp);
      } else {
        drift.elapsedBefore = 0;
        for (let i = 0; i <= drift.phaseIndex; i++) drift.elapsedBefore += DRIFT_PHASES[i].dur;
        enterDriftPhase(drift.phaseIndex + 1, now, gp);
      }
      return;
    }

    const raw = state.latest.raw;
    if (phase.id === 'baseline' && elapsed >= 0.2) {
      if (drift.before.left.length < 900) {
        drift.before.left.push({ x: raw.left.x, y: raw.left.y });
        drift.before.right.push({ x: raw.right.x, y: raw.right.y });
      }
    } else if (phase.id === 'settle' && elapsed >= 0.5) {
      if (drift.after.left.length < 900) {
        drift.after.left.push({ x: raw.left.x, y: raw.left.y });
        drift.after.right.push({ x: raw.right.x, y: raw.right.y });
      }
    }

    const vibeState = driveDriftVibration(gp, phase.id, elapsed, now);

    const prior = drift.phaseIndex === 0 ? 0 : (() => {
      let sum = 0;
      for (let i = 0; i < drift.phaseIndex; i++) sum += DRIFT_PHASES[i].dur;
      return sum;
    })();
    const totalProgress = clamp((prior + Math.min(elapsed, phase.dur)) / DRIFT_TOTAL, 0, 1);
    const ring = $('#eraserRing');
    if (ring) ring.style.strokeDashoffset = String(RING_CIRC * (1 - totalProgress));
    setText($('#eraserCountdown'), Math.max(0, phase.dur - elapsed).toFixed(1));
    setText($('#eraserLeftDrift'), Math.hypot(raw.left.x, raw.left.y).toFixed(3));
    setText($('#eraserRightDrift'), Math.hypot(raw.right.x, raw.right.y).toFixed(3));
    setText($('#eraserVibeState'), vibeState);

    const visual = $('#eraserVisual');
    if (visual) visual.classList.toggle('vibing', drift.vibeOn);

    const actuator = getActuator(gp);
    let note;
    if (vibrationBroken) {
      note = 'Rumble stopped responding in this browser — continuing with guided sweep and software calibration.';
    } else if (!actuator) {
      note = 'This browser or controller is not exposing rumble. Guided sweep and software calibration still run.';
    } else if (drift.vibeOn) {
      note = 'Rumble is driving both motors. Keep the controller in your hands.';
    } else {
      note = 'Rumble is idle for this phase.';
    }
    setText($('#eraserVibeNote'), note);
  }

  function driftResultCard(title, info, oldCfg) {
    if (info.applied) {
      const driftCell = info.driftLevel === 'clear'
        ? 'None · ' + fmtPct(info.offset, 1) + ' offset'
        : fmtPct(info.offset, 1) + ' · ' + info.driftLevel;
      const jitterCell = info.jitterLevel === 'clear'
        ? 'None · ±' + fmtPct(info.noise, 1)
        : '±' + fmtPct(info.noise, 1) + ' · ' + info.jitterLevel;
      return '<div class="at-result-card">' +
        '<div class="at-result-title">' + title + '</div>' +
        '<dl>' +
          '<div><dt>Steady drift after</dt><dd>' + driftCell + '</dd></div>' +
          '<div><dt>Jitter after</dt><dd>' + jitterCell + '</dd></div>' +
          '<div><dt>Deadzone</dt><dd>' + deltaCell(oldCfg.deadzone, info.deadzone, (v) => fmtPct(v)) + '</dd></div>' +
          '<div><dt>Center bias</dt><dd>' + (info.hasBias ? 'X ' + signedZero(info.biasX) + ' · Y ' + signedZero(info.biasY) : 'None needed') + '</dd></div>' +
          '<div><dt>Outer threshold</dt><dd>' + fmtPct(info.outer) + ' kept</dd></div>' +
        '</dl>' +
      '</div>';
    }
    return '<div class="at-result-card">' +
      '<div class="at-result-title">' + title + '</div>' +
      '<dl>' +
        '<div><dt>Deadzone</dt><dd>' + fmtPct(oldCfg.deadzone) + ' kept</dd></div>' +
        '<div><dt>Center bias</dt><dd>Not enough samples</dd></div>' +
      '</dl>' +
    '</div>';
  }

  function finishDriftRoutine(gp) {
    drift.active = false;
    drift.vibeOn = false;
    stopRumble(gp);
    const visual = $('#eraserVisual');
    if (visual) visual.classList.remove('vibing');

    const beforeL = analyzeRest(drift.before.left);
    const beforeR = analyzeRest(drift.before.right);
    let afterL = analyzeRest(drift.after.left);
    let afterR = analyzeRest(drift.after.right);
    const warnings = [];

    if (afterL.n < 5) {
      afterL = beforeL;
      warnings.push('Not enough post-routine samples for the left stick; baseline calibration was kept and re-applied.');
    }
    if (afterR.n < 5) {
      afterR = beforeR;
      warnings.push('Not enough post-routine samples for the right stick; baseline calibration was kept and re-applied.');
    }
    if (beforeL.moved || beforeR.moved || afterL.moved || afterR.moved) {
      warnings.push('Sticks moved during a resting capture, so readings may be noisy. Re-run for a cleaner result.');
    }

    const beforeAvg = (beforeL.driftP95 + beforeR.driftP95) / 2;
    const afterAvg = (afterL.driftP95 + afterR.driftP95) / 2;
    const old = snapshotProfile();

    const applyAfter = (side, info) => {
      state.profile[side].biasX = roundTo(info.biasX, 4);
      state.profile[side].biasY = roundTo(info.biasY, 4);
      state.profile[side].deadzone = recommendedDeadzone(info.noise);
    };
    applyAfter('left', afterL);
    applyAfter('right', afterR);

    const afterOffsetL = Math.hypot(afterL.meanX, afterL.meanY);
    const afterOffsetR = Math.hypot(afterR.meanX, afterR.meanY);
    const infoL = {
      applied: true,
      n: afterL.n,
      biasX: afterL.biasX,
      biasY: afterL.biasY,
      hasBias: Math.abs(afterL.biasX) > 0.0005 || Math.abs(afterL.biasY) > 0.0005,
      offset: afterOffsetL,
      noise: afterL.noise,
      driftLevel: classifyDrift(afterOffsetL),
      jitterLevel: classifyJitter(afterL.noise),
      deadzone: state.profile.left.deadzone,
      outer: state.profile.left.outer
    };
    const infoR = {
      applied: true,
      n: afterR.n,
      biasX: afterR.biasX,
      biasY: afterR.biasY,
      hasBias: Math.abs(afterR.biasX) > 0.0005 || Math.abs(afterR.biasY) > 0.0005,
      offset: afterOffsetR,
      noise: afterR.noise,
      driftLevel: classifyDrift(afterOffsetR),
      jitterLevel: classifyJitter(afterR.noise),
      deadzone: state.profile.right.deadzone,
      outer: state.profile.right.outer
    };

    let summary;
    let changeText;
    let changeSub;
    let changeClass = 'good';
    const reduction = beforeAvg > 0.0005 ? (beforeAvg - afterAvg) / beforeAvg : 0;

    if (beforeAvg < 0.006 && afterAvg < 0.006) {
      summary = 'Both sticks were already centered. The routine refreshed their noise reading and software calibration.';
      changeText = 'Centered';
      changeSub = 'baseline was already tiny';
      changeClass = 'good';
    } else if (reduction >= 0.12) {
      const pct = Math.round(reduction * 100);
      summary = 'Resting drift dropped ' + pct + '% after the vibration routine. Center bias and a fresh radial deadzone were applied in software as well.';
      changeText = '−' + pct + '%';
      changeSub = 'less resting drift';
      changeClass = 'good';
    } else if (reduction > -0.12) {
      summary = 'Resting drift stayed about the same. Vibration did not change the mechanics much, so center bias correction and a fresh deadzone now handle it in software.';
      changeText = '≈ 0%';
      changeSub = 'little mechanical change';
      changeClass = 'flat';
    } else {
      const pct = Math.round(-reduction * 100);
      summary = 'Resting drift came back ' + pct + '% higher after the routine. Let the controller rest, re-run once, or rely on the fresh software calibration that was just applied.';
      changeText = '+' + pct + '%';
      changeSub = 'more resting drift';
      changeClass = 'flat';
    }

    drift.result = {
      beforeAvg,
      afterAvg,
      summary,
      changeText,
      changeSub,
      changeClass,
      warnings,
      left: infoL,
      right: infoR,
      old
    };

    persistProfile(false);
    refreshProfileUI();

    const resultEl = $('#driftResult');
    if (resultEl) {
      resultEl.innerHTML = '' +
        '<div class="result-head">' +
          '<div>' +
            '<span class="eyebrow"><span class="eyebrow-dot lime"></span> Routine complete</span>' +
            '<h3>Drift Eraser complete</h3>' +
            '<p>' + escapeHtml(summary) + '</p>' +
          '</div>' +
          '<div class="at-done-actions">' +
            '<button class="btn btn-ghost btn-sm" type="button" data-drift-action="again">Run again</button>' +
            '<button class="btn btn-primary btn-sm" type="button" data-drift-action="optimizer">Open Optimizer</button>' +
          '</div>' +
        '</div>' +
        '<div class="result-metrics">' +
          '<div><span>Before</span><strong>' + fmtPct(beforeAvg, 2) + '</strong><small>avg. resting drift radius</small></div>' +
          '<div><span>After</span><strong>' + fmtPct(afterAvg, 2) + '</strong><small>avg. resting drift radius</small></div>' +
          '<div><span>Mechanical change</span><strong class="' + changeClass + '">' + changeText + '</strong><small>' + changeSub + '</small></div>' +
        '</div>' +
        '<div class="at-result-grid">' +
          driftResultCard('L3 · Left stick', infoL, old.left) +
          driftResultCard('R3 · Right stick', infoR, old.right) +
        '</div>' +
        (warnings.length
          ? '<div class="at-note"><strong>Heads-up:</strong> ' + warnings.map(escapeHtml).join(' ') + '</div>'
          : '<div class="at-note ok">Software calibration applied and saved: center bias corrected and fresh radial deadzones are live in the Optimizer.</div>');
    }
    showDriftView('result');
    toast('Drift Eraser complete — software calibration applied.');
  }

  /* ------------------------------------------------------------------------
     Input Lab UI
     ------------------------------------------------------------------------ */

  let buttonTiles = [];
  let buttonGridCount = 0;

  function buildButtonGrid(count) {
    count = clamp(count, 17, 20);
    if (buttonGridCount === count) return;
    buttonGridCount = count;
    buttonTiles = [];
    const grid = $('#buttonGrid');
    if (!grid) return;
    grid.innerHTML = '';
    for (let i = 0; i < count; i++) {
      const tile = document.createElement('div');
      tile.className = 'btn-tile' + (i === 6 || i === 7 ? ' is-analog' : '');
      const idx = document.createElement('span');
      idx.className = 'btn-index';
      idx.textContent = String(i);
      const label = document.createElement('span');
      label.className = 'btn-label';
      label.textContent = BUTTON_LABELS[i] || 'Button ' + i;
      const fill = document.createElement('i');
      fill.className = 'btn-fill';
      tile.appendChild(idx);
      tile.appendChild(label);
      tile.appendChild(fill);
      grid.appendChild(tile);
      buttonTiles.push({ el: tile, fill, analog: i === 6 || i === 7, lastFill: -1 });
    }
  }

  function updateLabLive(gp) {
    const latest = state.latest && state.latest.connected ? state.latest : null;

    if (!latest) {
      setText($('#labLeftXY'), '0.000 / 0.000');
      setText($('#labRightXY'), '0.000 / 0.000');
      setText($('#labLeftState'), 'Idle');
      setText($('#labRightState'), 'Idle');
      const lsEl = $('#labLeftState');
      const rsEl = $('#labRightState');
      if (lsEl) lsEl.className = 'stick-state';
      if (rsEl) rsEl.className = 'stick-state';
      setText($('#labL2'), '0.00');
      setText($('#labR2'), '0.00');
      const l2f = $('#labL2Fill');
      const r2f = $('#labR2Fill');
      if (l2f) l2f.style.width = '0%';
      if (r2f) r2f.style.width = '0%';
    } else {
      const raw = latest.raw;
      setText($('#labLeftXY'), signedZero(raw.left.x) + ' / ' + signedZero(raw.left.y));
      setText($('#labRightXY'), signedZero(raw.right.x) + ' / ' + signedZero(raw.right.y));

      const setStickBadge = (el, side, mag) => {
        if (!el) return;
        const channel = driftMonitor[side];
        let text = 'Rest';
        let cls = 'stick-state';
        if (channel.status === 'detected' && channel.result) {
          text = channel.result.kind === 'jitter' ? 'Jitter' : 'Drift';
          cls += ' is-drift';
        } else if (mag > 0.08 || channel.status === 'moving') {
          text = 'Active';
          cls += ' is-live';
        } else if (channel.status === 'clear' && channel.result) {
          text = 'Clear';
        } else if (channel.status === 'collecting') {
          text = 'Scanning';
        }
        setText(el, text);
        if (el.className !== cls) el.className = cls;
      };
      setStickBadge($('#labLeftState'), 'left', Math.hypot(raw.left.x, raw.left.y));
      setStickBadge($('#labRightState'), 'right', Math.hypot(raw.right.x, raw.right.y));

      setText($('#labL2'), raw.l2.toFixed(2));
      setText($('#labR2'), raw.r2.toFixed(2));
      const l2f = $('#labL2Fill');
      const r2f = $('#labR2Fill');
      if (l2f) l2f.style.width = (raw.l2 * 100).toFixed(1) + '%';
      if (r2f) r2f.style.width = (raw.r2 * 100).toFixed(1) + '%';
    }

    const buttons = gp && gp.buttons ? gp.buttons : [];
    for (let i = 0; i < buttonTiles.length; i++) {
      const tile = buttonTiles[i];
      const b = buttons[i];
      const available = !!b;
      const pressed = !!b && (b.pressed || (Number.isFinite(b.value) && b.value > 0.08));
      tile.el.classList.toggle('is-pressed', pressed);
      tile.el.classList.toggle('is-unavailable', !!gp && !available);
      if (tile.analog) {
        const v = available ? (Number.isFinite(b.value) ? clamp(b.value, 0, 1) : (b.pressed ? 1 : 0)) : 0;
        const pct = Math.round(v * 100);
        if (tile.lastFill !== pct) {
          tile.fill.style.width = pct + '%';
          tile.lastFill = pct;
        }
      }
    }
  }

  function updateLabUI(now, gp, metrics) {
    if (!gp) {
      setText($('#labPoll'), '—');
      setText($('#labInterval'), '—');
      setText($('#labAge50'), '—');
      setText($('#labJitter'), '—');
      setText($('#labMapping'), '—');
      setText($('#labTimestamp'), '—');
    } else {
      setText($('#labPoll'), metrics.pollHz != null ? fmtHz(metrics.pollHz) + ' Hz' : '—');
      setText($('#labInterval'), metrics.reportMs != null ? metrics.reportMs.toFixed(2) + ' ms' : '—');
      setText($('#labAge50'), metrics.ageP50 != null ? metrics.ageP50.toFixed(1) + ' / ' + metrics.ageP95.toFixed(1) + ' ms' : '—');
      setText($('#labJitter'), metrics.jitter != null ? metrics.jitter.toFixed(2) + ' ms' : '—');
      setText($('#labMapping'), gp.mapping === 'standard' ? 'standard' : (gp.mapping || 'non-standard'));
      setText($('#labTimestamp'), metrics.hasTimestamp ? 'hardware' : 'unavailable');
    }
    setText($('#labFps'), metrics.fps != null ? metrics.fps + ' fps' : '—');
    setText($('#labSlow'), metrics.slow + (metrics.slow === 1 ? ' frame' : ' frames'));
  }

  /* ------------------------------------------------------------------------
     Live UI updates
     ------------------------------------------------------------------------ */

  function optimizerStickBadge(shape) {
    if (!shape) return { text: 'Idle', cls: 'stick-state' };
    if (shape.active) return { text: 'Active', cls: 'stick-state is-live' };
    if (shape.rawMag > 0.015) return { text: 'Drift held', cls: 'stick-state is-drift' };
    return { text: 'Centered', cls: 'stick-state' };
  }

  function updateOptimizerReadouts() {
    const latest = state.latest && state.latest.connected ? state.latest : null;
    const pill = $('#livePill');
    if (pill) pill.classList.toggle('is-idle', !latest);

    const lState = optimizerStickBadge(latest ? latest.left : null);
    const rState = optimizerStickBadge(latest ? latest.right : null);
    const lEl = $('#optLeftState');
    const rEl = $('#optRightState');
    setText(lEl, lState.text);
    setText(rEl, rState.text);
    if (lEl && lEl.className !== lState.cls) lEl.className = lState.cls;
    if (rEl && rEl.className !== rState.cls) rEl.className = rState.cls;

    if (!latest) {
      setText($('#optLeftRaw'), '0.000 / 0.000');
      setText($('#optLeftTuned'), '0.000 / 0.000');
      setText($('#optRightRaw'), '0.000 / 0.000');
      setText($('#optRightTuned'), '0.000 / 0.000');
      return;
    }
    setText($('#optLeftRaw'), signedZero(latest.left.relX) + ' / ' + signedZero(latest.left.relY));
    setText($('#optLeftTuned'), signedZero(latest.left.x) + ' / ' + signedZero(latest.left.y));
    setText($('#optRightRaw'), signedZero(latest.right.relX) + ' / ' + signedZero(latest.right.relY));
    setText($('#optRightTuned'), signedZero(latest.right.x) + ' / ' + signedZero(latest.right.y));
  }

  function updateTelemetryUI(now, gp, metrics) {
    const pollEl = $('#telPoll');
    const pollSub = $('#telPollSub');
    const ageEl = $('#telAge');
    const ageSub = $('#telAgeSub');
    const jitterEl = $('#telJitter');
    const jitterSub = $('#telJitterSub');
    const fpsEl = $('#telFps');
    const fpsSub = $('#telFpsSub');

    const pollCard = pollEl ? pollEl.parentElement : null;
    const ageCard = ageEl ? ageEl.parentElement : null;
    const jitterCard = jitterEl ? jitterEl.parentElement : null;
    const fpsCard = fpsEl ? fpsEl.parentElement : null;
    const setTone = (el, tone) => {
      if (!el) return;
      el.classList.remove('is-good', 'is-warn', 'is-bad');
      if (tone) el.classList.add(tone);
    };

    setText($('#optLoopTag'), metrics.fps != null ? 'Loop ' + metrics.fps + ' fps' : 'Loop —');

    if (!gp) {
      setText(pollEl, '—');
      setText(pollSub, 'Waiting for reports');
      setText(ageEl, '—');
      setText(ageSub, 'Data age at frame read');
      setText(jitterEl, '—');
      setText(jitterSub, 'Lower is steadier');
      setText(fpsEl, metrics.fps != null ? String(metrics.fps) : '—');
      setText(fpsSub, 'requestAnimationFrame, unthrottled');
      setTone(pollCard, null);
      setTone(ageCard, null);
      setTone(jitterCard, null);
      setTone(fpsCard, null);
      return;
    }

    if (metrics.pollHz != null) {
      setText(pollEl, fmtHz(metrics.pollHz));
      setText(pollSub, 'Report interval ' + metrics.reportMs.toFixed(2) + ' ms');
      setTone(pollCard, metrics.pollHz >= 120 ? 'is-good' : null);
    } else {
      setText(pollEl, '—');
      setText(pollSub, metrics.hasTimestamp ? 'Waiting for fresh timestamps' : 'No hardware timestamp');
      setTone(pollCard, null);
    }

    if (metrics.ageP50 != null) {
      setText(ageEl, metrics.ageP50.toFixed(1));
      let quality = 'high';
      let tone = 'is-bad';
      if (metrics.ageP50 <= 4) { quality = 'ultra-low'; tone = 'is-good'; }
      else if (metrics.ageP50 <= 10) { quality = 'low'; tone = null; }
      else if (metrics.ageP50 <= 17) { quality = 'frame-bound'; tone = null; }
      else if (metrics.ageP50 <= 30) { quality = 'moderate'; tone = 'is-warn'; }
      setText(ageSub, 'p95 ' + metrics.ageP95.toFixed(1) + ' ms · ' + quality);
      setTone(ageCard, tone);
    } else {
      setText(ageEl, '—');
      setText(ageSub, 'Waiting for fresh reports');
      setTone(ageCard, null);
    }

    if (metrics.jitter != null) {
      setText(jitterEl, metrics.jitter.toFixed(2));
      setText(jitterSub, metrics.intervalSamples + ' intervals in 2 s window');
      let tone = null;
      if (metrics.jitter <= 0.5) tone = 'is-good';
      else if (metrics.jitter > 5) tone = 'is-bad';
      else if (metrics.jitter > 2) tone = 'is-warn';
      setTone(jitterCard, tone);
    } else {
      setText(jitterEl, '—');
      setText(jitterSub, 'Need more reports');
      setTone(jitterCard, null);
    }

    if (metrics.fps != null) {
      setText(fpsEl, String(metrics.fps));
      setText(fpsSub, 'requestAnimationFrame, unthrottled');
    } else {
      setText(fpsEl, '—');
      setText(fpsSub, 'Loop paused or hidden');
    }
    setTone(fpsCard, null);
  }

  /* ------------------------------------------------------------------------
     Controller connector
     ------------------------------------------------------------------------ */

  function detectPlatform() {
    const ua = navigator.userAgent || '';
    const touchMac = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    if (/iPad|iPhone|iPod/i.test(ua) || touchMac) return 'ios';
    if (/Android/i.test(ua)) return 'android';
    return 'desktop';
  }

  const CONNECTOR_PLATFORMS = {
    ios: {
      tab: 'iPhone / iPad',
      note: 'Bluetooth is the usual route on iPhone and iPad. Some iOS browsers do not expose rumble, so Drift Eraser may run its guided sweep without vibration.'
    },
    desktop: {
      tab: 'PC / Mac',
      note: 'Chrome or Edge on a computer gives the most complete Gamepad API support, including rumble. Wired USB-C or a 2.4 GHz dongle gives the steadiest timing.'
    },
    android: {
      tab: 'Android',
      note: 'Chrome on Android works best. USB-C OTG is also an option on most phones and usually gives lower, steadier latency than Bluetooth.'
    }
  };

  const GAMEPAD_GLYPH = '<svg viewBox="0 0 32 32" fill="none" aria-hidden="true">' +
    '<path d="M9.5 10.5h13a6 6 0 0 1 5.8 7.5l-1.1 4.4a3.3 3.3 0 0 1-5.8 1.2L19.2 21h-6.4l-2.2 2.6a3.3 3.3 0 0 1-5.8-1.2l-1.1-4.4a6 6 0 0 1 5.8-7.5Z" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round"/>' +
    '<path d="M11 14.8v4.4M8.8 17h4.4" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>' +
    '<circle cx="21" cy="15.6" r="1.3" fill="currentColor"/><circle cx="23.6" cy="18.2" r="1.3" fill="currentColor"/></svg>';

  const CHECK_GLYPH = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m4.5 12.5 5 5 10-11" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const connector = {
    open: false,
    platform: detectPlatform(),
    lastKey: '',
    lastFocus: null,
    pollTimer: 0
  };

  function connectorSteps(platform) {
    if (platform === 'ios') {
      return [
        '<strong>Already paired? Just wake it.</strong> Press the <kbd>PS</kbd> button once. If it is connected in <strong>Settings → Bluetooth</strong>, this page connects to it automatically — no need to pair again.',
        '<strong>Pairing for the first time?</strong> Hold <kbd>PS</kbd> + <kbd>Create</kbd> for about 5 seconds, until the light bar double-flashes blue. Then open <strong>Settings → Bluetooth</strong> and tap <strong>DualSense Wireless Controller</strong> (or <strong>DUALSHOCK 4</strong>).',
        '<strong>Come back and press the <kbd>PS</kbd> button once.</strong> Keep this screen open. Detection is automatic and takes over the moment the controller appears.'
      ];
    }
    if (platform === 'android') {
      return [
        '<strong>Already paired? Just wake it.</strong> Press the <kbd>PS</kbd> button once. If Android Bluetooth already knows the controller, this page connects to it automatically — no need to pair again.',
        '<strong>Pairing for the first time?</strong> Hold <kbd>PS</kbd> + <kbd>Create</kbd> for about 5 seconds, until the light bar double-flashes blue. Open <strong>Settings → Bluetooth</strong> and tap <strong>DualSense Wireless Controller</strong> (or <strong>DUALSHOCK 4</strong>).',
        '<strong>Return here and press the <kbd>PS</kbd> button once.</strong> Keep this screen open. Detection is automatic.'
      ];
    }
    return [
      '<strong>Wired is fastest.</strong> Plug in with USB-C and press the <kbd>PS</kbd> button — no pairing needed. This is the lowest-latency option.',
      '<strong>Already paired over Bluetooth? Just press the <kbd>PS</kbd> button once.</strong> This page detects it automatically. Pairing fresh? Hold <kbd>PS</kbd> + <kbd>Create</kbd> for about 5 seconds until the light bar double-flashes blue, then pair it in your computer Bluetooth settings.',
      '<strong>Wake it here.</strong> Keep this screen open and press the <kbd>PS</kbd> button if you have not already. Detection is automatic.'
    ];
  }

  function connectorTroubleHtml() {
    return '<details class="connector-trouble">' +
      '<summary>Still not showing up?</summary>' +
      '<div class="connector-trouble-body">' +
        '<p><strong>It may still be connected elsewhere.</strong> If the controller is linked to a PS5 or another device, unplug that device or turn its Bluetooth off so the controller can connect here.</p>' +
        '<p><strong>Already paired but not showing?</strong> Press the <kbd>PS</kbd> button once to wake the controller. If the in-app browser still sees nothing, open this page in Safari on iPhone or iPad, or Chrome or Edge on a computer.</p>' +
        '<p><strong>Reset pairing and retry.</strong> Hold <kbd>PS</kbd> + <kbd>Create</kbd> for about 10 seconds until the light bar flashes, then pair again in Bluetooth settings.</p>' +
        '<p><strong>Browser support.</strong> This page uses the browser Gamepad API. Rumble and raw timing are strongest in Chromium browsers; on iPhone and iPad, rumble may not be available.</p>' +
      '</div>' +
    '</details>';
  }

  function connectorIdleHtml() {
    const platform = connector.platform;
    const platformTabs = Object.keys(CONNECTOR_PLATFORMS).map((key) =>
      '<button class="connector-tab' + (key === platform ? ' is-active' : '') + '" type="button" data-connector-platform="' + key +
      '" aria-pressed="' + (key === platform ? 'true' : 'false') + '">' + CONNECTOR_PLATFORMS[key].tab + '</button>'
    ).join('');
    const steps = connectorSteps(platform).map((step, index) =>
      '<li class="connector-step"><span>' + (index + 1) + '</span><p>' + step + '</p></li>'
    ).join('');
    const quickTip = (platform === 'ios' || platform === 'android')
      ? '<strong>Already connected to your phone by Bluetooth?</strong> Just press the PS button once and stay on this screen. It connects here automatically.'
      : '<strong>Already connected by USB or Bluetooth?</strong> Just press the PS button once and stay on this screen. It connects here automatically.';

    return '<div class="connector connector-anim">' +
      '<div class="connector-head">' +
        '<span class="eyebrow"><span class="eyebrow-dot"></span> Controller connector</span>' +
        '<h2 id="connectorTitle">Connect your PlayStation controller</h2>' +
        '<p>For DualSense and DualShock 4. Already paired with this device? ZeroDelay picks it up as soon as you wake it — no re-pairing needed.</p>' +
      '</div>' +
      '<div class="connector-quick"><span class="quick-dot"></span><span>' + quickTip + '</span></div>' +
      '<div class="connector-controls">' +
        '<div class="connector-control-group">' +
          '<span class="connector-control-label">Your device</span>' +
          '<div class="connector-tabs" role="group" aria-label="Device type">' + platformTabs + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="connector-body-grid">' +
        '<div class="connector-visual">' +
          '<div class="connector-orbit">' +
            '<span class="connector-ring r1"></span><span class="connector-ring r2"></span><span class="connector-ring r3"></span>' +
            '<div class="connector-glyph">' + GAMEPAD_GLYPH + '</div>' +
          '</div>' +
          '<div class="connector-meta">' +
            '<span class="connector-visual-label">Listening for a PlayStation controller</span>' +
            '<span class="connector-visual-sub">Searching now</span>' +
          '</div>' +
        '</div>' +
        '<ol class="connector-steps">' + steps + '</ol>' +
      '</div>' +
      '<div class="connector-foot">' +
        '<div class="connector-listen"><span class="status-dot"></span><span><strong>Listening right now.</strong> Press the PS button once. A controller already paired to this device is picked up automatically.</span></div>' +
        '<div class="connector-foot-actions"><button class="btn btn-quiet btn-sm" type="button" data-connector-action="close">Close</button></div>' +
      '</div>' +
      '<p class="connector-hint">' + escapeHtml(CONNECTOR_PLATFORMS[platform].note) + '</p>' +
      connectorTroubleHtml() +
    '</div>';
  }

  function connectorSuccessHtml(pad) {
    const desc = describeGamepad(pad);
    const hasRumble = vibrationCapability(pad);
    const pills =
      '<span class="info-pill is-on">' + escapeHtml(desc.family) + '</span>' +
      '<span class="info-pill">' + (pad.mapping === 'standard' ? 'Standard mapping' : 'Raw mapping') + '</span>' +
      '<span class="info-pill ' + (hasRumble ? 'is-on' : 'is-off') + '">' + (hasRumble ? 'Rumble ready' : 'Rumble not exposed') + '</span>' +
      '<span class="info-pill">0 ms added</span>';

    let pick = '';
    if (state.pads.length > 1) {
      pick = '<div class="connector-pick">' +
        '<span class="connector-control-label">Active controller</span>' +
        '<div class="connector-pick-row">' + state.pads.map((p) => {
          const d = describeGamepad(p);
          const active = p.index === state.activeIndex;
          return '<button class="pick-chip' + (active ? ' is-active' : '') + '" type="button" data-connector-pick="' + p.index +
            '" aria-pressed="' + (active ? 'true' : 'false') + '"><span class="status-dot"></span>' + escapeHtml(d.model) + ' · #' + (p.index + 1) + '</button>';
        }).join('') + '</div>' +
      '</div>';
    }

    let hint;
    if (!hasRumble) {
      hint = 'This browser or connection is not exposing rumble. Drift Eraser will still run the guided sweep and software calibration.';
    } else if (connector.platform === 'ios' || connector.platform === 'android') {
      hint = 'Rumble support on phones varies by browser and connection.';
    } else {
      hint = 'Rumble is ready. Use the Drift Eraser to vibrate the sticks and tune out drift.';
    }

    return '<div class="connector-success connector-anim">' +
      '<div class="success-mark">' + CHECK_GLYPH + '</div>' +
      '<div class="connector-head">' +
        '<span class="eyebrow"><span class="eyebrow-dot lime"></span> Controller connected</span>' +
        '<h2 id="connectorTitle">' + escapeHtml(desc.model) + ' is ready</h2>' +
        '<p>' + escapeHtml(desc.family) + ' is live. ZeroDelay reads raw input every frame with zero smoothing.</p>' +
      '</div>' +
      '<div class="success-pills">' + pills + '</div>' +
      pick +
      '<div class="connector-actions-row">' +
        '<button class="btn btn-primary" type="button" data-connector-action="autotune">Auto-Tune this controller</button>' +
        '<button class="btn btn-ghost" type="button" data-connector-action="drift">Open Drift Eraser</button>' +
        '<button class="btn btn-quiet" type="button" data-connector-action="close">Done</button>' +
      '</div>' +
      '<div class="connector-foot">' +
        '<div class="connector-listen is-found"><span class="status-dot"></span><span><strong>Connected and detecting input.</strong> Tap the controller badge any time for these options.</span></div>' +
      '</div>' +
      '<p class="connector-hint">' + escapeHtml(hint) + '</p>' +
      connectorTroubleHtml() +
    '</div>';
  }

  function renderConnector() {
    if (!connector.open) return;
    const body = $('#connectorBody');
    if (!body) return;
    const pad = getActivePad();
    const key = pad
      ? 'ok|' + state.padSignature + '|' + (vibrationBroken ? '1' : '0')
      : 'idle|' + connector.platform;
    if (key === connector.lastKey) return;
    connector.lastKey = key;
    body.innerHTML = pad ? connectorSuccessHtml(pad) : connectorIdleHtml();
  }

  function updateConnectorButton(pad) {
    const btn = $('#connBadge');
    const text = $('#connText');
    if (!btn || !text) return;
    const compact = window.matchMedia && window.matchMedia('(max-width: 720px)').matches;
    let label;
    if (pad) {
      const desc = describeGamepad(pad);
      label = compact ? desc.family + ' ready' : desc.family + ' connected';
    } else {
      label = compact ? 'Connect' : 'Connect controller';
    }
    setText(text, label);
    btn.title = pad ? 'Controller connected — tap for options' : 'Connect a controller';
  }

  function openConnector() {
    if (connector.open) return;
    connector.open = true;
    connector.lastKey = '';
    connector.lastFocus = document.activeElement && typeof document.activeElement.focus === 'function'
      ? document.activeElement : null;
    const modal = $('#connectModal');
    if (modal) modal.hidden = false;
    document.body.classList.add('modal-open');
    state.lastPadScan = 0;
    scanGamepads(true);
    renderConnector();
    const closeBtn = $('#connectorClose');
    if (closeBtn) closeBtn.focus({ preventScroll: true });
    window.clearInterval(connector.pollTimer);
    connector.pollTimer = window.setInterval(() => {
      if (!connector.open) return;
      state.lastPadScan = 0;
      scanGamepads(true);
    }, 200);
  }

  function closeConnector() {
    if (!connector.open) return;
    connector.open = false;
    window.clearInterval(connector.pollTimer);
    connector.pollTimer = 0;
    const modal = $('#connectModal');
    if (modal) modal.hidden = true;
    document.body.classList.remove('modal-open');
    const target = connector.lastFocus;
    connector.lastFocus = null;
    if (target && document.contains(target) && typeof target.focus === 'function') {
      target.focus({ preventScroll: true });
    }
  }

  function selectController(index) {
    if (!Number.isFinite(index)) return;
    state.activeIndex = index;
    state.activePadKey = '';
    state.lastPadScan = 0;
    vibrationBroken = false;
    telemetryReset();
    clearTrails();
    state.latest = null;
    scanGamepads(true);
    state.lastUiAt = 0;
  }

  function handleConnectorAction(action) {
    if (action === 'close') {
      closeConnector();
    } else if (action === 'autotune') {
      closeConnector();
      if (state.tab !== 'optimizer') switchTab('optimizer');
      startAutoTune();
    } else if (action === 'drift') {
      closeConnector();
      if (state.tab !== 'drift') switchTab('drift');
    }
  }

  /* ------------------------------------------------------------------------
     Navigation
     ------------------------------------------------------------------------ */

  const PAGE_META = {
    optimizer: { title: 'Optimizer', sub: 'Tune deadzones, response and input latency.' },
    drift: { title: 'Drift Eraser', sub: 'Vibration-assisted stick reset and software drift correction.' },
    lab: { title: 'Input Lab', sub: 'Raw buttons, sticks, triggers and timing diagnostics.' },
    guide: { title: 'Apply & Guide', sub: 'Take your calibrated settings into PS5 and PC games.' }
  };

  function switchTab(tab) {
    if (!PAGE_META[tab] || tab === state.tab) return;

    if (drift.active) {
      stopDriftRoutine(true);
      toast('Drift Eraser stopped when you switched tabs.');
    }
    if (autoTune.active) {
      cancelAutoTune(true, '');
      toast('Auto-Tune cancelled when you switched tabs.');
    }

    state.tab = tab;
    $$('.view').forEach((view) => view.classList.toggle('is-active', view.id === 'view-' + tab));
    $$('.nav-btn[data-tab]').forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });

    setText($('#pageTitle'), PAGE_META[tab].title);
    setText($('#pageSub'), PAGE_META[tab].sub);
    window.scrollTo({ top: 0, behavior: 'auto' });

    if (tab === 'optimizer') {
      refreshProfileUI();
      renderAutoTune();
    } else if (tab === 'guide') {
      updateGuideContent();
    } else if (tab === 'drift') {
      refreshVibrationSupport(getActivePad());
    }
    state.lastUiAt = 0;
  }

  /* ------------------------------------------------------------------------
     Main loop
     ------------------------------------------------------------------------ */

  function processInput(now, gp) {
    const raw = readRaw(gp);
    const left = shapeStick(raw.left.x, raw.left.y, state.profile.left);
    const right = shapeStick(raw.right.x, raw.right.y, state.profile.right);
    const l2 = shapeTrigger(raw.l2, state.profile.triggers);
    const r2 = shapeTrigger(raw.r2, state.profile.triggers);

    state.latest = {
      connected: true,
      at: now,
      raw,
      left,
      right,
      triggers: { l2, r2 }
    };

    pushTrail(trails.optLeft, left.relX, left.relY);
    pushTrail(trails.optRight, right.relX, right.relY);
    pushTrail(trails.labLeft, raw.left.x, raw.left.y);
    pushTrail(trails.labRight, raw.right.x, raw.right.y);
  }

  function clearLatest() {
    state.latest = {
      connected: false,
      at: performance.now(),
      raw: { left: { x: 0, y: 0 }, right: { x: 0, y: 0 }, l2: 0, r2: 0 },
      left: { x: 0, y: 0, mag: 0, rawMag: 0, relX: 0, relY: 0, active: false },
      right: { x: 0, y: 0, mag: 0, rawMag: 0, relX: 0, relY: 0, active: false },
      triggers: { l2: 0, r2: 0 }
    };
  }

  function frame(now) {
    scanGamepads(false);
    recordFrame(now);
    const gp = getActivePad();

    if (gp) {
      sampleTelemetry(now, gp);
      processInput(now, gp);
      updateDriftMonitor(now, gp);
    } else {
      if (state.latest == null || state.latest.connected) {
        clearLatest();
        resetDriftMonitor();
      }
      if (autoTune.active) cancelAutoTune(false, 'Controller disconnected. Auto-Tune cancelled.');
      if (drift.active) stopDriftRoutine(false, 'Controller disconnected. Drift Eraser stopped.');
    }

    if (state.tab === 'lab') updateLabLive(gp);

    if (now - state.lastUiAt >= 100) {
      state.lastUiAt = now;
      const metrics = computeMetrics(now);
      updateTelemetryUI(now, gp, metrics);
      updateOptimizerReadouts();
      updateDriftMonitorUI(gp);
      if (state.tab === 'lab') updateLabUI(now, gp, metrics);
      refreshVibrationSupport(gp);
    }

    if (autoTune.active) tickAutoTune(now, gp);
    if (drift.active) tickDrift(now, gp);

    drawVisible(now);
    window.requestAnimationFrame(frame);
  }

  /* ------------------------------------------------------------------------
     Event wiring
     ------------------------------------------------------------------------ */

  function bindEvents() {
    $$('.nav-btn[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $('#heroAutoBtn').addEventListener('click', () => {
      if (state.tab !== 'optimizer') switchTab('optimizer');
      startAutoTune();
    });
    $('#heroDriftBtn').addEventListener('click', () => switchTab('drift'));

    $('#driftAlertBtn').addEventListener('click', (e) => {
      const action = e.currentTarget.dataset.driftAlertAction;
      switchTab(action === 'optimizer' ? 'optimizer' : 'drift');
    });

    $('#connBadge').addEventListener('click', openConnector);
    $('#sideStatus').addEventListener('click', openConnector);
    $('#labConnectBtn').addEventListener('click', openConnector);
    $('#connectorClose').addEventListener('click', closeConnector);

    $('#connectModal').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) {
        closeConnector();
        return;
      }
      const platformBtn = e.target.closest('[data-connector-platform]');
      if (platformBtn) {
        const next = platformBtn.dataset.connectorPlatform;
        if (CONNECTOR_PLATFORMS[next] && next !== connector.platform) {
          connector.platform = next;
          connector.lastKey = '';
          renderConnector();
          const tab = document.querySelector('[data-connector-platform="' + next + '"]');
          if (tab) tab.focus({ preventScroll: true });
        }
        return;
      }
      const pickBtn = e.target.closest('[data-connector-pick]');
      if (pickBtn) {
        const index = Number(pickBtn.dataset.connectorPick);
        if (Number.isFinite(index)) selectController(index);
        return;
      }
      const actionBtn = e.target.closest('[data-connector-action]');
      if (actionBtn) handleConnectorAction(actionBtn.dataset.connectorAction);
    });

    $('#presetChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-preset]');
      if (btn) applyPreset(btn.dataset.preset);
    });

    document.addEventListener('input', (e) => {
      const target = e.target;
      if (target && target.matches && target.matches('input[data-bind]')) {
        handleProfileInput(target);
      }
    });

    $('#stickTuners').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action="clear-bias"]');
      if (!btn) return;
      const side = btn.dataset.side;
      if (side !== 'left' && side !== 'right') return;
      state.profile[side].biasX = 0;
      state.profile[side].biasY = 0;
      persistProfile(false);
      refreshProfileUI();
      toast((side === 'left' ? 'Left' : 'Right') + ' center bias cleared.');
    });

    $('#saveProfileBtn').addEventListener('click', () => {
      if (persistProfile(true)) toast('Profile saved on this device.');
    });

    $('#resetProfileBtn').addEventListener('click', () => {
      state.profile = makeDefaultProfile();
      persistProfile(false);
      if (autoTune.phase === 'done') {
        autoTune.phase = 'idle';
        autoTune.result = null;
        renderAutoTune();
      }
      refreshProfileUI();
      toast('Profile reset to Balanced defaults.');
    });

    $('#exportProfileBtn').addEventListener('click', exportProfile);

    $('#copySettingsBtn').addEventListener('click', () => {
      copyText(guideSummaryText()).then((ok) => {
        toast(ok ? 'Settings copied to clipboard.' : 'Copy was blocked — select the summary text manually.');
      });
    });

    $('#autoTunePanel').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-at]');
      if (!btn) return;
      const action = btn.dataset.at;
      if (action === 'start' || action === 'restart') startAutoTune();
      else if (action === 'cancel') cancelAutoTune(false);
      else if (action === 'drift') switchTab('drift');
    });

    $('#driftStartBtn').addEventListener('click', startDriftRoutine);
    $('#driftStopBtn').addEventListener('click', () => stopDriftRoutine(false));

    $('#driftResult').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-drift-action]');
      if (!btn) return;
      if (btn.dataset.driftAction === 'again') startDriftRoutine();
      else if (btn.dataset.driftAction === 'optimizer') switchTab('optimizer');
    });

    $('#resetStatsBtn').addEventListener('click', () => {
      const gp = getActivePad();
      telemetryReset();
      clearTrails();
      state.lastUiAt = 0;
      toast('Timing stats reset.');
      if (gp) refreshVibrationSupport(gp);
    });

    $('#rumbleTestBtn').addEventListener('click', () => {
      const gp = getActivePad();
      if (!gp) {
        openConnector();
        return;
      }
      if (!vibrationCapability(gp)) {
        toast('This browser or controller is not exposing rumble.');
        return;
      }
      const ok = playRumble(gp, 0.85, 0.85, 900);
      toast(ok ? 'Rumble sent for 0.9 s. Did you feel it?' : 'Rumble could not start on this connection.');
      refreshVibrationSupport(gp);
    });

    $('#controllerSelect').addEventListener('change', (e) => {
      const value = e.target.value;
      if (value === '') return;
      selectController(Number(value));
    });

    window.addEventListener('gamepadconnected', () => {
      state.lastPadScan = 0;
      scanGamepads(true);
      state.lastUiAt = 0;
    });

    window.addEventListener('gamepaddisconnected', () => {
      state.lastPadScan = 0;
      scanGamepads(true);
      state.lastUiAt = 0;
    });

    const wake = () => { state.lastPadScan = 0; };
    window.addEventListener('pointerdown', wake, { passive: true });
    window.addEventListener('keydown', wake);

    window.addEventListener('resize', () => {
      drawCurveChart();
      updateConnectorButton(getActivePad());
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && connector.open) closeConnector();
    });

    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        hiddenAt = performance.now();
        if (drift.active) stopRumble(getActivePad());
      } else {
        const now = performance.now();
        const gap = hiddenAt ? now - hiddenAt : 0;
        hiddenAt = 0;
        telemetryReset();
        state.lastPadScan = 0;
        if (autoTune.active) autoTune.phaseStart += gap;
        if (drift.active) {
          drift.phaseStart += gap;
          drift.nextVibeAt = 0;
          drift.lastPulseKey = '';
        }
        state.lastUiAt = 0;
      }
    });
  }

  function init() {
    buildTuners();
    buildPhaseList();
    buildButtonGrid(17);
    bindEvents();
    refreshProfileUI();
    renderAutoTune();
    showDriftView('idle');
    setText($('#profileStatus'), 'Changes save automatically on this device');

    // Reflect the saved profile before the first controller scan.
    scanGamepads(true);
    refreshVibrationSupport(getActivePad());
    drawCurveChart();
    clearLatest();
    window.requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
