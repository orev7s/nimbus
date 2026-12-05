(function () {
  'use strict';
  var LAB = window.LAB || {};
  if (!LAB.recording) { return; }
  var box = document.getElementById('rec');
  var toastEl = document.getElementById('toast');
  var home = '/' + (LAB.token ? '?token=' + encodeURIComponent(LAB.token) : '');
  var tt = 0;
  box.hidden = false;

  function toast(m, bad) {
    toastEl.textContent = m;
    toastEl.className = 'toast show' + (bad ? ' err' : '');
    clearTimeout(tt);
    tt = setTimeout(function () { toastEl.className = 'toast'; }, 3000);
  }
  function post(path, body) {
    var h = Object.assign({ 'Content-Type': 'application/json' }, LAB.token ? { 'X-Lab-Token': LAB.token } : {});
    return fetch((LAB.api || '/api') + path, { method: 'POST', cache: 'no-store', headers: h, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); });
  }
  document.getElementById('rec-done').addEventListener('click', function (e) {
    var b = e.currentTarget;
    b.disabled = true;
    post('/job/finish', { id: LAB.id }).then(function (r) {
      if (r.ok) { toast('Startup job saved'); setTimeout(function () { location.href = home; }, 700); }
      else { toast(r.j.error || 'Could not save the job', true); b.disabled = false; }
    }).catch(function () { toast('Could not save the job', true); b.disabled = false; });
  });
  document.getElementById('rec-cancel').addEventListener('click', function () {
    post('/job/cancel', { id: LAB.id }).then(function () { location.href = home; }, function () { location.href = home; });
  });
})();
