(function () {
  'use strict';
  var api = typeof browser !== 'undefined' ? browser : chrome;
  // lib.js runs in the same content-script sandbox: read its global directly (window is a different object here)
  var L = (typeof NimbusJobLib !== 'undefined') ? NimbusJobLib : window.NimbusJobLib;
  if (window.top !== window) { return; }
  if (!L) { console.log('NJDBG lib missing'); return; }
  console.log('NJDBG content start', location.href);

  function send(m) { return api.runtime.sendMessage(m).catch(function () { return null; }); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // Record: remember what the user really clicked (never our own scripted clicks).
  function record() {
    document.addEventListener('click', function (e) {
      if (!e.isTrusted) { return; }
      var el = L.interactiveOf(e.target);
      if (el) { send({ t: 'rec', step: L.describe(el, window) }); }
    }, true);
  }

  // Run: wait for the recorded button on this site, press it, move to the next step.
  // Any real touch or key press from the user cancels the job: it never fights you.
  async function run() {
    var cancelled = false;
    var onUser = function (e) { if (e.isTrusted && !cancelled) { cancelled = true; send({ t: 'cancel' }); } };
    window.addEventListener('pointerdown', onUser, true);
    window.addEventListener('keydown', onUser, true);
    var deadline = Date.now() + 45000;
    while (!cancelled && Date.now() < deadline) {
      var task = await send({ t: 'task' });
      if (!task || !task.step) { break; }
      if (L.sameSite(task.step.url, location.href)) {
        var el = L.find(document, window, task.step);
        if (el) {
          await sleep(500 + Math.floor(Math.random() * 400));
          if (cancelled) { break; }
          // mark the step done BEFORE clicking: the click may navigate and unload this page
          await send({ t: 'done', idx: task.idx });
          L.click(el, window);
          deadline = Date.now() + 45000;
          continue;
        }
      }
      await sleep(500);
    }
    window.removeEventListener('pointerdown', onUser, true);
    window.removeEventListener('keydown', onUser, true);
  }

  send({ t: 'mode' }).then(function (st) {
    if (!st) { return; }
    if (st.mode === 'record') { record(); } else if (st.mode === 'run') { run(); }
  });
})();
