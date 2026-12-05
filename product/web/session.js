/* Nimbus session page: connects noVNC's client library directly (no stock UI)
   and drives it with our own touch layer (touch.js), dock and sheets. */
import RFB from '/novnc/core/rfb.js';

const LAB = window.LAB || {};
const NT = window.NimbusTouch;
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ storage + api
const load = (k, d) => { try { const v = localStorage.getItem('nimbus.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } };
const save = (k, v) => { try { localStorage.setItem('nimbus.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } };
const tok = LAB.token ? '?token=' + encodeURIComponent(LAB.token) : '';
function api(path, opts) {
  opts = opts || {};
  const h = Object.assign({}, LAB.token ? { 'X-Lab-Token': LAB.token } : {}, opts.headers || {});
  return fetch((LAB.api || '/api') + path, Object.assign({ cache: 'no-store' }, opts, { headers: h })).then((r) => {
    if (!r.ok) { return r.text().then((t) => { throw new Error(t || ('HTTP ' + r.status)); }); }
    return r.json();
  });
}
let toastTimer = 0;
function toast(msg, bad) {
  const t = $('toast');
  t.textContent = msg; t.className = 'toast show' + (bad ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, 2600);
}

// ------------------------------------------------------------------ settings
const PRESETS = { smooth: [3, 1], balanced: [5, 2], sharp: [8, 3] };
const cfg = { mode: load('mode', 'direct'), quality: load('quality', 'balanced'), speed: load('speed', 1),
  cursor: Object.assign({ style: 'arrow', color: '#6ee7b7', size: 1.2, always: false }, load('cursor', {})) };

// ------------------------------------------------------------------ connection
let rfb = null;
let tries = 0;
const screen = $('screen');
function veil(on, text) {
  $('veil').className = on ? '' : 'off';
  if (text) { $('veil-text').textContent = text; }
}
function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return proto + '//' + location.host + '/' + (LAB.wsPath || 'websockify') + tok;
}
function applyQuality() {
  if (!rfb) { return; }
  const p = PRESETS[cfg.quality] || PRESETS.balanced;
  rfb.qualityLevel = p[0];
  rfb.compressionLevel = p[1];
}
function connect() {
  veil(true, tries ? 'Reconnecting…' : 'Connecting…');
  let r;
  try { r = new RFB(screen, wsUrl(), { shared: true }); } catch (e) { schedule(); return; }
  rfb = r;
  r.scaleViewport = true;
  r.resizeSession = false;
  r.clipViewport = false;
  r.showDotCursor = false;
  applyQuality();
  r.addEventListener('connect', () => { tries = 0; veil(false); applyQuality(); r.focus(); });
  r.addEventListener('disconnect', () => { if (rfb === r) { rfb = null; } clearMods(); veil(true, 'Reconnecting…'); schedule(); });
  r.addEventListener('clipboard', (e) => { remoteClip = e.detail.text || ''; });
}
let remoteClip = '';
function schedule() {
  tries += 1;
  const wait = Math.min(400 * tries, 4000);
  setTimeout(async () => {
    if (tries >= 2 && LAB.id) {
      try { await api('/profiles/' + encodeURIComponent(LAB.id) + '/open', { method: 'POST' }); } catch (e) { /* retry anyway */ }
    }
    connect();
  }, wait);
}

// ------------------------------------------------------------------ geometry
function fb() {
  const d = rfb && rfb._display;
  return { w: (d && d.width) || 1, h: (d && d.height) || 1 };
}
function canvasRect() {
  const c = screen.querySelector('canvas');
  return c ? c.getBoundingClientRect() : { left: 0, top: 0, width: 1, height: 1 };
}
function toRemote(cx, cy) {
  const r = canvasRect(); const s = fb();
  const x = Math.round((cx - r.left) * s.w / Math.max(r.width, 1));
  const y = Math.round((cy - r.top) * s.h / Math.max(r.height, 1));
  return { x: Math.max(0, Math.min(s.w - 1, x)), y: Math.max(0, Math.min(s.h - 1, y)) };
}
function sendPtr(x, y, m) {
  if (!rfb || rfb._rfbConnectionState !== 'connected') { return; }
  RFB.messages.pointerEvent(rfb._sock, x, y, m);
  if (m & 1) { clickSeen = true; focusY = y; } else if (m === 0 && clickSeen) { clickSeen = false; releaseMods(); layoutKb(); }
  if (cfg.cursor.always && cfg.mode !== 'trackpad') { showCursor(x, y); }
}
let clickSeen = false;
let focusY = 0;   // remote y of the last press: where typing most likely happens

// ------------------------------------------------------------------ touch
const padEl = $('pad-cursor');
function showCursor(x, y) {
  const r = canvasRect(); const s = fb();
  padEl.style.transform = 'translate(' + (r.left + x * r.width / s.w) + 'px,' + (r.top + y * r.height / s.h) + 'px)';
}
function applyCursor() {
  const c = cfg.cursor;
  padEl.dataset.style = c.style;
  padEl.style.setProperty('--cc', c.color);
  padEl.style.setProperty('--cs', c.size);
  padEl.hidden = !(cfg.mode === 'trackpad' || c.always);
  document.querySelectorAll('#seg-cur button').forEach((b) => b.classList.toggle('on', b.dataset.v === c.style));
  document.querySelectorAll('#cur-colors .swatch').forEach((b) => b.classList.toggle('on', b.dataset.c === c.color));
}
const touch = NT.create({
  mode: () => cfg.mode,
  gain: () => cfg.speed,
  size: fb,
  scale: () => { const r = canvasRect(); return fb().w / Math.max(r.width, 1); },
  toRemote: toRemote,
  send: sendPtr,
  onCursor: showCursor,
  onLongPress: () => { if (navigator.vibrate) { navigator.vibrate(12); } }
});
const stage = $('stage');
function each(e, fn) { for (let i = 0; i < e.changedTouches.length; i++) { fn(e.changedTouches[i]); } }
const topt = { capture: true, passive: false };
stage.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); each(e, (t) => touch.start(t.identifier, t.clientX, t.clientY)); }, topt);
stage.addEventListener('touchmove', (e) => { e.preventDefault(); e.stopPropagation(); each(e, (t) => touch.move(t.identifier, t.clientX, t.clientY)); }, topt);
stage.addEventListener('touchend', (e) => { e.preventDefault(); e.stopPropagation(); each(e, (t) => touch.end(t.identifier)); }, topt);
stage.addEventListener('touchcancel', (e) => { e.preventDefault(); e.stopPropagation(); touch.cancel(); }, topt);

// ------------------------------------------------------------------ keys
const KS = { Ctrl: 0xffe3, Alt: 0xffe9, Shift: 0xffe1, Esc: 0xff1b, Tab: 0xff09, Enter: 0xff0d, Back: 0xff08, Del: 0xffff, Left: 0xff51, Up: 0xff52, Right: 0xff53, Down: 0xff54, Home: 0xff50, End: 0xff57, PgUp: 0xff55, PgDn: 0xff56 };
const KC = { Ctrl: 'ControlLeft', Alt: 'AltLeft', Shift: 'ShiftLeft', Esc: 'Escape', Tab: 'Tab', Enter: 'Enter', Back: 'Backspace', Del: 'Delete', Left: 'ArrowLeft', Up: 'ArrowUp', Right: 'ArrowRight', Down: 'ArrowDown', Home: 'Home', End: 'End', PgUp: 'PageUp', PgDn: 'PageDown' };
const armed = { Ctrl: false, Alt: false, Shift: false };
function ready() { return rfb && rfb._rfbConnectionState === 'connected'; }
function syncMods() {
  document.querySelectorAll('#c-mods .chip').forEach((b) => b.classList.toggle('on', !!armed[b.dataset.m]));
}
function toggleMod(n) {
  if (!ready()) { return; }
  armed[n] = !armed[n];
  rfb.sendKey(KS[n], KC[n], armed[n]);
  syncMods();
}
function releaseMods() {
  for (const n in armed) { if (armed[n]) { armed[n] = false; if (ready()) { rfb.sendKey(KS[n], KC[n], false); } } }
  syncMods();
}
function clearMods() { for (const n in armed) { armed[n] = false; } syncMods(); }
function key(name) { if (!ready()) { return; } rfb.sendKey(KS[name], KC[name]); releaseMods(); }
function combo(mod, keysym, code) {
  if (!ready()) { return; }
  const was = armed[mod];
  if (!was) { rfb.sendKey(KS[mod], KC[mod], true); }
  rfb.sendKey(keysym, code);
  if (!was) { rfb.sendKey(KS[mod], KC[mod], false); }
  releaseMods();
}
function sym(ch) { const cp = ch.codePointAt(0); return cp < 0x100 ? cp : 0x01000000 + cp; }
function typeText(s) {
  if (!ready()) { return; }
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp === 10) { rfb.sendKey(KS.Enter, KC.Enter); }
    else if (cp === 9) { rfb.sendKey(KS.Tab, KC.Tab); }
    else if (cp >= 32) { rfb.sendKey(sym(ch)); }
  }
  releaseMods();
}

