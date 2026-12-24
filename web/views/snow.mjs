// Snow over the app in the festive season (web/lib/festive.mjs decides when). One canvas over the window, under the
// game's corner window, toasts and dialogs; it takes no clicks (pointer-events: none) and is hidden from screen readers.
// Kept cheap: at most 110 flakes from one pre-drawn sprite, 30 frames a second, the canvas at CSS-pixel size (soft
// flakes need no Retina pixels). It stands still while the window is in the background or minimised, and with
// "reduce motion" (the system setting) there is no snow at all. Never a sound. The app mounts it only while no game runs.
import { html, useState, useEffect, useRef } from '/vendor/htm-preact.mjs';
import { flakeCount } from '../lib/festive.mjs';

const FPS = 30;
const SPRITE = 32;

/** prefers-reduced-motion, live */
function useReducedMotion() {
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  const [reduced, setReduced] = useState(() => !!mq?.matches);
  useEffect(() => {
    if (!mq) return undefined;
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

/** One soft white flake, drawn once and stamped for every flake. */
function flakeSprite() {
  const c = document.createElement('canvas');
  c.width = c.height = SPRITE;
  const g = c.getContext('2d');
  const r = SPRITE / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, 'rgb(255 255 255 / 1)');
  grad.addColorStop(0.4, 'rgb(255 255 255 / .85)');
  grad.addColorStop(1, 'rgb(255 255 255 / 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, SPRITE, SPRITE);
  return c;
}

/** Starts the snow on `canvas`; returns the stop function (listeners and the frame loop gone). */
export function startSnow(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const sprite = flakeSprite();
  let w = 0;
  let h = 0;
  const flakes = [];
  // depth 0 = far (small, faint, slow) … 1 = near
  const flake = (y) => {
    const depth = Math.random();
    return {
      x: Math.random() * w, y: y ?? Math.random() * h, d: 3 + depth * 4.5, vy: 12 + depth * 26, sway: 5 + depth * 13,
      phase: Math.random() * Math.PI * 2, freq: 0.6 + Math.random() * 0.9, a: 0.22 + depth * 0.45,
    };
  };
  const fit = () => {
    const nw = Math.max(1, Math.round(canvas.clientWidth || innerWidth));
    const nh = Math.max(1, Math.round(canvas.clientHeight || innerHeight));
    if (w && h) for (const f of flakes) { f.x = (f.x / w) * nw; f.y = (f.y / h) * nh; }
    w = nw;
    h = nh;
    canvas.width = w;
    canvas.height = h;
    const n = flakeCount(w, h);
    while (flakes.length < n) flakes.push(flake());
    flakes.length = n;
  };
  const draw = (dt) => {
    ctx.clearRect(0, 0, w, h);
    for (const f of flakes) {
      f.y += f.vy * dt;
      f.phase += f.freq * dt;
      if (f.y - f.d > h) Object.assign(f, flake(-f.d));
      let x = (f.x + Math.sin(f.phase) * f.sway) % w;
      if (x < 0) x += w;
      ctx.globalAlpha = f.a;
      ctx.drawImage(sprite, x - f.d / 2, f.y - f.d / 2, f.d, f.d);
    }
  };

  let raf = 0;
  let last = 0;
  let running = false;
  const tick = (now) => {
    raf = requestAnimationFrame(tick);
    if (now - last < 1000 / FPS - 2) return;
    const dt = Math.min(0.1, (now - last) / 1000); // after a stall: no jump
    last = now;
    draw(dt);
  };
  const start = () => {
    if (running || document.hidden || !document.hasFocus()) return;
    running = true;
    last = performance.now();
    raf = requestAnimationFrame(tick);
  };
  const stop = () => {
    running = false;
    cancelAnimationFrame(raf);
  };
  let resizeTimer = 0;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { fit(); draw(0); }, 120);
  };
  const onVisibility = () => (document.hidden ? stop() : start());

  fit();
  draw(0); // a still frame right away – also what stays while the window is in the background
  start();
  addEventListener('resize', onResize);
  addEventListener('blur', stop);
  addEventListener('focus', start);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    stop();
    clearTimeout(resizeTimer);
    removeEventListener('resize', onResize);
    removeEventListener('blur', stop);
    removeEventListener('focus', start);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

/** The snow layer; `on` from festive.mjs snowShows(). Nothing at all with reduced motion. */
export function Snow({ on }) {
  const ref = useRef(null);
  const reduced = useReducedMotion();
  const show = !!on && !reduced;
  useEffect(() => (show && ref.current ? startSnow(ref.current) : undefined), [show]);
  return show ? html`<canvas class="snow" ref=${ref} aria-hidden="true"></canvas>` : null;
}
