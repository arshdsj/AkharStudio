/* ==========================================================================
   vkb.js — Akhar Studio Virtual Keyboard, presentation layer. No dependencies. Additive.
   It DRAWS the keyboard the host describes. It owns no language logic: it never maps keys to
   characters, never reads the keyboard and never inserts text. The host keeps doing all of that.

   const kb = VKB.mount(rootEl, {
     layout,            // see vkb-layouts.sample.js for the shape (rows of keys)
     title: 'Virtual Keyboard',   // the only text in the header (same for every language)
     showSecondary: true,         // false hides the small secondary glyph on every key
     hints: [{keys:['Alt','AltGr'], run:'ਸ਼ ਖ਼ ਗ਼ ਜ਼ ਫ਼ ਲ਼ 1–0'}, {keys:['Ctrl'], run:'C V X Z A'}, {keys:['Esc'], label:'Close', end:true}],
     mode: 'normal',    // 'normal' | 'shift' | 'alt'
     mods: null,        // optional {shift,alt,altgr,caps,ctrl}; default derived from mode
     modeLabels: {...}, // optional: { status:{normal,shift,alt}, close } for the screen-reader sentence and the close tooltip
     onKey(info),       // optional: a key was clicked  { id, glyph, mode }
     onClose()
   }) -> { open, close, setMode(mode, mods?), setMods(mods), press(id), release(id), setLayout(layout, lang?), el }
   ========================================================================== */
