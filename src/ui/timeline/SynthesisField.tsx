import { useEffect, useRef } from 'react';

const CELL = 6;
const TIME_SCALE = 7.5;
const RADIUS = (CELL - 1) / 2;
const mix = (a: number, b: number, u: number) => a + (b - a) * u;
const smooth = (u: number) => u * u * (3 - 2 * u);
const hash = (x: number, y: number, z: number) => {
  const h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177);
  return ((Math.imul(h ^ (h >>> 13), 1274126177) ^ (h >>> 16)) >>> 0) / 4294967295;
};

// Interpolate the same lattice in both space and time. Neighbors move together; no cell flickers at random.
function noise(x: number, y: number, z: number) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  const u = smooth(x - i), v = smooth(y - j), w = smooth(z - k);
  const slice = (l: number) => mix(mix(hash(i, j, l), hash(i + 1, j, l), u),
    mix(hash(i, j + 1, l), hash(i + 1, j + 1, l), u), v);
  return mix(slice(k), slice(k + 1), w);
}

const shades = Array.from({ length: 64 }, (_, i) => `rgba(255, 255, 255, ${i / 63})`);

/** Decorative activity, not model telemetry. Render only the visible columns at any timeline zoom. */
export function SynthesisField({ x, y, width, height }: { x: number; y: number; width: number; height: number }) {
  const region = useRef<SVGForeignObjectElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const mask = region.current, canvas = surface.current;
    const ctx = canvas?.getContext('2d');
    if (!mask || !canvas || !ctx) return;
    const viewport = mask.closest('.tl-scroll');
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0, last = -Infinity, offset = -1;
    let origin: number | undefined;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      if (now - last < 32) return;
      last = now;
      const { left } = mask.getBoundingClientRect();
      const clip = viewport?.getBoundingClientRect();
      const first = Math.max(0, Math.floor(((clip?.left ?? 0) - left) / CELL));
      const end = Math.min(Math.ceil(width / CELL), Math.ceil(((clip?.right ?? window.innerWidth) - left) / CELL));
      if (first >= end) return;
      const visibleWidth = Math.min(width - first * CELL, (end - first) * CELL);
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const ew = Math.ceil(visibleWidth * ratio), eh = Math.ceil(height * ratio);
      if (canvas.width !== ew || canvas.height !== eh) {
        canvas.width = ew;
        canvas.height = eh;
        canvas.style.width = `${visibleWidth}px`;
        canvas.style.height = `${height}px`;
      }
      if (offset !== first) {
        offset = first;
        canvas.style.transform = `translateX(${first * CELL}px)`;
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, visibleWidth, height);
      origin ??= now;
      const t = (origin + (now - origin) * TIME_SCALE) / 1000;
      for (let row = 0; row * CELL < height; row++) {
        for (let col = first; col < end; col++) {
          const flow = noise(col * 0.13 - t * 0.21, row * 0.13 + t * 0.09, t * 0.24);
          const grain = noise(col * 0.28 + t * 0.12, row * 0.28 - t * 0.15, 23 + t * 0.33);
          const level = smooth(Math.min(1, Math.max(0, (0.8 * flow + 0.2 * grain - 0.2) / 0.6)));
          ctx.fillStyle = shades[Math.round(level * (shades.length - 1))];
          ctx.beginPath();
          ctx.arc((col - first) * CELL + RADIUS, row * CELL + RADIUS, RADIUS, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };
    const updateMotion = () => {
      cancelAnimationFrame(frame);
      if (!motion.matches) frame = requestAnimationFrame(draw);
    };
    updateMotion();
    motion.addEventListener('change', updateMotion);
    return () => {
      cancelAnimationFrame(frame);
      motion.removeEventListener('change', updateMotion);
    };
  }, [width, height]);

  return <foreignObject ref={region} {...{ x, y, width, height }} className="trajectory-synthesis-field" aria-hidden="true" pointerEvents="none">
    <canvas ref={surface} />
  </foreignObject>;
}
