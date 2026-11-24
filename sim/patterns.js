// Seeds: small patterns of cells, from known shapes and from text.
import { rng } from './learn.js';

export const SHAPES = {
  // still lifes: what settling leaves behind
  block: [[0, 0], [1, 0], [0, 1], [1, 1]],
  beehive: [[1, 0], [2, 0], [0, 1], [3, 1], [1, 2], [2, 2]],
  loaf: [[1, 0], [2, 0], [0, 1], [3, 1], [1, 2], [3, 2], [2, 3]],
  boat: [[0, 0], [1, 0], [0, 1], [2, 1], [1, 2]],
  tub: [[1, 0], [0, 1], [2, 1], [1, 2]],
  // small seeds dropped while walking
  ltromino: [[0, 0], [1, 0], [0, 1]], // becomes a block
  blinker: [[0, 0], [1, 0], [2, 0]],
  ttetromino: [[0, 0], [1, 0], [2, 0], [1, 1]], // becomes a traffic light
  // unstable: hesitation
  rpentomino: [[1, 0], [2, 0], [0, 1], [1, 1], [1, 2]],
};

export const STILL = ['block', 'beehive', 'loaf', 'boat', 'tub'];

export function fnv(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// Rotate a shape by k quarter turns and centre it on (cx, cy).
export function place(shape, cx, cy, k = 0) {
  let pts = shape.map(([x, y]) => [x, y]);
  for (let i = 0; i < (k & 3); i++) pts = pts.map(([x, y]) => [-y, x]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const ox = Math.round((Math.min(...xs) + Math.max(...xs)) / 2), oy = Math.round((Math.min(...ys) + Math.max(...ys)) / 2);
  return pts.map(([x, y]) => [Math.round(cx) + x - ox, Math.round(cy) + y - oy]);
}

// A sentence as a seed: its hash drives a small random soup, so the same sentence always makes the same seed.
export function textPattern(text, size = 6, density = 0.42) {
  const r = rng(fnv(String(text)));
  let pts = [];
  for (let tries = 0; tries < 8 && pts.length < 5; tries++) {
    pts = [];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (r() < density) pts.push([x, y]);
  }
  return pts;
}