// soft keyboard: a hidden textarea mirrors typing to the remote by diffing its value
const kb = $('kb');
const ZW = String.fromCharCode(0x200b);
const SENT = ZW.repeat(6);
let prev = SENT;
function kbReset() { kb.value = SENT; prev = SENT; try { kb.setSelectionRange(SENT.length, SENT.length); } catch (e) { /* not focused */ } }
kb.addEventListener('input', (e) => {
  const v = kb.value; const n = Math.min(prev.length, v.length);
  let i = 0;
  while (i < n && prev.charAt(i) === v.charAt(i)) { i += 1; }
  for (let k = prev.length; k > i; k--) { if (ready()) { rfb.sendKey(KS.Back, KC.Back); } }
  const add = v.slice(i).split(ZW).join('');
  if (add) { typeText(add); }
  prev = v;
  if (!e.isComposing && (v.length < 3 || v.length > 40)) { kbReset(); }
});
const NAMED = { Backspace: 'Back', Tab: 'Tab', Escape: 'Esc', Enter: 'Enter', Delete: 'Del', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn' };
kb.addEventListener('keydown', (e) => {
  const n = NAMED[e.key];
  if (n) { e.preventDefault(); key(n); }
});
kb.addEventListener('focus', () => $('d-kbd').classList.add('on'));
kb.addEventListener('blur', () => $('d-kbd').classList.remove('on'));
// Tapping a button moves focus off the hidden input (closing the keyboard) BEFORE the click
// fires, so by click time it always looked closed and the keyboard re-opened. Sample the
// state on pointerdown, which fires first, and keep focus on the input for the other dock buttons.
let kbWasOpen = false;
$('d-kbd').addEventListener('pointerdown', () => { kbWasOpen = document.activeElement === kb; }, true);
document.querySelectorAll('#dock button').forEach((b) => b.addEventListener('mousedown', (e) => { if (document.activeElement === kb) { e.preventDefault(); } }));
$('d-kbd').addEventListener('click', () => {
  closeSheets();
  const open = kbWasOpen || document.activeElement === kb;
  kbWasOpen = false;
  if (open) { kb.blur(); } else { kbReset(); kb.focus(); }
});

// ------------------------------------------------------------------ sheets
const scrim = $('scrim');
function closeSheets() { document.querySelectorAll('.sheet').forEach((s) => s.classList.remove('open')); scrim.classList.remove('show'); }
function openSheet(id) { closeSheets(); $(id).classList.add('open'); scrim.classList.add('show'); }
scrim.addEventListener('click', closeSheets);

function chips(host, items, onTap, cls) {
  items.forEach((it) => {
    const b = document.createElement('button');
    b.className = 'chip'; b.type = 'button'; b.textContent = it.label;
    if (it.m) { b.dataset.m = it.m; }
    b.addEventListener('click', () => onTap(it));
    host.appendChild(b);
  });
}
chips($('c-mods'), [{ label: 'Ctrl', m: 'Ctrl' }, { label: 'Alt', m: 'Alt' }, { label: 'Shift', m: 'Shift' }], (it) => toggleMod(it.m));
chips($('c-keys'), [
  { label: 'Esc', k: 'Esc' }, { label: 'Tab', k: 'Tab' }, { label: 'Del', k: 'Del' }, { label: '←', k: 'Left' }, { label: '↑', k: 'Up' }, { label: '↓', k: 'Down' }, { label: '→', k: 'Right' },
  { label: 'Home', k: 'Home' }, { label: 'End', k: 'End' }, { label: 'PgUp', k: 'PgUp' }, { label: 'PgDn', k: 'PgDn' }
], (it) => key(it.k));
chips($('c-short'), [
  { label: 'Copy', f: () => combo('Ctrl', 0x63, 'KeyC') }, { label: 'Paste', f: () => combo('Ctrl', 0x76, 'KeyV') },
  { label: 'Select all', f: () => combo('Ctrl', 0x61, 'KeyA') }, { label: 'Find', f: () => combo('Ctrl', 0x66, 'KeyF') },
  { label: 'Back', f: () => combo('Alt', KS.Left, 'ArrowLeft') }, { label: 'Reload', f: () => combo('Ctrl', 0x72, 'KeyR') },
  { label: 'New tab', f: () => combo('Ctrl', 0x74, 'KeyT') }, { label: 'Close tab', f: () => combo('Ctrl', 0x77, 'KeyW') }
], (it) => it.f());

$('t-type').addEventListener('click', () => { typeText($('t-text').value); $('t-text').value = ''; closeSheets(); });
$('t-paste').addEventListener('click', () => {
  const t = $('t-text').value;
  if (t && ready()) { rfb.clipboardPasteFrom(t); setTimeout(() => combo('Ctrl', 0x76, 'KeyV'), 60); $('t-text').value = ''; closeSheets(); }
  else if (!t) { toast('Type or paste something first', true); }
});
$('d-keys').addEventListener('click', () => openSheet('sheet-keys'));
$('d-menu').addEventListener('click', () => { openSheet('sheet-menu'); loadInfo(); });
$('d-paste').addEventListener('click', async () => {
  if (navigator.clipboard && navigator.clipboard.readText) {
    try {
      const t = await navigator.clipboard.readText();
      if (t && ready()) { rfb.clipboardPasteFrom(t); setTimeout(() => combo('Ctrl', 0x76, 'KeyV'), 60); return; }
    } catch (e) { /* permission denied: fall through to the text box */ }
  }
  openSheet('sheet-keys'); setTimeout(() => $('t-text').focus(), 280);
  toast('Paste into the box, then tap Paste it');
});

// ------------------------------------------------------------------ mode + quality + speed
function syncMode() {
  $('d-mode').querySelector('use').setAttribute('href', cfg.mode === 'trackpad' ? '#i-pad' : '#i-touch');
  $('d-mode').classList.toggle('on', cfg.mode === 'trackpad');
  document.querySelectorAll('#seg-mode button').forEach((b) => b.classList.toggle('on', b.dataset.v === cfg.mode));
  $('row-speed').hidden = cfg.mode !== 'trackpad';
  applyCursor();
  if (cfg.mode === 'trackpad') { const c = touch.cursor(); showCursor(c.x, c.y); }
}
function setMode(m) { cfg.mode = m; save('mode', m); syncMode(); toast(m === 'trackpad' ? 'Trackpad mode' : 'Touch mode'); }
$('d-mode').addEventListener('click', () => setMode(cfg.mode === 'trackpad' ? 'direct' : 'trackpad'));
document.querySelectorAll('#seg-mode button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.v)));
function syncQuality() { document.querySelectorAll('#seg-q button').forEach((b) => b.classList.toggle('on', b.dataset.v === cfg.quality)); }
document.querySelectorAll('#seg-q button').forEach((b) => b.addEventListener('click', () => { cfg.quality = b.dataset.v; save('quality', cfg.quality); syncQuality(); applyQuality(); }));
$('speed').value = cfg.speed;
$('speed').addEventListener('input', (e) => { cfg.speed = parseFloat(e.target.value) || 1; save('speed', cfg.speed); });

// ------------------------------------------------------------------ exit IP
async function loadInfo() {
  try {
    const list = await api('/profiles');
    const me = list.find((p) => p.id === LAB.id);
    if (!me) { return; }
    $('ip').textContent = me.exit_ip || 'checking…';
    $('ip-dot').className = 'dot' + (me.exit_ip ? ' ok' : '');
    $('iplock').checked = me.iplock !== false;
    if (!me.exit_ip) { setTimeout(() => { if ($('sheet-menu').classList.contains('open')) { loadInfo(); } }, 2500); }
  } catch (e) { /* offline */ }
}
$('iplock').addEventListener('change', async (e) => {
  try {
    await api('/profiles/' + encodeURIComponent(LAB.id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ iplock: e.target.checked }) });
    toast(e.target.checked ? 'IP locked for this session' : 'IP can rotate again');
  } catch (err) { toast('Could not change IP lock', true); e.target.checked = !e.target.checked; }
});
$('b-newip').addEventListener('click', async () => {
  const b = $('b-newip'); b.disabled = true; $('ip').textContent = 'getting a new IP…';
  try {
    await api('/profiles/' + encodeURIComponent(LAB.id) + '/newip', { method: 'POST' });
    toast('New IP ready'); loadInfo();
  } catch (err) { toast('New IP failed', true); loadInfo(); }
  b.disabled = false;
});

