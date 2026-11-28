/* Nimbus browser — wrapper toolbar + heartbeat.
   Vanilla JS, classic script (no modules, no build step).
   Talks to noVNC inside the same-origin iframe by dispatching real
   KeyboardEvents on its canvas (the element noVNC's Keyboard grabs). */
(function () {
  "use strict";

  var LAB = window.LAB || {};
  var frame = document.getElementById("vnc");
  var toolbar = document.getElementById("toolbar");
  var handle = document.getElementById("tb-handle");
  var byId = function (id) { return document.getElementById(id); };

  // ---------------------------------------------------------------- helpers
  function withTok(url) {
    if (!LAB.token) { return url; }
    return url + (url.indexOf("?") === -1 ? "?" : "&") + "token=" + encodeURIComponent(LAB.token);
  }
  function headers() {
    return LAB.token ? { "X-Lab-Token": LAB.token } : {};
  }

  // ---------------------------------------------------------------- iframe
  // Contract: LAB.vncPath + "vnc.html?autoconnect=1&resize=scale&reconnect=1&path=" + LAB.wsPath
  var vncSrc = (LAB.vncPath || "/") +
    "vnc.html?autoconnect=1&resize=scale&reconnect=1&path=" + (LAB.wsPath || "websockify");
  if (LAB.token) { vncSrc += "&token=" + encodeURIComponent(LAB.token); }
  frame.src = vncSrc;

  // ------------------------------------------------------------- heartbeat
  function heartbeat() {
    if (!LAB.id) { return; }
    fetch(withTok((LAB.api || "/api") + "/profiles/" + encodeURIComponent(LAB.id) + "/heartbeat"),
          { method: "POST", headers: headers(), cache: "no-store", keepalive: true })
      .catch(function () { /* offline / manager gone: ignore */ });
  }
  heartbeat();
  setInterval(heartbeat, 5000);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) { heartbeat(); }
  });

  // --------------------------------------------------- toolbar height -> --tb
  // Keeps noVNC's own control bar above our toolbar instead of under it.
  function measure() {
    if (document.body.classList.contains("toolbar-hidden")) { return; }
    document.body.style.setProperty("--tb", toolbar.offsetHeight + "px");
  }
  if (window.ResizeObserver) { new ResizeObserver(measure).observe(toolbar); }
  window.addEventListener("resize", measure);
  window.addEventListener("orientationchange", measure);
  measure();

  function toggleToolbar() {
    var hidden = document.body.classList.toggle("toolbar-hidden");
    handle.setAttribute("aria-expanded", String(!hidden));
    if (!hidden) { setTimeout(measure, 0); }
  }
  handle.addEventListener("click", toggleToolbar);

  // --------------------------------------------------- noVNC iframe access
  function vdoc() { try { return frame.contentDocument; } catch (e) { return null; } }
  function vbyid(id) { var d = vdoc(); return d ? d.getElementById(id) : null; }
  function canvas() {
    var d = vdoc();
    return d ? d.querySelector("#noVNC_container canvas") : null;
  }

  // Dispatch a real keyboard event into noVNC's document.
  function fire(down, key, code) {
    var c = canvas();
    if (!c) { return false; }
    if (down) { c.focus(); }
    var opts = { key: key, bubbles: true, cancelable: true, composed: true };
    if (code) { opts.code = code; }
    c.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", opts));
    return true;
  }
  function tap(key, code) { fire(true, key, code); fire(false, key, code); }

  // --------------------------------------------------------- sticky mods
  var modCodes = { Control: "ControlLeft", Alt: "AltLeft", Shift: "ShiftLeft" };
  var mods = { Control: false, Alt: false, Shift: false };
  Array.prototype.forEach.call(document.querySelectorAll(".tb-btn[data-mod]"), function (b) {
    b.addEventListener("click", function () {
      var m = b.getAttribute("data-mod");
      mods[m] = !mods[m];
      fire(mods[m], m, modCodes[m]);
      b.setAttribute("aria-pressed", String(mods[m]));
    });
  });

  // --------------------------------------------------------- one-shot keys
  Array.prototype.forEach.call(document.querySelectorAll(".tb-btn[data-key]"), function (b) {
    b.addEventListener("click", function () { var k = b.getAttribute("data-key"); tap(k, k); });
  });
  byId("k-esc").addEventListener("click", function () { tap("Escape", "Escape"); });
  byId("k-tab").addEventListener("click", function () { tap("Tab", "Tab"); });

  // A modifier combo that respects a sticky modifier already toggled on.
  function combo(modKey, ch, code) {
    var was = mods[modKey];
    if (!was) { fire(true, modKey, modCodes[modKey]); }
    fire(true, ch, code); fire(false, ch, code);
    if (!was) { fire(false, modKey, modCodes[modKey]); }
  }
  byId("k-paste").addEventListener("click", function () { combo("Control", "v", "KeyV"); });
  byId("k-reload").addEventListener("click", function () { combo("Control", "r", "KeyR"); });
  byId("k-back").addEventListener("click", function () { combo("Alt", "ArrowLeft", "ArrowLeft"); });

  // --------------------------------------------------- on-screen keyboard
  byId("k-kbd").addEventListener("click", function () {
    var btn = vbyid("noVNC_keyboard_button");
    var inp = vbyid("noVNC_keyboardinput");
    if (btn) {
      btn.click(); // noVNC's own virtual-keyboard toggle (opens the phone keyboard)
      if (inp) { setTimeout(function () { inp.focus(); }, 60); }
    } else if (inp) {
      inp.focus();
    } else {
      var c = canvas(); if (c) { c.focus(); }
    }
  });

  // --------------------------------------------------- wrapper fullscreen
  byId("k-full").addEventListener("click", function () {
    var el = document.documentElement;
    var fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } else if (el.requestFullscreen) {
      el.requestFullscreen().catch(function () {});
    } else if (el.webkitRequestFullscreen) {
      el.webkitRequestFullscreen();
    }
    setTimeout(measure, 250);
  });

  // --------------------------------------------------- type text remotely
  function typeText(s) {
    if (!s) { return; }
    var c = canvas();
    if (!c) { return; }
    c.focus();
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === "\n") { tap("Enter", "Enter"); continue; }
      // No `code` -> noVNC treats this as a virtual-keyboard keysym and sends
      // press+release together (handles letters, digits and symbols).
      c.dispatchEvent(new KeyboardEvent("keydown",
        { key: ch, bubbles: true, cancelable: true, composed: true }));
    }
  }
  var textForm = byId("tb-textform");
  var textInput = byId("tb-text");
  textForm.addEventListener("submit", function (e) {
    e.preventDefault();
    typeText(textInput.value);
    textInput.value = "";
    textInput.focus();
  });
})();
