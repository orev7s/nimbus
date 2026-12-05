'use strict';
/* Holds the startup job for this browser run.
   mode 'record': collect the user's clicks and write them to <download dir>/recorded.json.
   mode 'run':    hand the content script one step at a time, once, within a few minutes of start. */
var api = typeof browser !== 'undefined' ? browser : chrome;
var ARM_MS = 5 * 60 * 1000;
var MAX_STEPS = 10;
var job = { mode: 'off' };
var idx = 0;
var armedUntil = 0;
var recorded = [];
var lastRec = { key: '', at: 0 };

var ready = fetch(api.runtime.getURL('job.json'), { cache: 'no-store' })
  .then(function (r) { return r.json(); })
  .then(function (j) { job = j && typeof j === 'object' ? j : { mode: 'off' }; armedUntil = Date.now() + ARM_MS; })
  .catch(function () { job = { mode: 'off' }; });

function active() {
  return job.mode === 'run' && Array.isArray(job.steps) && idx < job.steps.length && Date.now() < armedUntil;
}

function flush() {
  var blob = new Blob([JSON.stringify({ steps: recorded, at: Date.now() })], { type: 'application/json' });
  var url = URL.createObjectURL(blob);
  api.downloads.download({ url: url, filename: 'recorded.json', conflictAction: 'overwrite', saveAs: false })
    .then(function (id) {
      setTimeout(function () {
        URL.revokeObjectURL(url);
        api.downloads.erase({ id: id }).catch(function () { /* ignore */ });
      }, 4000);
    })
    .catch(function () { URL.revokeObjectURL(url); });
}

api.runtime.onMessage.addListener(function (m) {
  return ready.then(function () {
    if (!m) { return null; }
    if (m.t === 'mode') {
      return { mode: job.mode === 'run' ? (active() ? 'run' : 'off') : (job.mode || 'off') };
    }
    if (m.t === 'task') { return active() ? { idx: idx, step: job.steps[idx] } : null; }
    if (m.t === 'done') { if (m.idx === idx) { idx += 1; } return { ok: true }; }
    if (m.t === 'cancel') { armedUntil = 0; return { ok: true }; }
    if (m.t === 'rec' && job.mode === 'record' && m.step) {
      var key = (m.step.url || '') + '|' + (m.step.sel || '');
      var now = Date.now();
      if (key === lastRec.key && now - lastRec.at < 700) { return { count: recorded.length }; }
      lastRec = { key: key, at: now };
      if (recorded.length < MAX_STEPS) { recorded.push(m.step); flush(); }
      return { count: recorded.length };
    }
    return null;
  });
});
