// The human's body as the forest reads it: speed, turning and stillness, from the poses the client sends.
// The body plants its own seeds, by rhythm rather than by drawing lines:
//   walking steadily drops a small seed beside the path every few cells,
//   standing still plants nothing (the space closes in instead, see space.js),
//   a sharp turn (hesitation) leaves an unstable seed that can set off a chain reaction,
//   pushing against trees plants cells into them, which may clear the way or thicken it.
import { SHAPES, place } from './patterns.js';
import { hash3 } from './life.js';

const TAU = Math.PI * 2;
const angDiff = (a, b) => { let d = (a - b) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };

export const BODY_PARAMS = {
  moving: 0.4,        // cells per second: above this the body is walking
  stepCells: 4,       // a small seed every this many cells walked: the more you walk, the more trees
  pushEvery: 1.5,     // seconds of pushing against trees before the push plants a seed into them
  pushFade: 0.05,     // seconds of that pushing forgotten per second of walking free. (It used to be forgotten all at
                      // once, so only one unbroken push of 1.5 s counted: in thirteen first-person walks, that
                      // happened once. Walking in 3D slides off a trunk long before then.)
  // Being held, in first person, is not one long press against a trunk: it is running into trees again and again.
  // (Four recorded walks, 2026-11-25: sixteen to thirty-two bumps each, none longer than 0.9 s, and so not one
  // rescue.) So the time spent stopped by trees is kept, and fades slowly: a few bumps in a few seconds add up.
  // (These two fades were chosen by feeding the poses of five recorded walks back through this file: they make a
  // walker who bumps into a tree every eight seconds or so held four to six times in a walk, and pushing a seed
  // into the trees once or twice. At 0.2 and 0.15 the same walks gave one hold and no push.)
  holdFade: 0.1,      // seconds of it forgotten per second not stopped
  holdMax: 1.5,       // it never counts for more than this
  turnDeg: 100,       // a change of direction this sharp within `turnWindow` seconds is a hesitation
  turnWindow: 1.2,
  hesitateGap: 12,    // seconds between unstable seeds
};

export class Body {
  constructor(seed = 1, params = {}) {
    this.p = { ...BODY_PARAMS, ...params }; this.seed = seed;
    this.x = 0.5; this.y = 0.5; this.h = 0; this.poses = []; this.speed = 0; this.turnRate = 0; this.motionH = 0;
    this.stillSince = null; this.dist = 0; this.side = 1; this.stage = 0; this.lastHesitate = -1e9; this.n = 0;
    this.headings = []; // [t, motion heading] while moving
    this.blockedSince = null; this.wallSince = null; this.lastT = null; this.pushAcc = 0; this.episodePushes = 0;
    this.hold = 0; // seconds stopped by trees lately (see holdFade)
    this.totals = { dist: 0, stops: 0, hesitations: 0, blocked: 0, blockings: 0, pushes: 0, frees: 0, pushFrees: 0 };
    this.since = { dist: 0, stops: 0, hesitations: 0, blocked: 0, blockings: 0, pushes: 0 }; // since the kin last foraged
  }

  dwell(t) { return this.stillSince === null ? 0 : t - this.stillSince; }
  blockedFor(t) { return this.blockedSince === null ? 0 : t - this.blockedSince; }
  // How much the trees have been stopping them lately, in seconds (bumps add up; walking free it fades).
  heldFor() { return this.hold; }

