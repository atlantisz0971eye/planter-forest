// The space the human and the kin share: a closed wall around a fixed centre (where the walk began).
// The human walks inside it. Nothing exists beyond the wall: no trees, no ground to come back to.
//
// Its shape is a radius in each of `n` directions. Every seed sown (by the human's walking or pushing, or by the
// kin's sentences) pushes the wall out in the direction it was sown, by an area proportional to the cells sown,
// so the shape is the history of where they planted. Ground the wall is pushed out over is bare: only what is sown
// there will grow.
// A seed pushes the wall more the nearer to the wall it is sown, so room is made at the edge, not in the middle.
// The wall closes in with a pressure that follows how little ground the human's recent path covers: standing,
// being held, pacing or circling on one spot all press; crossing the space does not. Trees that the closing wall passes over
// are not destroyed: they are pressed inward against the wall, so the forest thickens as the space narrows.
// If the space closes to `rMin` (as the radius of a circle of the same area), the walk is lost.

const TAU = Math.PI * 2;
const r2 = (v) => Math.round(v * 100) / 100;

export const SPACE_PARAMS = {
  n: 64,            // directions
  r0: 16,           // starting radius, cells
  rMin: 3,          // the walk ends when the space is this small (equivalent radius)
  rMax: 48,         // the wall can be pushed no further than this from the centre
  shrink: 0.3,      // cells of radius lost per second while the human is still or held
  grace: 1.5,       // seconds of stillness before the wall starts to close
  areaPerCell: 1.2, // area of room made by each cell sown at the wall (see reach())
  spread: 2,        // how wide (in directions) one seed pushes the wall
  // pressure: the wall closes harder the less ground the human's recent path covers
  window: 10,       // seconds of path that count
  spreadK: 0.4,     // a path whose spread reaches this fraction of the space's radius (or of r0, if larger) feels no pressure
  spreadCap: 0.6,   // but never more than this fraction of the space's own radius
  // reach: a seed pushes the wall more the nearer to it it is sown
  edgeMin: 0.2,     // times areaPerCell, for a seed sown at the centre
  edgeMax: 1.5,     // times areaPerCell, for a seed sown at the wall
  edgePow: 2,
  edgeFrom: 0.85,   // sown beyond this share of the way to the wall counts, for the secret law, as sown "at the wall".
                    // (It was 0.7. Half of a disc lies beyond 0.7 of its radius, so plain walking about counted as
                    // working the wall, and the law answered it at almost every judgement of every recorded walk.)
  // The kin and the human finding each other (sim/kin.js, listen()). Until 2026-11-24 nothing ever gave the space
  // back except seeds, and in thirteen recorded walks it only ever shrank: a countdown. Now it also breathes with
  // whether the human comes to what the kin sows.
  answerRelief: 1.0, // cells every radius gains when the human comes to a sowing, in a small space...
  reliefFull: 22,    // ...less in a larger one, and nothing at this radius
  missStep: 0.4,     // cells every radius loses when a sowing is left unanswered
};

export class Space {
  constructor(params = {}) {
    this.p = { ...SPACE_PARAMS, ...params };
    this.cx = params.cx ?? 0.5; this.cy = params.cy ?? 0.5;
    this.r = new Float64Array(this.p.n).fill(this.p.r0);
    this.peak = this.rEq();
    this.trail = []; this.pressure = 0; this.spreadR = 0; // [t, x, y] of the human's recent path
    this.mods = { shrink: 1, spreadK: 1, edge: 1, area: 1 }; // set by the secret law; nobody is told
    this.stat = { gained: 0, edgeGained: 0 };                // room made, and how much of it was made at the wall
    this.owed = 0;                                           // radius to give or take at the next update (see ease())
  }

  get dTheta() { return TAU / this.p.n; }

  radiusAt(theta, r = this.r) {
    const n = this.p.n, u = (((theta / TAU) % 1) + 1) % 1 * n, i = Math.floor(u) % n, f = u - Math.floor(u);
    return r[i] * (1 - f) + r[(i + 1) % n] * f;
  }

  // A point (continuous coordinates) inside the wall.
  contains(x, y, r = this.r, margin = 0) {
    const dx = x - this.cx, dy = y - this.cy;
    return Math.hypot(dx, dy) <= this.radiusAt(Math.atan2(dy, dx), r) - margin;
  }

  // A cell, by its centre.
  inside(x, y, r = this.r) { return this.contains(x + 0.5, y + 0.5, r); }

  area() { let a = 0; for (const v of this.r) a += 0.5 * v * v; return a * this.dTheta; }
  rEq() { return Math.sqrt(this.area() / Math.PI); }
  collapsed() { return this.rEq() <= this.p.rMin; }

