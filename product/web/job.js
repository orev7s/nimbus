(function () {
  'use strict';
  var LAB = window.LAB || {};
  var host = document.getElementById('job');
  if (!host) { return; }
  var toastEl = document.getElementById('toast');
  var tt = 0;

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function tokq(u) { return LAB.token ? u + (u.indexOf('?') < 0 ? '?' : '&') + 'token=' + encodeURIComponent(LAB.token) : u; }
  function toast(m, bad) {
    toastEl.textContent = m;
    toastEl.className = 'toast show' + (bad ? ' err' : '');
    clearTimeout(tt);
    tt = setTimeout(function () { toastEl.className = 'toast'; }, 3000);
  }
  function api(path, opts) {
    opts = opts || {};
    opts.cache = 'no-store';
    opts.headers = Object.assign({}, LAB.token ? { 'X-Lab-Token': LAB.token } : {}, opts.headers || {});
    return fetch((LAB.api || '/api') + path, opts).then(function (r) {
      if (!r.ok) { return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); }); }
      return r.json();
    });
  }
  function hostOf(u) {
    try { var h = new URL(u).hostname; return h.indexOf('www.') === 0 ? h.slice(4) : h; } catch (e) { return u; }
  }
  function busy(b) { b.disabled = true; return function () { b.disabled = false; }; }

  function render(j) {
    if (!j) {
      host.innerHTML = '<div><b>Startup job</b><p class="mut">Open your site once and press the button you always press (like Sign in). New browsers then do it for you.</p></div><button class="btn pri" id="job-rec">Set up</button>';
    } else {
      var names = j.steps.map(function (s) { return s.text || 'button'; }).join(' > ');
      host.innerHTML = '<div><b>Startup job</b><p class="mut">Opens <span class="mono">' + esc(hostOf(j.url)) + '</span> and presses: ' + esc(names) + '</p></div><div class="p-act"><button class="btn" id="job-rec">Re-record</button><button class="btn dng" id="job-del">Remove</button></div>';
    }
    document.getElementById('job-rec').addEventListener('click', function (e) {
      var done = busy(e.currentTarget);
      toast('Starting a recording browser...');
      api('/job/record', { method: 'POST' })
        .then(function (r) { location.href = tokq(r.url); })
        .catch(function (err) { toast('Could not start: ' + err.message, true); done(); });
    });
    var del = document.getElementById('job-del');
    if (del) {
      del.addEventListener('click', function () {
        if (!confirm('Remove the startup job?')) { return; }
        api('/job', { method: 'DELETE' }).then(function () { toast('Removed'); load(); })
          .catch(function (err) { toast('Failed: ' + err.message, true); });
      });
    }
  }
  function load() { return api('/job').then(function (r) { render(r.job); }).catch(function () { /* offline */ }); }
  load();
})();
