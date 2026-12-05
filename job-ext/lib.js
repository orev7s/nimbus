/* Helpers shared by the Nimbus startup-job extension (content script) and its tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.NimbusJobLib = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var INTERACTIVE = 'a,button,input,select,textarea,summary,label,[role=button],[role=link],[role=menuitem],[role=tab],[onclick]';
  var SECOND = { co: 1, com: 1, org: 1, net: 1, gov: 1, ac: 1, edu: 1 };

  // accounts.higgsfield.ai and www.higgsfield.ai are one site: higgsfield.ai
  function siteKey(url) {
    var u;
    try { u = new URL(url); } catch (e) { return ''; }
    if (u.protocol === 'file:') { return 'file:'; }
    var p = u.hostname.toLowerCase().split('.');
    if (p.length <= 2) { return p.join('.'); }
    var wide = p[p.length - 1].length === 2 && Object.prototype.hasOwnProperty.call(SECOND, p[p.length - 2]);
    return p.slice(wide ? -3 : -2).join('.');
  }
  function sameSite(a, b) { var x = siteKey(a); return x !== '' && x === siteKey(b); }
  function norm(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase(); }

  function isButtonInput(el) { return el.localName === 'input' && /^(submit|button|reset)$/i.test(el.type || ''); }
  function textOf(el) {
    var t;
    if (el.localName === 'textarea' || el.localName === 'select' || (el.localName === 'input' && !isButtonInput(el))) {
      // never read what the user typed into a field
      t = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || '';
    } else if (isButtonInput(el)) {
      t = el.value;
    } else {
      t = el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || '';
    }
    return String(t || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  }
  function interactiveOf(el) {
    if (!el || el.nodeType !== 1) { return null; }
    return el.closest(INTERACTIVE) || el;
  }

  function cssPath(el, win) {
    var doc = el.ownerDocument;
    var esc = win.CSS && win.CSS.escape ? win.CSS.escape : function (s) { return s; };
    if (el.id && !/\d{4,}/.test(el.id)) {
      var q = '#' + esc(el.id);
      try { if (doc.querySelectorAll(q).length === 1) { return q; } } catch (e) { /* odd id */ }
    }
    var parts = [];
    var n = el;
    while (n && n.nodeType === 1 && n !== doc.documentElement && parts.length < 7) {
      var seg = n.localName;
      var tid = n.getAttribute('data-testid');
      if (tid) { parts.unshift(seg + '[data-testid="' + tid.replace(/"/g, '') + '"]'); break; }
      var par = n.parentElement;
      if (par) {
        var me = n;
        var same = Array.prototype.filter.call(par.children, function (c) { return c.localName === me.localName; });
        if (same.length > 1) { seg += ':nth-of-type(' + (same.indexOf(me) + 1) + ')'; }
      }
      parts.unshift(seg);
      n = par;
    }
    return parts.join(' > ');
  }

  function describe(el, win) {
    var e = interactiveOf(el);
    return {
      tag: e.localName,
      text: textOf(e),
      sel: cssPath(e, win),
      aria: e.getAttribute('aria-label') || '',
      href: e.localName === 'a' ? (e.getAttribute('href') || '') : '',
      url: win.location.protocol + '//' + win.location.host + win.location.pathname
    };
  }

  function visible(el, win) {
    if (!el.getClientRects || el.getClientRects().length === 0) { return false; }
    var cs = win.getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }

  // Find the element a recorded step meant: by its text first, then by selector / aria-label.
  function find(doc, win, step) {
    var ok = function (e) { return !!e && !e.disabled && visible(e, win); };
    var cands = Array.prototype.slice.call(doc.querySelectorAll(INTERACTIVE)).filter(ok);
    var bySel = null;
    try { bySel = step.sel ? doc.querySelector(step.sel) : null; } catch (e) { bySel = null; }
    if (!ok(bySel)) { bySel = null; }
    var want = norm(step.text);
    if (want) {
      var exact = cands.filter(function (e) { return norm(textOf(e)) === want; });
      if (exact.length) { return (bySel && exact.indexOf(bySel) >= 0) ? bySel : exact[0]; }
      if (bySel) {
        var t = norm(textOf(bySel));
        if (t && (t.indexOf(want) >= 0 || want.indexOf(t) >= 0)) { return bySel; }
      }
      var part = cands.filter(function (e) {
        var s = norm(textOf(e));
        return s && s.length <= want.length * 3 + 12 && s.indexOf(want) >= 0;
      });
      return part.length ? part[0] : null;
    }
    var aria = norm(step.aria);
    if (aria) {
      var hit = cands.filter(function (e) { return norm(e.getAttribute('aria-label')) === aria; });
      if (hit.length) { return (bySel && hit.indexOf(bySel) >= 0) ? bySel : hit[0]; }
    }
    return bySel;
  }

  function click(el, win) {
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* ignore */ }
    var o = { bubbles: true, cancelable: true, button: 0 };
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup'].forEach(function (t) {
      var C = t.indexOf('pointer') === 0 && win.PointerEvent ? win.PointerEvent : win.MouseEvent;
      el.dispatchEvent(new C(t, o));
    });
    el.click();
  }

  return { siteKey: siteKey, sameSite: sameSite, norm: norm, textOf: textOf, interactiveOf: interactiveOf, describe: describe, find: find, click: click };
});
