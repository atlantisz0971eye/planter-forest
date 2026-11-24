// The forest: an endless, sparse Game of Life with lineage.
//
// Every live cell remembers who it descends from as three shares that sum to 1:
//   h (human), a (the AI kin), w (wild: the forest that was there before either of them).
// A newborn cell takes the mean of its live neighbours' shares, so trees that grow where
// human and AI seeds meet carry a mixed lineage. It also inherits the most common species
// (a concept of the kin's mind) and the most common seed (the planting it descends from).
//
// Only cells within `simRadius` of the player evolve; the rest of the world is frozen until
// the player comes back. New ground is generated chunk by chunk as the player approaches.
// When a `space` is set (sim/space.js), the world is only what lies inside its wall: the whole of it evolves,
// and nothing exists beyond it (see prune()). Without a space the world is endless, as in the first prototype.
import { rng } from './learn.js';

// 'secret' is not a rule but a hand-off: the forest then grows by the secret law (sim/law.js), set as world.law.
export const RULES = {
  secret: { label: '秘密', b: [3], s: [2, 3] },
  conway: { label: 'Conway B3/S23', b: [3], s: [2, 3] },
  coral: { label: 'Coral B3/S45678', b: [3], s: [4, 5, 6, 7, 8] },
  highlife: { label: 'HighLife B36/S23', b: [3, 6], s: [2, 3] },
  mazectric: { label: 'Mazectric B3/S1234', b: [3], s: [1, 2, 3, 4] },
};

const OFF = 1 << 20, SPAN = 1 << 21;
export const key = (x, y) => (x + OFF) * SPAN + (y + OFF);
const NB = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
const r3 = (v) => Math.round(v * 1000) / 1000;

export function hash3(a, b, c) {
  let h = (2166136261 ^ a) >>> 0;
  h = Math.imul(h ^ b, 16777619);
  h = Math.imul(h ^ c, 16777619);
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return h >>> 0;
}

// Smooth value noise over chunk coordinates, so dense groves and clearings span several chunks.
function valueNoise(seed, x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const v = (i, j) => hash3(seed, ix + i, iy + j) / 4294967296;
  const s = (t) => t * t * (3 - 2 * t), u = s(fx), w = s(fy);
  return (v(0, 0) * (1 - u) + v(1, 0) * u) * (1 - w) + (v(0, 1) * (1 - u) + v(1, 1) * u) * w;
}

// A cell on the wire: [x, y, born, h, a, w, species, seed]
export const wireCell = (c) => [c.x, c.y, c.born, r3(c.h), r3(c.a), r3(c.w), c.sp, c.sd];

export class World {
  constructor({ seed = 1, rule = 'conway', chunk = 16, simRadius = 40, genRadius = 56, clearing = 5, preGens = 60 } = {}) {
    this.seed = seed >>> 0; this.rule = RULES[rule] ? rule : 'conway';
    this.chunk = chunk; this.simRadius = simRadius; this.genRadius = genRadius; this.clearing = clearing; this.preGens = preGens;
    this.cells = new Map(); this.chunks = new Set(); this.gen = 0;
    this.seeds = new Map(); this.nextSeed = 0; // every planting, by id: { id, gen, x, y, who, text | label, ... }
    this.space = null; this.law = null;
    this.random = rng(this.seed ^ 0x9e3779b9);
    this.lastBirths = [];
    this.pending = { births: new Map(), deaths: new Map() };
  }

  setRule(rule) { if (RULES[rule]) this.rule = rule; }

  get(x, y) { return this.cells.get(key(x, y)); }

  // Changes since the last flush, in apply order: deaths first, then births (a birth may overwrite a live cell).
  flush() {
    const deaths = [...this.pending.deaths.values()];
    const births = [...this.pending.births.values()].map(wireCell);
    this.pending = { births: new Map(), deaths: new Map() };
    return { births, deaths };
  }

  // A kill is always sent (removing a cell the client never had is harmless), and cancels a pending birth.
  // A cell killed and then reborn in the same flush is sent as both, which is right because deaths are applied first.
  _kill(k) {
    const c = this.cells.get(k); if (!c) return;
    this.cells.delete(k);
    this.pending.births.delete(k);
    this.pending.deaths.set(k, [c.x, c.y]);
  }