(function (global) {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  var ICON = {
    x: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
    shift: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5"/></svg>',
    back: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h7.5v9H6L2 8z"/><path d="M8.5 6.5l3 3M11.5 6.5l-3 3"/></svg>',
    enter: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3.5v5H3.5M6.5 5.5l-3 3 3 3"/></svg>',
    left: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8H3M7 4L3 8l4 4"/></svg>',
    right: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h10M9 4l4 4-4 4"/></svg>',
    up: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13V3M4 7l4-4 4 4"/></svg>',
    down: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v10M4 9l4 4 4-4"/></svg>'
  };
  var MODES = ['normal', 'shift', 'alt'];
  var DEFAULT_LABELS = {
    status:   { normal: 'Normal mode', shift: 'Shift mode active', alt: 'Alternate characters active (Alt/AltGr)' },
    close: 'Close'
  };
  /* A bare combining mark has nothing to sit on: give it the standard dotted-circle base (U+25CC), dimmed by CSS. */
  function g(s) { s = s == null ? '' : String(s); return /^\p{M}/u.test(s) ? '\u25CC' + s : s; }

  function mount(root, opts) {
    var o = opts || {}, L = {}, lang = o.lang || 'pa', layout = o.layout, mode = o.mode || 'normal', mods = o.mods || null, keys = {};
    L.status = Object.assign({}, DEFAULT_LABELS.status, (o.modeLabels || {}).status);
    L.close = (o.modeLabels || {}).close || DEFAULT_LABELS.close;

    var el = document.createElement('section');
    el.className = 'vkb'; el.setAttribute('role', 'group'); el.setAttribute('aria-label', o.title || 'Virtual keyboard');
    el.setAttribute('data-mode', mode); if (o.showSecondary === false) el.setAttribute('data-secondary', 'off'); el.hidden = o.open === false;
    root.appendChild(el);

    function keyHtml(k) {
      var w = k.w || 4;
      if (k.t === 'char') {
        return '<button type="button" tabindex="-1" class="vkb-key" data-k="' + esc(k.id) + '" style="--w:' + w + '">' +
          '<span class="vkb-key__hint"></span><span class="vkb-key__main" lang="' + lang + '"></span><span class="vkb-key__sub" lang="' + lang + '"></span></button>';
      }
      var cls = 'vkb-key vkb-key--fn' + (k.t === 'space' ? ' vkb-key--space' : '') + (k.al === 'l' ? ' vkb-key--left' : k.al === 'r' ? ' vkb-key--right' : '');
      var inner = (k.icon && !k.label ? ICON[k.icon] : (k.icon ? ICON[k.icon] + '<span>' + esc(k.label) + '</span>' : esc(k.label || '')));
      return '<button type="button" tabindex="-1" class="' + cls + '" data-k="' + esc(k.id) + '"' + (k.mod ? ' data-mod="' + k.mod + '"' : '') +
        ' style="--w:' + w + '" aria-label="' + esc(k.aria || k.label || k.id) + '">' + inner + '</button>';
    }
    function build() {
      el.innerHTML =
        '<header class="vkb__head"><h2 class="vkb__title">' + esc(o.title || 'Virtual Keyboard') + '</h2>' +
        '<button type="button" class="ds-icon-btn" data-vclose title="' + esc(L.close) + '" aria-label="' + esc(L.close) + '">' + ICON.x + '</button></header>' +
        '<div class="vkb-sr" role="status" aria-live="polite" data-status></div>' +
        '<div class="vkb__tray">' + layout.rows.map(function (r) { return '<div class="vkb-row">' + r.map(keyHtml).join('') + '</div>'; }).join('') + '</div>';
      keys = {}; layout.rows.forEach(function (r) { r.forEach(function (k) { keys[k.id] = { def: k, el: el.querySelector('[data-k="' + (window.CSS && CSS.escape ? CSS.escape(k.id) : k.id) + '"]') }; }); });
      paint(false);
    }
    function swap(node, text, animate) {
      if (node.getAttribute('data-t') === text) return;
      node.textContent = text;   // base + mark must be ONE text run or the shaper detaches the mark
      node.setAttribute('data-t', text);
      if (animate) { node.removeAttribute('data-swap'); void node.offsetWidth; node.setAttribute('data-swap', ''); }
    }
    function modsFor(m) { return mods || { shift: m === 'shift', alt: m === 'alt', altgr: m === 'alt' }; }
    function paint(animate) {
      el.setAttribute('data-mode', mode);
      el.querySelector('[data-status]').textContent = L.status[mode];
      var mm = modsFor(mode);
      Object.keys(keys).forEach(function (id) {
        var k = keys[id].def, n = keys[id].el;
        if (k.t === 'char') {
          var pair = mode === 'shift' ? (k.s || k.n) : mode === 'alt' ? (k.a || k.n) : k.n;
          var hint = mode === 'shift' && k.hs != null ? k.hs : k.h;
          var main = n.querySelector('.vkb-key__main');
          swap(n.querySelector('.vkb-key__hint'), hint || '', animate);
          swap(main, g(pair[0]), animate);
          if (/^[\x20-\x7E]+$/.test(pair[0] || '')) main.setAttribute('data-latin', ''); else main.removeAttribute('data-latin');
          swap(n.querySelector('.vkb-key__sub'), g(pair[1] || ''), animate);
          if (mode === 'alt' && k.a) n.setAttribute('data-lit', ''); else n.removeAttribute('data-lit');
        } else if (k.mod) {
          if (mm[k.mod]) n.setAttribute('data-lit', ''); else n.removeAttribute('data-lit');
          n.setAttribute('aria-pressed', mm[k.mod] ? 'true' : 'false');
        }
      });
    }
    el.addEventListener('mousedown', function (e) { if (e.target.closest('.vkb-key')) e.preventDefault(); });   // never steal focus from the editor
    el.addEventListener('click', function (e) {
      if (e.target.closest('[data-vclose]')) { if (o.onClose) o.onClose(); return; }
      var b = e.target.closest('.vkb-key'); if (!b || !o.onKey) return;
      var id = b.getAttribute('data-k'), d = keys[id] && keys[id].def;
      var pair = d && d.t === 'char' ? (mode === 'shift' ? (d.s || d.n) : mode === 'alt' ? (d.a || d.n) : d.n) : null;
      o.onKey({ id: id, glyph: pair ? pair[0] : null, mode: mode });
    });
    build();

    var api = {
      el: el,
      open: function () { if (global.Motion) global.Motion.open(el); else { el.hidden = false; el.setAttribute('data-state', 'open'); } },
      close: function (done) { if (global.Motion) global.Motion.close(el, done); else { el.hidden = true; if (done) done(); } },
      setMode: function (m, mm) { if (MODES.indexOf(m) < 0) return; var changed = m !== mode; mode = m; mods = mm || null; paint(changed); },
      setMods: function (mm) { mods = mm || null; paint(false); },
      press: function (id) { if (keys[id]) keys[id].el.setAttribute('data-pressed', ''); },
      release: function (id) { if (keys[id]) keys[id].el.removeAttribute('data-pressed'); },
      setLayout: function (lay, lg) { layout = lay; if (lg) lang = lg; build(); }
    };
    return api;
  }
  global.VKB = { mount: mount };
})(window);