  // How much a seed sown at distance d from the centre pushes the wall, where the wall there is at R:
  // little from the middle, most from the wall itself. Only by going to the edge does one make room.
  reach(d, R) {
    const { edgeMin, edgePow } = this.p, edgeMax = Math.max(edgeMin, this.p.edgeMax * this.mods.edge), f = Math.min(1.2, d / Math.max(R, 1));
    return edgeMin + (edgeMax - edgeMin) * Math.pow(f, edgePow);
  }

  // The human came to what the kin sowed, or let it go unanswered: the wall gives way a little all round, or comes
  // in a little. Applied at the next update(), so that trees the wall passes over are pressed inward like any others.
  ease(came) {
    const p = this.p;
    this.owed += came ? p.answerRelief * Math.max(0, 1 - this.rEq() / p.reliefFull) : -p.missStep;
  }

  // Push the wall out where these cells were sown. judged: whether the secret law counts this sowing when it decides
  // that someone is making room at the wall and should be answered (it counts the human's; the kin's it lets be,
  // or it would spend the walk undoing what she does to hold the fog off them).
  expand(cells, judged = true) {
    const { n, spread, areaPerCell, rMax } = this.p, dT = this.dTheta, k = Math.ceil(spread * 2);
    let wsum = 0; const w = []; for (let j = -k; j <= k; j++) { const v = Math.exp(-(j * j) / (2 * spread * spread)); w.push(v); wsum += v; }
    for (const [x, y] of cells) {
      const dx = x + 0.5 - this.cx, dy = y + 0.5 - this.cy, th = Math.atan2(dy, dx), c = Math.round((((th / TAU) % 1) + 1) % 1 * n);
      const R = this.radiusAt(th), dist = Math.hypot(dx, dy), area = areaPerCell * this.mods.area * this.reach(dist, R);
      if (judged) { this.stat.gained += area; if (dist / Math.max(R, 1) > this.p.edgeFrom) this.stat.edgeGained += area; }
      for (let j = -k; j <= k; j++) {
        const i = (((c + j) % n) + n) % n;
        this.r[i] = Math.min(rMax, this.r[i] + (area * w[j + k]) / wsum / (Math.max(this.r[i], 1) * dT));
      }
    }
    this.peak = Math.max(this.peak, this.rEq());
  }

  // Pressure, 0 to 1: how hard the wall closes in. It follows how little ground the human has covered lately:
  // the spread (radius of gyration) of their path over the last `window` seconds, against the size of the space.
  // Standing still, pacing, or circling on one spot all cover little ground; crossing the space covers a lot.
  // Standing still (or being held) for longer than `grace` is full pressure at once.
  pressureNow(body, now) {
    const tr = this.trail, p = this.p;
    const still = Math.max(body.dwell(now), body.blockedFor(now)) > p.grace ? 1 : 0;
    if (tr.length < 2 || tr[tr.length - 1][0] - tr[0][0] < p.window * 0.3) return still; // too little path yet to judge
    let mx = 0, my = 0; for (const [, x, y] of tr) { mx += x; my += y; } mx /= tr.length; my /= tr.length;
    let s = 0; for (const [, x, y] of tr) s += (x - mx) ** 2 + (y - my) ** 2;
    this.spreadR = Math.sqrt(s / tr.length);
    // How much ground counts as enough: measured against the space, but never against less than the starting space
    // (otherwise, as the wall closed, a small circle would come to look like covering the whole space), and never more
    // than a small room allows (otherwise, once the space was small, no walking at all could ease the pressure).
    const need = Math.min(p.spreadK * this.mods.spreadK * Math.max(this.rEq(), p.r0), p.spreadCap * this.rEq());
    const covered = Math.min(1, Math.max(0, 1 - this.spreadR / Math.max(need, 0.5)));
    return Math.max(still, covered);
  }

  // Close in by the pressure. Returns the radii before closing, so the world can press inward the trees the
  // wall has passed over.
  update(dt, body, now) {
    const old = Float64Array.from(this.r);
    this.trail.push([now, body.x, body.y]);
    while (this.trail.length && this.trail[0][0] < now - this.p.window) this.trail.shift();
    this.pressure = this.pressureNow(body, now);
    if (this.pressure > 0) for (let i = 0; i < this.r.length; i++) this.r[i] = Math.max(0.5, this.r[i] - this.p.shrink * this.mods.shrink * this.pressure * dt);
    if (this.owed) {
      for (let i = 0; i < this.r.length; i++) this.r[i] = Math.min(this.p.rMax, Math.max(0.5, this.r[i] + this.owed));
      this.owed = 0; this.peak = Math.max(this.peak, this.rEq());
    }
    return old;
  }

  wire() {
    return {
      cx: r2(this.cx), cy: r2(this.cy), r: Array.from(this.r, r2), rEq: r2(this.rEq()), min: this.p.rMin, max: this.p.rMax,
      pressure: r2(this.pressure), spread: r2(this.spreadR),
    };
  }
}