  _set(c) {
    const k = key(c.x, c.y);
    this.cells.set(k, c); this.pending.births.set(k, c);
  }

  kill(x, y) { this._kill(key(x, y)); }

  // Plant cells: [[x, y], ...] with a lineage { h, a, w }, a species and a seed id. Overwrites what is there.
  // Cells beyond the space's wall are not planted. Returns the cells planted.
  plant(cells, { h = 0, a = 0, w = 0, sp = 0, sd = 0 } = {}) {
    const ok = this.space ? cells.filter(([x, y]) => this.space.inside(x, y)) : cells;
    for (const [x, y] of ok) this._set({ x, y, born: this.gen, h, a, w, sp, sd });
    return ok;
  }

  // Remove everything beyond the space's wall: there is nothing out there.
  prune() {
    if (!this.space) return 0; let n = 0;
    for (const c of [...this.cells.values()]) if (!this.space.inside(c.x, c.y)) { this._kill(key(c.x, c.y)); n++; }
    return n;
  }

  // The wall has closed from `oldR` to the space's current radii: trees it passed over are pressed inward against
  // it (keeping who they are), and die only where there is no room left to press them into.
  compress(oldR, random = this.random) {
    const s = this.space; if (!s) return { moved: 0, crushed: 0 };
    let moved = 0, crushed = 0;
    for (const c of [...this.cells.values()]) {
      if (!s.inside(c.x, c.y, oldR) || s.inside(c.x, c.y)) continue;
      const dx = c.x + 0.5 - s.cx, dy = c.y + 0.5 - s.cy, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
      const R = s.radiusAt(Math.atan2(dy, dx));
      let placed = false;
      for (let tries = 0; tries < 5 && !placed; tries++) {
        const rr = R - 0.8 - tries * 0.9 - random() * 0.6; if (rr < 0.5) break;
        const x = Math.floor(s.cx + ux * rr), y = Math.floor(s.cy + uy * rr);
        if (!this.cells.has(key(x, y)) && s.inside(x, y)) { this._kill(key(c.x, c.y)); this._set({ ...c, x, y }); placed = true; moved++; }
      }
      if (!placed) { this._kill(key(c.x, c.y)); crushed++; }
    }
    this.prune(); // anything the wall has passed over and could not press inward is gone
    return { moved, crushed };
  }

