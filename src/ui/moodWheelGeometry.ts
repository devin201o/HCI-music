/** Keep the direction of each ray, mapping the square mood domain's boundary to the unit rim. */
export function toWheel(v: number, a: number) {
  const length = Math.hypot(v, a);
  const k = length ? Math.max(Math.abs(v), Math.abs(a)) / length : 0;
  return { x: v * k, y: -a * k }; // screen y increases downwards
}

/** Inverse projection. Dragging past the rim keeps the furthest mood on that ray. */
export function fromWheel(x: number, y: number) {
  const max = Math.max(Math.abs(x), Math.abs(y));
  const k = max ? Math.min(1, Math.hypot(x, y)) / max : 0;
  return { v: x * k, a: -y * k };
}
