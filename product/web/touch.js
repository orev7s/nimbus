/* Nimbus touch layer: direct-touch and trackpad modes for the remote browser.
 *
 * Pure logic (no DOM): the page feeds it start/move/end/cancel for each finger
 * and it calls o.send(x, y, buttonMask) with REMOTE framebuffer coordinates.
 *
 * Why this exists: noVNC's own tap handling sends move+press+release in the
 * same millisecond (the page under the pointer has not updated its hover
 * target yet) and "snaps" a second tap within 1 s / 50 px onto the first tap's
 * position. Two adjacent checkboxes tapped quickly therefore toggled the first
 * one twice. Here every click is move -> short wait -> press -> release, queued
 * so taps can never interleave, and taps are never snapped to earlier ones.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) { module.exports = factory(); }
  else { root.NimbusTouch = factory(); }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var LEFT = 1, RIGHT = 4, WHEEL_UP = 8, WHEEL_DOWN = 16;
  var TAP_MS = 280;        // a touch shorter than this, without moving, is a tap
  var TAP_SLOP = 10;       // client px a finger may wander and still be a tap
  var LONG_MS = 420;       // hold this long to start a drag
  var DRAG_GAP_MS = 320;   // trackpad: touch again within this after a tap = drag
  var SCROLL_STEP = 34;    // client px of finger travel per wheel notch
  var HOVER_WAIT = 28;     // ms between pointer move and press (hover must land)
  var PRESS_WAIT = 42;     // ms the button stays down for a click

  function create(o) {
    var timers = o.timers || {
      set: function (f, ms) { return setTimeout(f, ms); },
      clear: function (id) { clearTimeout(id); },
      now: function () { return Date.now(); }
    };
    var mode = o.mode || function () { return "direct"; };
    var gain = o.gain || function () { return 1; };

    var fingers = {};
    var count = 0;
    var g = null;                    // current gesture
    var cur = { x: 0, y: 0, init: false };
    var lastTap = { t: -1e9, x: 0, y: 0 };
    var q = [];
    var waiting = false;

    // ------------------------------------------------------------ queue
    function pump() {
      while (!waiting && q.length) {
        var s = q.shift();
        o.send(s.x, s.y, s.m);
        if (s.wait > 0) {
          waiting = true;
          timers.set(function () { waiting = false; pump(); }, s.wait);
        }
      }
    }
    function push(x, y, m, wait) { q.push({ x: x, y: y, m: m, wait: wait || 0 }); }

    function click(x, y, btn) {
      push(x, y, 0, HOVER_WAIT);
      push(x, y, btn, PRESS_WAIT);
      push(x, y, 0, 0);
      pump();
    }
    function wheel(x, y, dir) {
      push(x, y, dir > 0 ? WHEEL_DOWN : WHEEL_UP, 0);
      push(x, y, 0, 0);
      pump();
    }

    // ------------------------------------------------------------ cursor
    function ensureCursor() {
      if (cur.init) { return; }
      var s = o.size();
      cur.x = Math.round(s.w / 2); cur.y = Math.round(s.h / 2); cur.init = true;
    }
    function moveCursor(dx, dy, dt) {
      ensureCursor();
      var s = o.size();
      var ratio = o.scale ? o.scale() : 1;
      var speed = Math.sqrt(dx * dx + dy * dy) / Math.max(dt, 1);   // client px / ms
      var accel = 1 + Math.min(speed * 0.9, 2.2);
      var k = gain() * accel * ratio;
      cur.x = Math.max(0, Math.min(s.w - 1, cur.x + dx * k));
      cur.y = Math.max(0, Math.min(s.h - 1, cur.y + dy * k));
      if (o.onCursor) { o.onCursor(cur.x, cur.y); }
    }
    function curPos() { ensureCursor(); return { x: Math.round(cur.x), y: Math.round(cur.y) }; }

    // ------------------------------------------------------------ helpers
    function fingerIds() { return Object.keys(fingers); }
    function killLong() { if (g && g.longTimer != null) { timers.clear(g.longTimer); g.longTimer = null; } }
    function anchor(f) { return mode() === "trackpad" ? curPos() : o.toRemote(f.x, f.y); }

    function scrollBy(dy, pos) {
      g.acc += dy;
      while (g.acc >= SCROLL_STEP) { wheel(pos.x, pos.y, 1); g.acc -= SCROLL_STEP; }
      while (g.acc <= -SCROLL_STEP) { wheel(pos.x, pos.y, -1); g.acc += SCROLL_STEP; }
    }

    // ------------------------------------------------------------ events
    function start(id, x, y) {
      var now = timers.now();
      fingers[id] = { sx: x, sy: y, x: x, y: y, lx: x, ly: y, lt: now, t0: now };
      count++;
      if (count === 1) {
        g = { kind: "pending", acc: 0, longTimer: null, moved: false };
        var trackpad = mode() === "trackpad";
        if (trackpad && now - lastTap.t < DRAG_GAP_MS) {
          g.kind = "tapdrag";                     // tap, then touch again
        }
        g.longTimer = timers.set(function () {
          g.longTimer = null;
          if (count !== 1 || g.kind === "dragging") { return; }
          if (g.kind === "pending" || g.kind === "tapdrag") {
            var f = fingers[fingerIds()[0]];
            var p = anchor(f);
            g.kind = "dragging";
            push(p.x, p.y, 0, HOVER_WAIT);
            push(p.x, p.y, LEFT, 0);
            pump();
            if (o.onLongPress) { o.onLongPress(); }
          }
        }, LONG_MS);
      } else if (count === 2) {
        killLong();
        if (g && g.kind === "dragging") { return; }
        g = { kind: "two", acc: 0, moved: false, t0: now, longTimer: null };
      } else if (g) {
        killLong(); g.kind = "ignore";
      }
    }

    function move(id, x, y) {
      var f = fingers[id];
      if (!f || !g) { return; }
      var now = timers.now();
      var dx = x - f.lx, dy = y - f.ly, dt = now - f.lt;
      f.x = x; f.y = y; f.lx = x; f.ly = y; f.lt = now;

      var far = Math.abs(x - f.sx) > TAP_SLOP || Math.abs(y - f.sy) > TAP_SLOP;
      if (g.kind === "pending") {
        if (!far) { return; }
        killLong();
        g.moved = true;
        g.kind = mode() === "trackpad" ? "cursor" : "scroll";
        // resume from where the finger is now, not from the touch-down point
        return;
      }
      if (g.kind === "tapdrag") {
        if (!far) { return; }
        killLong();
        g.moved = true;
        var p0 = curPos();
        g.kind = "dragging";
        push(p0.x, p0.y, 0, HOVER_WAIT); push(p0.x, p0.y, LEFT, 0); pump();
        return;
      }
      if (g.kind === "cursor") {
        moveCursor(dx, dy, dt);
        var p = curPos();
        push(p.x, p.y, 0, 0); pump();
      } else if (g.kind === "scroll") {
        scrollBy(-dy, o.toRemote(x, y));
      } else if (g.kind === "dragging") {
        if (mode() === "trackpad") {
          moveCursor(dx, dy, dt);
          var pc = curPos();
          push(pc.x, pc.y, LEFT, 0);
        } else {
          var pd = o.toRemote(x, y);
          push(pd.x, pd.y, LEFT, 0);
        }
        pump();
      } else if (g.kind === "two") {
        if (Math.abs(dy) > 0.5 || Math.abs(dx) > 0.5) { g.moved = true; }
        var ids = fingerIds();
        var pos = mode() === "trackpad" ? curPos() : o.toRemote(f.x, f.y);
        scrollBy(-dy / Math.max(ids.length, 1), pos);
      }
    }

    function end(id) {
      var f = fingers[id];
      if (!f) { return; }
      var now = timers.now();
      var elapsed = now - f.t0;
      var wasTwo = g && g.kind === "two";
      var twoStart = g && g.t0;
      var twoMoved = g && g.moved;
      var kind = g ? g.kind : null;
      var first = f;
      delete fingers[id];
      count--;

      if (kind === "pending" || kind === "tapdrag") {
        killLong();
        if (elapsed < TAP_MS && !g.moved) {
          var p = anchor(first);
          click(p.x, p.y, LEFT);
          lastTap.t = now;
        }
      } else if (kind === "dragging") {
        var pe = mode() === "trackpad" ? curPos() : o.toRemote(first.x, first.y);
        push(pe.x, pe.y, 0, 0); pump();
        lastTap.t = -1e9;
      } else if (wasTwo && count === 1) {
        if (!twoMoved && now - twoStart < TAP_MS) {
          var rp = mode() === "trackpad" ? curPos() : o.toRemote(first.x, first.y);
          click(rp.x, rp.y, RIGHT);
        }
        g = { kind: "ignore", acc: 0, longTimer: null };
      }
      if (count === 0) { killLong(); g = null; }
    }

    function cancel() {
      var wasDrag = g && g.kind === "dragging";
      killLong();
      fingers = {}; count = 0;
      if (wasDrag) { var p = curPos(); push(p.x, p.y, 0, 0); pump(); }
      g = null;
    }

    return { start: start, move: move, end: end, cancel: cancel, cursor: curPos };
  }

  return { create: create, LEFT: LEFT, RIGHT: RIGHT, WHEEL_UP: WHEEL_UP, WHEEL_DOWN: WHEEL_DOWN };
});