  // t in seconds; blocked: the human is trying to walk but trees stand in every direction they push;
  // wall: they are pushing against the wall of the space. Both plant push seeds; only trees hold the human
  // (so only trees count as being held, call for the kin's rescue, or make the wall press at full force at once).
  // Returns the seeds the body plants now: [{ kind, label, cells }]
  update(x, y, h, t, blocked = false, wall = false) {
    const p = this.p, out = [];
    const dt0 = this.lastT === null ? 0 : Math.min(1, t - this.lastT); this.lastT = t;
    if (blocked || wall) {
      if (wall) {
        if (this.blockedSince !== null) { this.totals.frees++; if (this.episodePushes > 0) this.totals.pushFrees++; this.blockedSince = null; }
        this.wallSince ??= t;
        this.hold = Math.max(0, this.hold - dt0 * p.holdFade);
      } else {
        this.wallSince = null;
        this.hold = Math.min(p.holdMax, this.hold + dt0);
        if (this.blockedSince === null) { this.blockedSince = t; this.totals.blockings++; this.since.blockings++; this.episodePushes = 0; }
        this.totals.blocked += dt0; this.since.blocked += dt0;
      }
      // pushing is not standing still (though pushing on one spot covers no ground: see space.js)
      this.stillSince = null; this.stage = 0;
      this.x = x; this.y = y; this.h = h; this.speed = 0; this.poses = [[t, x, y]];
      // Pushing plants a few cells into the trees ahead. In the Game of Life a crowded cell dies, so this can
      // break the thicket open, or feed it into something bigger. The body cannot know which.
      this.pushAcc += dt0;
      if (this.pushAcc >= p.pushEvery) {
        this.pushAcc = 0; this.totals.pushes++; this.since.pushes++; this.episodePushes++;
        const tx = Math.floor(x + Math.cos(h) * 2), ty = Math.floor(y + Math.sin(h) * 2), cells = [];
        const px = Math.floor(x), py = Math.floor(y);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const cx = tx + dx, cy = ty + dy;
          if ((cx !== px || cy !== py) && this.rand(100) < 40) cells.push([cx, cy]);
        }
        if (cells.length) out.push({ kind: 'push', label: wall ? '推墙' : '推', cells });
      }
      return out;
    }
    if (this.blockedSince !== null) { this.totals.frees++; if (this.episodePushes > 0) this.totals.pushFrees++; } // walking again
    this.blockedSince = null; this.wallSince = null; this.pushAcc = Math.max(0, this.pushAcc - dt0 * p.pushFade);
    this.hold = Math.max(0, this.hold - dt0 * p.holdFade);
    const step = Math.hypot(x - this.x, y - this.y);
    this.x = x; this.y = y; this.h = h;
    this.poses.push([t, x, y]); while (this.poses.length && this.poses[0][0] < t - 0.6) this.poses.shift();
    const [t0, x0, y0] = this.poses[0], dt = t - t0;
    this.speed = dt > 0.05 ? Math.hypot(x - x0, y - y0) / dt : this.speed;
    const moving = this.speed > p.moving;

    if (moving) {
      if (step < 2) { this.dist += step; this.totals.dist += step; this.since.dist += step; }
      const mh = Math.atan2(y - y0, x - x0);
      const prev = this.motionH; this.motionH = mh;
      this.turnRate = 0.8 * this.turnRate + 0.2 * Math.abs(angDiff(mh, prev)) / Math.max(dt, 0.05);
      this.headings.push([t, mh]); while (this.headings.length && this.headings[0][0] < t - p.turnWindow) this.headings.shift();
      if (this.stillSince !== null) { this.stillSince = null; this.stage = 0; }
      // hesitation: the way you are going now against the way you were going a moment ago
      const old = this.headings[0];
      if (old && t - old[0] > 0.5 && Math.abs(angDiff(mh, old[1])) > (p.turnDeg * Math.PI) / 180 && t - this.lastHesitate > p.hesitateGap) {
        this.lastHesitate = t; this.totals.hesitations++; this.since.hesitations++; this.headings = [];
        const side = this.perp(4 * this.side);
        out.push({ kind: 'hesitate', label: '犹豫', cells: place(SHAPES.rpentomino, x + side[0], y + side[1], this.rand(4)) });
      }
      // walking: a small seed beside and a little behind
      if (this.dist >= p.stepCells) {
        this.dist -= p.stepCells; this.side = -this.side;
        const r = this.rand(100), name = r < 70 ? 'ltromino' : r < 90 ? 'blinker' : 'ttetromino';
        const f = [Math.cos(mh), Math.sin(mh)], s = this.perp(2.5 * this.side);
        out.push({ kind: 'walk', label: '步行', cells: place(SHAPES[name], x - f[0] * 1.5 + s[0], y - f[1] * 1.5 + s[1], this.rand(4)) });
      }
    } else {
      this.turnRate *= 0.8;
      if (this.stillSince === null) { this.stillSince = t; this.stage = 0; this.counted = false; }
      // Standing still plants nothing: its consequence is that the space closes in (sim/space.js).
      // A stop counts once it lasts; turning round on the spot passes through a moment of stillness too.
      if (!this.counted && this.dwell(t) >= 0.8) { this.counted = true; this.totals.stops++; this.since.stops++; }
    }
    // never plant on the cell the human stands on
    const px = Math.floor(x), py = Math.floor(y);
    for (const s of out) s.cells = s.cells.filter(([cx, cy]) => Math.abs(cx - px) > 1 || Math.abs(cy - py) > 1);
    return out.filter((s) => s.cells.length);
  }

  perp(d) { const h = this.motionH; return [-Math.sin(h) * d, Math.cos(h) * d]; }
  rand(n) { return hash3(this.seed, this.n++, 0x77) % n; }

  takeSince() { const s = this.since; this.since = { dist: 0, stops: 0, hesitations: 0, blocked: 0, blockings: 0, pushes: 0 }; return s; }
}
