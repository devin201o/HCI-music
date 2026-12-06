import { clamp } from '../../model/types';

export const AXIS_H = 24;
export const VIDEO_H = 54;
export const MARKER_H = 48;
export const INTENSITY_H = 150;
export const MOOD_H = 34;
export const PAINT_H = 40;
export const SEGMENT_H = 30;
export const LAYER_H = 24;

const PAD = 9;
export const INTENSITY_PAD = PAD;

/** Vertical position of an intensity value inside the intensity lane (also used by the header labels). */
export const intensityY = (v: number) => PAD + (1 - v) * (INTENSITY_H - 2 * PAD);
export const valueAtY = (y: number) => clamp(1 - (y - PAD) / (INTENSITY_H - 2 * PAD), 0, 1);
