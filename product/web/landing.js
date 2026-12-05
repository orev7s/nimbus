(function () {
  'use strict';
  var LAB = window.LAB || {};
  var list = document.getElementById('list');
  var emptyEl = document.getElementById('empty');
  var toastEl = document.getElementById('toast');
  var open = {};     // id -> 'connect' | 'settings'
  var drafts = {};
  var last = null;
  var tt = 0;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function tokq(u) { return LAB.token ? u + (u.indexOf('?') < 0 ? '?' : '&') + 'token=' + encodeURIComponent(LAB.token) : u; }
  function api(path, opts) {
    opts = opts || {};
    opts.cache = 'no-store';
    opts.headers = Object.assign({}, LAB.token ? { 'X-Lab-Token': LAB.token } : {}, opts.headers || {});
    return fetch((LAB.api || '/api') + path, opts).then(function (r) {
      if (!r.ok) { return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); }); }
      return r.json();
    });
  }
  function toast(m, bad) {
    toastEl.textContent = m; toastEl.className = 'toast show' + (bad ? ' err' : '');
    clearTimeout(tt); tt = setTimeout(function () { toastEl.className = 'toast'; }, 3000);
  }
  function copy(text) {
    function done(ok) { toast(ok ? 'Copied' : 'Copy failed', !ok); }
    function fb() {
      var ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;top:-999px;opacity:0';
      document.body.appendChild(ta); ta.select(); var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta); done(ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(function () { done(true); }, fb); } else { fb(); }
  }
  function kv(label, v) { return '<div class="kv"><span class="mut">' + esc(label) + '</span><code class="mono">' + esc(v) + '</code><button class="btn sm" data-copy="' + esc(v) + '">Copy</button></div>'; }

  function card(p) {
    var host = location.hostname, port = LAB.socksPort != null ? String(LAB.socksPort) : '';
    var all = 'socks5://' + p.id + ':' + (LAB.token || '') + '@' + host + ':' + port;
    var el = document.createElement('article');
    el.className = 'p'; el.dataset.id = p.id;
    el.innerHTML =
      '<div class="p-head"><span class="p-name"></span><span class="pill"></span></div>' +
      '<div class="p-meta"><span>Exit IP <b class="mono ip"></b></span><span class="lk"></span><span class="tz"></span></div>' +
      '<div class="p-act"><button class="btn pri grow a-open">Open</button><button class="btn a-conn">Own browser</button><button class="btn a-set">Settings</button></div>' +
      '<div class="drawer d-conn"><h4>Use your own browser</h4><p class="mut">Standard SOCKS5 through this profile\'s Tor exit. Turn on remote DNS.</p>' +
        kv('Server', host) + kv('Port', port) + kv('Username', p.id) + kv('Password', LAB.token || '') +
        '<div class="p-act"><button class="btn pri sm" data-copy="' + esc(all) + '">Copy as URL</button></div>' +
        '<p class="mut warn" style="margin-top:10px">The password is your panel token. Keep it private.</p></div>' +
      '<div class="drawer d-set">' +
        '<div class="field"><label class="t">Name</label><input type="text" class="s-name" maxlength="60"></div>' +
        '<label class="sw"><input type="checkbox" class="s-lock"><span class="track"></span><span>Keep one exit IP for the whole session</span></label>' +
        '<label class="sw"><input type="checkbox" class="s-eph"><span class="track"></span><span>Erase everything when closed</span></label>' +
        '<label class="sw"><input type="checkbox" class="s-job"><span class="track"></span><span>Run the startup job when this browser starts</span></label>' +
        '<div class="p-act" style="margin-top:12px"><button class="btn pri a-save">Save</button><button class="btn a-newip">New IP</button><button class="btn a-regen">Regenerate</button><button class="btn dng a-del">Delete</button></div>' +
      '</div>';
    wire(p.id, el);
    return el;
  }
  function sync(p, el) {
    el.querySelector('.p-name').textContent = p.name || p.id;
    var pill = el.querySelector('.pill'); pill.textContent = p.state; pill.className = 'pill' + (p.state === 'running' ? ' run' : '');
    el.querySelector('.ip').textContent = p.exit_ip || (p.state === 'running' ? 'checking…' : '—');
    el.querySelector('.lk').textContent = p.iplock === false ? 'IP may rotate' : (p.pinned ? 'IP locked' : 'IP lock on');
    el.querySelector('.tz').textContent = p.tz + ' · ' + String(p.screen).replace(/x24$/, '');
    el.querySelector('.d-conn').classList.toggle('open', open[p.id] === 'connect');
    el.querySelector('.d-set').classList.toggle('open', open[p.id] === 'settings');
  }
  function render(items) {
    last = items;
    list.innerHTML = '';
    emptyEl.hidden = items.length > 0;
    items.forEach(function (p) { var el = card(p); sync(p, el); list.appendChild(el); });
  }
  function update(items) {
    var same = last && last.length === items.length && items.every(function (p, i) { return last[i].id === p.id; });
    if (!same) { render(items); return; }
    last = items;
    items.forEach(function (p) { var el = list.querySelector('.p[data-id="' + p.id + '"]'); if (el) { sync(p, el); } });
  }
  function busy(b) { if (b) { b.disabled = true; } return function () { if (b) { b.disabled = false; } }; }
  function load() { return api('/profiles').then(update).catch(function (e) { toast('Load failed: ' + e.message, true); }); }

  function wire(id, el) {
    el.addEventListener('click', function (e) { var c = e.target.closest('[data-copy]'); if (c) { copy(c.getAttribute('data-copy')); } });
    el.querySelector('.a-open').addEventListener('click', function (e) {
      var done = busy(e.currentTarget); toast('Starting browser…');
      api('/profiles/' + encodeURIComponent(id) + '/open', { method: 'POST' })
        .then(function () { location.href = tokq('/f/' + encodeURIComponent(id)); })
        .catch(function (err) { toast('Open failed: ' + err.message, true); done(); });
    });
    function toggle(kind) {
      open[id] = open[id] === kind ? null : kind;
      if (open[id] === 'settings') {
        var p = (last || []).filter(function (x) { return x.id === id; })[0] || {};
        el.querySelector('.s-name').value = drafts[id] != null ? drafts[id] : (p.name || '');
        el.querySelector('.s-lock').checked = p.iplock !== false;
        el.querySelector('.s-eph').checked = !!p.ephemeral;
        el.querySelector('.s-job').checked = !!p.job_on;
      }
      el.querySelector('.d-conn').classList.toggle('open', open[id] === 'connect');
      el.querySelector('.d-set').classList.toggle('open', open[id] === 'settings');
    }
    el.querySelector('.a-conn').addEventListener('click', function () { toggle('connect'); });
    el.querySelector('.a-set').addEventListener('click', function () { toggle('settings'); });
    el.querySelector('.s-name').addEventListener('input', function (e) { drafts[id] = e.target.value; });
    el.querySelector('.a-save').addEventListener('click', function (e) {
      var done = busy(e.currentTarget);
      api('/profiles/' + encodeURIComponent(id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: el.querySelector('.s-name').value.trim(), iplock: el.querySelector('.s-lock').checked, ephemeral: el.querySelector('.s-eph').checked, job_on: el.querySelector('.s-job').checked }) })
        .then(function () { open[id] = null; delete drafts[id]; toast('Saved'); return load(); })
        .catch(function (err) { toast('Save failed: ' + err.message, true); }).then(done);
    });
    el.querySelector('.a-newip').addEventListener('click', function (e) {
      var done = busy(e.currentTarget); toast('Getting a new IP…');
      api('/profiles/' + encodeURIComponent(id) + '/newip', { method: 'POST' })
        .then(function () { toast('New IP ready'); return load(); })
        .catch(function (err) { toast('New IP failed: ' + err.message, true); }).then(done);
    });
    el.querySelector('.a-regen').addEventListener('click', function (e) {
      if (!confirm('Regenerate: new identity and exit IP. Saved data is kept. Continue?')) { return; }
      var done = busy(e.currentTarget); toast('Rebuilding…');
      api('/profiles/' + encodeURIComponent(id) + '/regenerate', { method: 'POST' })
        .then(function () { toast('Regenerated'); return load(); })
        .catch(function (err) { toast('Failed: ' + err.message, true); }).then(done);
    });
    el.querySelector('.a-del').addEventListener('click', function (e) {
      if (!confirm('Delete this profile and all of its data?')) { return; }
      var done = busy(e.currentTarget);
      api('/profiles/' + encodeURIComponent(id), { method: 'DELETE' })
        .then(function () { toast('Deleted'); return load(); })
        .catch(function (err) { toast('Delete failed: ' + err.message, true); }).then(done);
    });
  }

  document.getElementById('create').addEventListener('submit', function (e) {
    e.preventDefault();
    var n = document.getElementById('new-name'), b = document.getElementById('create-btn'), done = busy(b);
    toast('Creating…');
    api('/profiles', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: n.value.trim() }) })
      .then(function () { n.value = ''; toast('Profile created'); return load(); })
      .catch(function (err) { toast('Create failed: ' + err.message, true); }).then(done);
  });

  load();
  setInterval(function () { if (!document.hidden) { load(); } }, 6000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { load(); } });
})();
