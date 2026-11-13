import { INTENSITY, LAYERS } from '../config/mappings';
import type { LayerName } from '../model/types';

function smoothstep(x: number): number {
  const c = x <= 0 ? 0 : x >= 1 ? 1 : x;
  return c * c * (3 - 2 * c);
}

/**
 * How far into its range a layer is: null below the threshold (layer off),
 * otherwise 0 at the threshold rising to 1 at intensity 1.
 */
export function layerDensity(layer: LayerName, intensity: number): number | null {
  const thr = LAYERS[layer].threshold;
  if (intensity < thr) return null;
  if (thr >= 1) return 0;
  return Math.min(1, (intensity - thr) / (1 - thr));
}

/** 0..1 fade-in just above the threshold, so layers never cut in or out. */
export function layerPresence(layer: LayerName, intensity: number): number {
  return smoothstep((intensity - LAYERS[layer].threshold) / INTENSITY.fadeWidth);
}

/** Linear gain of a layer at a given intensity (before mute and master volume). */
export function layerGain(layer: LayerName, intensity: number): number {
  const d = layerDensity(layer, intensity);
  if (d === null) return 0;
  const level = INTENSITY.minLevel + (1 - INTENSITY.minLevel) * d;
  return layerPresence(layer, intensity) * level * LAYERS[layer].gain;
}