  ensureChunks(px, py) {
    const C = this.chunk, R = this.genRadius;
    const x0 = Math.floor((px - R) / C), x1 = Math.floor((px + R) / C);
    const y0 = Math.floor((py - R) / C), y1 = Math.floor((py + R) / C);
    let made = 0;
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) {
      const id = cx + ',' + cy; if (this.chunks.has(id)) continue;
      this.chunks.add(id); this._generate(cx, cy); made++;
    }
    return made;
  }

  // Wild ground: a random soup whose density follows smooth noise, evolved on its own for a while so that
  // what the player first meets is an old forest (still lifes and oscillators), not raw noise.
  _generate(cx, cy) {
    const C = this.chunk, r = rng(hash3(this.seed, cx, cy));
    const n = valueNoise(this.seed ^ 0x51ed, cx / 3, cy / 3);
    const density = Math.max(0, n * 0.7 - 0.12);
    if (density <= 0.02) return;
    const g = new Uint8Array(C * C), age = new Uint16Array(C * C), rule = RULES[this.rule];
    for (let i = 0; i < C * C; i++) g[i] = r() < density ? 1 : 0;
    const next = new Uint8Array(C * C);
    for (let t = 0; t < this.preGens; t++) {
      for (let y = 0; y < C; y++) for (let x = 0; x < C; x++) {
        let s = 0;
        for (const [dx, dy] of NB) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < C && Y < C) s += g[Y * C + X]; }
        const i = y * C + x;
        next[i] = g[i] ? (rule.s.includes(s) ? 1 : 0) : (rule.b.includes(s) ? 1 : 0);
        age[i] = next[i] ? (g[i] ? age[i] + 1 : 0) : 0;
      }
      g.set(next);
    }
    for (let y = 0; y < C; y++) for (let x = 0; x < C; x++) {
      const i = y * C + x; if (!g[i]) continue;
      const X = cx * C + x, Y = cy * C + y;
      if (Math.hypot(X, Y) < this.clearing || this.cells.has(key(X, Y))) continue;
      this._set({ x: X, y: Y, born: this.gen - age[i] * 3 - Math.floor(r() * 40), h: 0, a: 0, w: 1, sp: 0, sd: 0 });
    }
  }

  // One generation around the player.
  step(px, py) {
    const R = this.simRadius, rule = RULES[this.rule];
    const law = this.rule === 'secret' && this.law;
    const survives = law ? (n) => law.survives(n) : (n) => rule.s.includes(n);
    const born = law ? (n) => law.born(n) : (n) => rule.b.includes(n);
    const cx = Math.floor(px), cy = Math.floor(py), wall = this.space;
    // inside the simulated square and the wall; memoised, since every cell is asked about up to nine times
    const memo = new Map();
    const live = (x, y) => {
      const k = key(x, y); let v = memo.get(k);
      if (v === undefined) { v = wall ? wall.inside(x, y) : Math.abs(x - cx) <= R && Math.abs(y - cy) <= R; memo.set(k, v); }
      return v;
    };
    const cand = new Map();
    for (const c of this.cells.values()) {
      if (!live(c.x, c.y)) continue;
      cand.set(key(c.x, c.y), [c.x, c.y]);
      for (const [dx, dy] of NB) { const x = c.x + dx, y = c.y + dy; if (live(x, y)) cand.set(key(x, y), [x, y]); }
    }
    const deaths = [], births = [];
    for (const [k, [x, y]] of cand) {
      const parents = [];
      for (const [dx, dy] of NB) { const c = this.cells.get(key(x + dx, y + dy)); if (c && live(c.x, c.y)) parents.push(c); }
      const cur = this.cells.get(k);
      if (cur) { if (!survives(parents.length)) deaths.push(k); }
      // A law may also let a wall of trees creep forward from its tip (law.creeps), which no neighbour count can say.
      else if (parents.length && (born(parents.length) || (law && law.creeps && law.creeps(x, y, parents, this)))) births.push({ x, y, parents });
    }
    for (const k of deaths) this._kill(k);
    this.gen++;
    this.lastBirths = [];
    for (const { x, y, parents } of births) {
      let h = 0, a = 0, w = 0; const sp = new Map(), sd = new Map();
      for (const p of parents) {
        h += p.h; a += p.a; w += p.w;
        if (p.sp) sp.set(p.sp, (sp.get(p.sp) || 0) + 1);
        if (p.sd) sd.set(p.sd, (sd.get(p.sd) || 0) + 1);
      }
      const n = parents.length;
      this._set({ x, y, born: this.gen, h: h / n, a: a / n, w: w / n, sp: top(sp), sd: top(sd) });
      this.lastBirths.push([x, y]);
    }
    return { births: births.length, deaths: deaths.length };
  }

  // Lineage around a point: count of live cells and the summed shares.
  around(px, py, r) {
    const cx = Math.floor(px), cy = Math.floor(py); let n = 0, h = 0, a = 0, w = 0;
    for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++) {
      const c = this.cells.get(key(x, y)); if (c && (!this.space || this.space.inside(x, y))) { n++; h += c.h; a += c.a; w += c.w; }
    }
    return { n, h, a, w, area: (2 * r + 1) ** 2 };
  }

  birthsNear(px, py, r) {
    let n = 0; for (const [x, y] of this.lastBirths) if (Math.abs(x - px) <= r && Math.abs(y - py) <= r) n++;
    return n;
  }

  // How many live cells descend from each seed.
  descendants() {
    const m = new Map(); for (const c of this.cells.values()) if (c.sd) m.set(c.sd, (m.get(c.sd) || 0) + 1);
    return m;
  }

  snapshotCells() { return [...this.cells.values()].map(wireCell); }
}

function top(m) { let best = 0, bn = 0; for (const [k, n] of m) if (n > bn) { bn = n; best = k; } return best; }