// ------------------------------------------------------------------ misc chrome
$('d-hide').addEventListener('click', () => { closeSheets(); document.body.classList.add('dock-hidden'); });
$('dock-toggle').addEventListener('click', () => document.body.classList.remove('dock-hidden'));
$('b-full').addEventListener('click', () => {
  const el = document.documentElement;
  const on = document.fullscreenElement || document.webkitFullscreenElement;
  if (on) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); }
  else if (el.requestFullscreen) { el.requestFullscreen().catch(() => toast('Fullscreen not available', true)); }
  else if (el.webkitRequestFullscreen) { el.webkitRequestFullscreen(); }
  else { toast('Fullscreen not available here', true); }
  closeSheets();
});
$('b-exit').addEventListener('click', async () => {
  try { await api('/profiles/' + encodeURIComponent(LAB.id) + '/close', { method: 'POST' }); } catch (e) { /* leaving anyway */ }
  location.href = '/' + tok;
});
// Soft keyboard: never resize or rescale the remote screen. It keeps its full size and
// slides up just enough to keep the last tap visible; the dock rides above the keyboard.
let baseH = window.innerHeight;
let curShift = 0;
function layoutKb() {
  const vv = window.visualViewport; const root = document.documentElement;
  const top = vv ? vv.offsetTop : 0;
  const kbH = vv ? Math.max(0, Math.round(baseH - vv.height - top)) : 0;
  const open = kbH > 100;
  root.style.setProperty('--vh', baseH + 'px');
  root.style.setProperty('--kb', (open ? kbH : 0) + 'px');
  let shift = 0;
  if (open) {
    const r = canvasRect(); const s = fb();
    const unshiftedTop = r.top - (top - curShift);
    const fy = focusY ? unshiftedTop + focusY * r.height / s.h : baseH * 0.3;
    shift = Math.max(0, Math.min(kbH, fy - vv.height * 0.4));
  }
  curShift = shift;
  stage.style.transform = 'translateY(' + (top - shift) + 'px)';
}
if (window.visualViewport) { window.visualViewport.addEventListener('resize', layoutKb); window.visualViewport.addEventListener('scroll', layoutKb); }
window.addEventListener('resize', () => { if (document.activeElement !== kb) { baseH = window.innerHeight; } layoutKb(); });
window.addEventListener('orientationchange', () => setTimeout(() => { baseH = window.innerHeight; layoutKb(); }, 350));
kb.addEventListener('focus', () => setTimeout(layoutKb, 320));
kb.addEventListener('blur', () => setTimeout(() => { baseH = window.innerHeight; layoutKb(); }, 350));
layoutKb();

