/* ==========================================================================
   motion.js — open/close lifecycle for animated overlays, and a safe
   screen-transition helper. No dependencies.

   Motion.open(el)            show an element and play its enter animation
   Motion.close(el, done?)    play its exit animation, then hide it
   Motion.transition(fn)      run fn() with a crossfade where supported
   Motion.reduced()           true when the user prefers reduced motion

   Elements use data-state="open" | "closing" (see motion.css).
   Interruption-safe: calling close() mid-open, or open() mid-close, is fine.
   ========================================================================== */
(function () {
  'use strict';

  function reduced() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function open(el) {
    el.hidden = false;
    el.setAttribute('data-state', 'open');
  }

  function close(el, done) {
    if (el.hidden) { if (done) done(); return; }
    var finished = false;
    function end() {
      if (finished) return;
      finished = true;
      el.removeEventListener('animationend', onEnd);
      el.hidden = true;
      el.removeAttribute('data-state');
      if (done) done();
    }
    function onEnd(e) { if (e.target === el) end(); }

    if (reduced()) { end(); return; }
    el.setAttribute('data-state', 'closing');
    el.addEventListener('animationend', onEnd);
    setTimeout(end, 400);   // safety net: never leave an overlay stuck if an animation is cancelled
  }

  function transition(update) {
    if (document.startViewTransition && !reduced()) return document.startViewTransition(update);
    update();
    return null;
  }

  window.Motion = { open: open, close: close, transition: transition, reduced: reduced };
})();
