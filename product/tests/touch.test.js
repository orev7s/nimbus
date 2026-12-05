// Run: node product/tests/touch.test.js
"use strict";
var assert = require("assert");
var NT = require("../web/touch.js");

function harness(modeName) {
  var clock = 0, timers = [], seq = 0, events = [];
  var fake = {
    now: function () { return clock; },
    set: function (f, ms) { var id = ++seq; timers.push({ id: id, at: clock + ms, f: f }); return id; },
    clear: function (id) { timers = timers.filter(function (t) { return t.id !== id; }); }
  };
  function advance(ms) {
    var end = clock + ms;
    for (;;) {
      timers.sort(function (a, b) { return a.at - b.at; });
      if (!timers.length || timers[0].at > end) { break; }
      var t = timers.shift(); clock = t.at; t.f();
    }
    clock = end;
  }
  var cursorSeen = null;
  var t = NT.create({
    timers: fake,
    mode: function () { return modeName; },
    size: function () { return { w: 1000, h: 800 }; },
    scale: function () { return 2; },        // 2 remote px per client px
    toRemote: function (x, y) { return { x: Math.round(x * 2), y: Math.round(y * 2) }; },
    send: function (x, y, m) { events.push({ x: x, y: y, m: m, at: clock }); },
    onCursor: function (x, y) { cursorSeen = { x: x, y: y }; }
  });
  return { t: t, advance: advance, events: events, cursor: function () { return cursorSeen; } };
}
function downs(ev) { return ev.filter(function (e) { return e.m === 1; }); }

// 1. REGRESSION: two quick taps on adjacent targets must hit two different places.
(function () {
  var h = harness("direct");
  h.t.start(1, 100, 100); h.advance(60); h.t.end(1);
  h.advance(40);
  h.t.start(2, 130, 100); h.advance(60); h.t.end(2);
  h.advance(300);
  var d = downs(h.events);
  assert.strictEqual(d.length, 2, "two presses");
  assert.deepStrictEqual([d[0].x, d[0].y], [200, 200]);
  assert.deepStrictEqual([d[1].x, d[1].y], [260, 200], "second tap must NOT snap onto the first");
})();

// 2. Every press is preceded by a move to the same spot at least 25 ms earlier (hover lands first).
(function () {
  var h = harness("direct");
  h.t.start(1, 50, 60); h.advance(50); h.t.end(1);
  h.advance(200);
  var ev = h.events;
  var i = ev.findIndex(function (e) { return e.m === 1; });
  assert.ok(i > 0, "move precedes press");
  assert.deepStrictEqual([ev[i - 1].x, ev[i - 1].y, ev[i - 1].m], [ev[i].x, ev[i].y, 0]);
  assert.ok(ev[i].at - ev[i - 1].at >= 25, "hover wait >= 25ms, got " + (ev[i].at - ev[i - 1].at));
  assert.strictEqual(ev[i + 1].m, 0, "release follows");
})();

// 3. 40 rapid alternating taps: strictly alternating positions, one press each.
(function () {
  var h = harness("direct");
  for (var i = 0; i < 40; i++) {
    var x = i % 2 ? 130 : 100;
    h.t.start(1, x, 100); h.advance(35); h.t.end(1); h.advance(25);
  }
  h.advance(500);
  var d = downs(h.events);
  assert.strictEqual(d.length, 40);
  d.forEach(function (e, i) { assert.strictEqual(e.x, i % 2 ? 260 : 200, "press " + i); });
})();

// 4. Direct mode: one-finger drag scrolls (wheel down when the finger moves up), no click.
(function () {
  var h = harness("direct");
  h.t.start(1, 100, 400);
  for (var y = 390; y >= 200; y -= 10) { h.advance(10); h.t.move(1, 100, y); }
  h.t.end(1); h.advance(200);
  assert.ok(h.events.some(function (e) { return e.m === 16; }), "wheel down sent");
  assert.strictEqual(downs(h.events).length, 0, "no click");
  assert.ok(!h.events.some(function (e) { return e.m === 8; }), "no wheel up");
})();

// 5. Direct mode: long press + drag = left-button drag, released at the end.
(function () {
  var h = harness("direct");
  h.t.start(1, 100, 100); h.advance(500);
  h.t.move(1, 140, 100); h.advance(10); h.t.move(1, 180, 100); h.advance(10);
  h.t.end(1); h.advance(100);
  var ev = h.events;
  assert.ok(ev.some(function (e) { return e.m === 1 && e.x === 200; }), "press at start");
  assert.ok(ev.some(function (e) { return e.m === 1 && e.x === 360; }), "drag to end");
  assert.strictEqual(ev[ev.length - 1].m, 0, "button released");
})();

// 6. Two-finger tap = right click.
(function () {
  var h = harness("direct");
  h.t.start(1, 100, 100); h.t.start(2, 140, 100); h.advance(70);
  h.t.end(2); h.t.end(1); h.advance(200);
  assert.ok(h.events.some(function (e) { return e.m === 4; }), "right press");
})();

// 7. Trackpad: finger movement moves the cursor (with gain), tap clicks AT THE CURSOR.
(function () {
  var h = harness("trackpad");
  h.t.start(1, 300, 300);
  for (var i = 1; i <= 10; i++) { h.advance(16); h.t.move(1, 300 + i * 10, 300); }
  h.t.end(1); h.advance(100);
  var c = h.t.cursor();
  assert.ok(c.x > 500 + 100 * 2 - 1, "cursor moved right of centre by >= 100px*ratio, got " + c.x);
  h.events.length = 0;
  h.t.start(1, 50, 50); h.advance(60); h.t.end(1); h.advance(300);
  var d = downs(h.events);
  assert.strictEqual(d.length, 1);
  assert.deepStrictEqual([d[0].x, d[0].y], [c.x, c.y], "click lands on the cursor, not under the finger");
})();

// 8. Trackpad: tap then touch-and-drag = left drag at the cursor.
(function () {
  var h = harness("trackpad");
  h.t.start(1, 100, 100); h.advance(50); h.t.end(1); h.advance(60);
  h.events.length = 0;
  h.t.start(1, 100, 100); h.advance(20);
  for (var i = 1; i <= 8; i++) { h.advance(16); h.t.move(1, 100 + i * 12, 100); }
  h.t.end(1); h.advance(100);
  var pressed = h.events.filter(function (e) { return e.m === 1; });
  assert.ok(pressed.length >= 2, "button held while moving");
  assert.ok(pressed[pressed.length - 1].x > pressed[0].x, "dragged right");
  assert.strictEqual(h.events[h.events.length - 1].m, 0, "released");
})();

// 9. Cancel while dragging releases the button.
(function () {
  var h = harness("direct");
  h.t.start(1, 100, 100); h.advance(500); h.t.cancel(); h.advance(50);
  assert.strictEqual(h.events[h.events.length - 1].m, 0);
})();

console.log("touch.test.js: all 9 tests passed");