function beat() { if (LAB.id) { api('/profiles/' + encodeURIComponent(LAB.id) + '/heartbeat', { method: 'POST', keepalive: true }).catch(() => {}); } }
beat(); setInterval(beat, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { beat(); } });

// cursor customisation
const CCOLORS = ['#ffffff', '#6ee7b7', '#fbbf24', '#f87171', '#60a5fa', '#c084fc', '#111111'];
function saveCursor() { save('cursor', cfg.cursor); applyCursor(); }
CCOLORS.forEach((c) => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'swatch'; b.style.background = c; b.dataset.c = c; b.setAttribute('aria-label', 'Cursor colour ' + c);
  b.addEventListener('click', () => { cfg.cursor.color = c; saveCursor(); });
  $('cur-colors').appendChild(b);
});
document.querySelectorAll('#seg-cur button').forEach((b) => b.addEventListener('click', () => { cfg.cursor.style = b.dataset.v; saveCursor(); }));
$('cur-size').value = cfg.cursor.size;
$('cur-size').addEventListener('input', (e) => { cfg.cursor.size = parseFloat(e.target.value) || 1; saveCursor(); });
$('cur-always').checked = !!cfg.cursor.always;
$('cur-always').addEventListener('change', (e) => { cfg.cursor.always = e.target.checked; saveCursor(); });
syncMode(); syncQuality(); syncMods();
connect();
