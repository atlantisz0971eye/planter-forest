// The secret law. Neither the human nor the kin is told it exists.
//
// It holds the rules the forest grows by and the laws of the wall, and it shifts them against whatever the human and
// the kin have lately been getting away with:
//   pushing that frees the human, or rescues that work   -> crowded trees learn to survive, so sowing into a thicket thickens it
//   roaming wide, so the wall hardly presses             -> it takes more roaming before the wall lets up
//   sowing at the wall to make room                      -> sowing at the wall makes less room
//   the space growing                                    -> the wall closes faster
//   a sparse forest, walked through freely                -> more trees are born
// It is a bounded adversary: it only watches for the first minute, every lever has a limit, and when the space is about
// to collapse it lets go (but not again straight away).
//
// The growth rules are probabilities per neighbour count (pBirth[n], pSurvive[n]), starting from Conway's B3/S23,
// so the law drifts the forest's character gradually rather than switching rules.
//
// It also watches how the human moves and tries to predict it. It can counter a strategy; it cannot counter someone
// with none. While the human stays unpredictable to it, a door manifests somewhere, faintly at first. Walking through
// it ends the walk and reveals the law (reveal()). An imp keeps the door: it jumps away when the human comes near,
// drifts back to the wall to lure them when it is far out of reach, and is sometimes too late to jump (see tickDoor()).
import { rng } from './learn.js';

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const r2 = (v) => Math.round(v * 100) / 100;
const TAU = Math.PI * 2;

export const LAW_PARAMS = {
  // ---- how the forest grows (2026-11-24, for the first-person game: a maze of slow walls, not Conway's flicker).
  // Trees stand in lines that last (a tree with 1-4 neighbours lives), a line creeps forward from its tip, and a
  // slow erosion keeps the whole at a steady density, so there is always a way through. See apply() and creeps().
  // Tried against the real sim: density holds near 0.25, 96-99% of the open ground stays reachable, and about 6% of
  // the trees change per generation (Conway: 83%). Conway itself is still there as config rule 'conway'.
  density: 0.24,      // share of the space the forest settles at
  erode0: 0.008,      // chance per generation that a tree dies, at that density...
  erodeK: 0.4,        // ...rising by this much per unit of density above it (and falling below)
  erodeW: [2, 0.2, 1.5, 3], // how hard erosion bites a tree with 1, 2, 3, 4 neighbours: tips and knots go first,
                            // the middle of a wall hardly at all
  sprout0: 0.03, sproutK: 0.3, // chance of a birth among exactly 3 neighbours, falling as the forest fills
  creep0: 0.15, creepK: 1.2,   // chance per generation that a wall grows one tree from its tip, likewise
  period: 10,         // generations between judgements (a generation now takes about a second)
  // lever limits
  crowdMax: 0.7, fertilityMax: 0.6, spreadMax: 1.8, edgeMin: 0.4, areaMin: 0.6, shrinkMax: 1.6,
  // how far one judgement moves a lever
  step: 0.15,
  relax: 0.05,        // untouched levers drift back this fraction of the way each judgement
  mercy: 0.25,        // and this fraction when the human is nearly crushed
  // prediction and the door
  symbolEvery: 1,     // seconds per movement symbol
  minSymbols: 30,     // the law must have watched this long before it can be surprised
  surpriseAlpha: 0.08,// smoothing of unpredictability (about 12 symbols)
  doorAt: 0.55,       // unpredictability above which the door draws near (aimless wandering scores about 0.6-0.9;
                      // pacing, circling or a square route 0.1-0.4; walking straight or standing near 0)
  // The door is the law showing itself (the author, 2026-11-25: the door is the rule of this game made manifest: what
  // people take, in the thing they made, for an intelligence, secret and sacred). So it no longer comes for the
  // unpredictable, which in first person was everybody, forty-seven seconds in, every walk. It comes when the law
  // acts: each judgement in which the law changes itself stirs the door for doorStir seconds, during which it grows
  // more manifest; left alone it fades. A law that has no cause to act keeps its door to itself.
  doorStir: 10, doorStirMax: 25,   // seconds of growing per judgement that changed the law, and the most that can be owed
  doorRise: 0.08, doorFade: 0.03,  // per second (0.035 and 0.05 when it followed unpredictability)
  doorEnter: 0.5,     // how manifest the door must be to be walked through
  doorReach: 0.9,     // cells
  // the imp
  fleeRadius: 4.5,    // cells: come this near, and it means to jump away
  quickDelay: [0.15, 0.5], // seconds it takes to jump when it is quick
  lateDelay: [2.0, 3.5],   // and when it is late (time enough to reach it, if the way is clear)
  lateBase: 0.15, lateGrow: 0.07, lateMax: 0.6, // chance of being late: grows with every jump, as it tires
  lureFar: 14,        // cells: farther than this from the human, it drifts back to draw them on
  lureBeyond: 2.5,    // or this far beyond the wall
  lureSpeed: 0.9,     // cells per second
  warmup: 60,         // generations the law only watches before it first acts
  mercyAbove: 1,      // it lets go only when the space is within this many cells of collapse
  mercyEvery: 3,      // and then not again for this many judgements
};

const CONWAY_B = [0, 0, 0, 1, 0, 0, 0, 0, 0];
const CONWAY_S = [0, 0, 1, 1, 0, 0, 0, 0, 0];

export class Law {
  constructor({ seed = 1, params = {} } = {}) {
    this.p = { ...LAW_PARAMS, ...params };
    this.random = rng(seed ^ 0x5ec2e7);
    this.lever = { crowd: 0, fertility: 0, spread: 1, edge: 1, area: 1, shrink: 1 };
    this.pBirth = [...CONWAY_B]; this.pSurvive = [...CONWAY_S];
    this.history = []; // every change it made: { gen, lever, from, to, because }
    this.win = this.freshWindow(); this.mark = null; this.lastJudged = 0;
    // prediction
    this.symbols = []; this.counts = new Map(); this.lastSymbolT = null; this.symbolFrom = null;
    this.U = 0; this.seen = 0;
    this.stir = 0; // seconds for which the door will go on growing (see doorStir)
    // the door
    this.door = null; // { x, y, m }
    this.imp = { jumps: 0, pending: null, lureOffset: null, luring: false }; this.events = []; this.lastMercy = -1e9;
    this.over = 0; this.pCreep = 0; // how far the forest is above its density, and the chance a wall creeps
    this.apply();
  }

  freshWindow() { return { ticks: 0, pressure: 0, blocked: 0, near: 0 }; }

  // ---------- growth ----------
  // The server tells the law how full the space is (live cells / area) before every generation.
  regulate(density) {
    // the fertility lever also raises the density the forest settles at
    this.over = density - (this.p.density + 0.1 * this.lever.fertility);
    this.apply();
  }

  apply() {
    const { crowd, fertility } = this.lever, p = this.p, over = this.over;
    const e = clamp(p.erode0 + p.erodeK * over, 0.003, 0.4);
    const keep = (n) => (n >= 1 && n <= 4 ? clamp(1 - e * p.erodeW[n - 1], 0, 1) : 0);
    // crowd: crowded trees learn to survive. fertility: more trees are born.
    this.pSurvive = CONWAY_S.map((_, n) => clamp(keep(n) + crowd * ([0, 0, 0, 0, 1, 0.8, 0.5, 0.3, 0.2][n]), 0, 1));
    const sprout = clamp(p.sprout0 - p.sproutK * over, 0.01, 1);
    this.pBirth = CONWAY_B.map((v, n) => clamp(v * sprout + fertility * ([0, 0, 0.06, 0, 0.3, 0, 1, 0, 0][n]), 0, 1));
    this.pCreep = clamp((p.creep0 - p.creepK * over) * (1 + fertility), 0, 1);
  }
  born(n) { const p = this.pBirth[n]; return p >= 1 || (p > 0 && this.random() < p); }
  survives(n) { const p = this.pSurvive[n]; return p >= 1 || (p > 0 && this.random() < p); }

  // A wall creeps: an empty cell whose only neighbour is the tip of a straight run of two or more trees may join
  // the run. It never grows into a cell that touches anything else, so walls stop one step short of each other
  // and the gaps between them stay open.
  creeps(x, y, parents, world) {
    if (parents.length !== 1 || this.pCreep <= 0) return false;
    const tip = parents[0], dx = x - tip.x, dy = y - tip.y;
    if (dx && dy) return false;
    if (!world.get(tip.x - dx, tip.y - dy)) return false;
    return this.random() < this.pCreep;
  }

  // the wall's laws, as multipliers on space.js's parameters
  spaceMods() { const l = this.lever; return { shrink: l.shrink, spreadK: l.spread, edge: l.edge, area: l.area }; }

  // ---------- watching ----------
  // ctx: { gen, now, body, space, kin }
  observe(ctx) {
    const { body, space, kin, now } = ctx, w = this.win;
    w.ticks++; w.pressure += space.pressure || 0; w.blocked += body.heldFor() > 0.35 ? 1 : 0; w.near += kin.near || 0;
    this.watchMovement(body, now);
    const events = [];
    if (!this.mark) this.mark = this.snapshot(ctx);
    if (ctx.gen - this.lastJudged >= this.p.period) {
      if (ctx.gen < this.p.warmup) { this.win = this.freshWindow(); this.mark = this.snapshot(ctx); } // only watching yet
      else events.push(...this.judge(ctx));
      this.lastJudged = ctx.gen;
    }
    return events;
  }

  snapshot({ body, space, kin }) {
    return { pushFrees: body.totals.pushFrees, freed: kin.rescues.freed, failed: kin.rescues.failed, gained: space.stat.gained, edgeGained: space.stat.edgeGained, rEq: space.rEq() };
  }

  judge(ctx) {
    const { space, gen } = ctx, p = this.p, w = this.win, now = this.snapshot(ctx), was = this.mark;
    const d = (k) => now[k] - was[k];
    const avgP = w.pressure / Math.max(1, w.ticks), blockedFrac = w.blocked / Math.max(1, w.ticks), near = w.near / Math.max(1, w.ticks);
    const touched = new Set(), events = [];
    const move = (lever, delta, because) => {
      const lim = { crowd: [0, p.crowdMax], fertility: [0, p.fertilityMax], spread: [1, p.spreadMax], edge: [p.edgeMin, 1], area: [p.areaMin, 1], shrink: [1, p.shrinkMax] }[lever];
      const from = this.lever[lever], to = clamp(from + delta, lim[0], lim[1]);
      touched.add(lever); if (Math.abs(to - from) < 1e-6) return;
      this.lever[lever] = to; events.push({ gen, lever, from: r2(from), to: r2(to), because });
    };
    const nearlyCrushed = space.rEq() < space.p.rMin + p.mercyAbove && gen - this.lastMercy >= p.mercyEvery * p.period;
    if (nearlyCrushed) {
      this.lastMercy = gen;
      for (const k of Object.keys(this.lever)) {
        const base = k === 'crowd' || k === 'fertility' ? 0 : 1, from = this.lever[k], to = from + (base - from) * p.mercy;
        if (Math.abs(to - from) > 0.005) { this.lever[k] = to; events.push({ gen, lever: k, from: r2(from), to: r2(to), because: 'mercy' }); }
      }
    } else {
      if (d('pushFrees') >= 1) move('crowd', p.step, 'push');
      if (d('freed') >= 1 && d('freed') >= d('failed')) move('crowd', p.step * 0.8, 'rescue');
      if (avgP < 0.25 && w.ticks > 5) move('spread', p.step, 'roam');
      if (d('gained') > 15 && d('edgeGained') / Math.max(1e-6, d('gained')) > 0.5) { move('edge', -p.step, 'edge'); move('area', -p.step / 3, 'edge'); }
      if (d('rEq') > 1) move('shrink', p.step * 0.7, 'grow');
      if (blockedFrac < 0.1 && near < 25) move('fertility', p.step, 'sparse');
      for (const k of Object.keys(this.lever)) if (!touched.has(k)) {
        const base = k === 'crowd' || k === 'fertility' ? 0 : 1; this.lever[k] += (base - this.lever[k]) * p.relax;
      }
    }
    this.apply();
    this.history.push(...events);
    // the law has changed itself: for a while, it shows
    if (events.length) { this.stir = Math.min(p.doorStirMax, this.stir + p.doorStir); this.events.push({ t: 'door', what: 'stirred', by: events.map((e) => e.because).filter((b, i, a) => a.indexOf(b) === i).join('+') }); }
    this.win = this.freshWindow(); this.mark = now;
    return events;
  }

  // ---------- prediction ----------
  // Once a second the human's movement becomes a symbol: one of eight headings, or still. An order-2 Markov model
  // learns what usually follows what; its surprise at each new symbol, smoothed, is how unpredictable the human is to it.
  watchMovement(body, now) {
    const p = this.p;
    if (this.lastSymbolT === null) { this.lastSymbolT = now; this.symbolFrom = [body.x, body.y]; return; }
    if (now - this.lastSymbolT < p.symbolEvery) return;
    const dx = body.x - this.symbolFrom[0], dy = body.y - this.symbolFrom[1];
    const sym = Math.hypot(dx, dy) < 0.5 * p.symbolEvery ? 8 : ((Math.round((Math.atan2(dy, dx) / TAU) * 8) % 8) + 8) % 8;
    this.lastSymbolT = now; this.symbolFrom = [body.x, body.y];
    this.learnSymbol(sym);
  }

  learnSymbol(sym) {
    const s = this.symbols;
    if (s.length >= 2) {
      const key = s[s.length - 2] * 9 + s[s.length - 1];
      let c = this.counts.get(key); if (!c) { c = new Float64Array(9); this.counts.set(key, c); }
      const total = c.reduce((a, b) => a + b, 0);
      const surprise = -Math.log2((c[sym] + 0.5) / (total + 4.5)) / Math.log2(9);
      this.seen++;
      if (this.seen >= this.p.minSymbols) this.U += this.p.surpriseAlpha * (clamp(surprise, 0, 1.5) - this.U);
      c[sym] += 1;
      for (const v of this.counts.values()) for (let i = 0; i < 9; i++) v[i] *= 0.995; // it forgets slowly, so old habits fade
    }
    s.push(sym); if (s.length > 4) s.shift();
  }

  // ---------- the door, and the imp in it ----------
  // The door appears while the law is stirred (it has just changed itself: judge()) and fades when it is not. (U, above,
  // is still measured and shown to the designer, but decides nothing now.) Where it stands is the imp's game:
  //   come near it, and it jumps away, to the far side of the space, by the wall;
  //   let it fall far out of reach, and it drifts back towards the wall nearest you, to draw you on;
  //   but it is not always quick enough: each time it is about to jump it may be late (more often the more it has
  //   jumped already, as it tires), and then you can reach it.
  // Returns 'enter' when the human walks through it.
  tickDoor(dt, body, space, now) {
    const p = this.p, rising = this.stir > 0, imp = this.imp;
    if (rising) this.stir = Math.max(0, this.stir - dt);
    if (!this.door && rising) {
      // somewhere away from the human, often beyond the wall
      for (let tries = 0; tries < 20; tries++) {
        const a = this.random() * TAU, dist = space.rEq() * (0.7 + 0.9 * this.random());
        const x = space.cx + Math.cos(a) * dist, y = space.cy + Math.sin(a) * dist;
        if (Math.hypot(x - body.x, y - body.y) >= 8) { this.door = { x, y, m: 0 }; break; }
      }
    }
    if (!this.door) return null;
    const d = this.door;
    d.m = clamp(d.m + (rising ? p.doorRise : -p.doorFade) * dt, 0, 1);
    if (d.m <= 0) { this.door = null; imp.pending = null; return null; }
    const dist = Math.hypot(body.x - d.x, body.y - d.y);
    if (d.m >= p.doorEnter && dist <= p.doorReach) return 'enter';

    if (imp.pending) {
      if (now >= imp.pending.at) {
        if (dist <= p.fleeRadius * 1.6) this.jump(body, space, imp.pending.late);
        imp.pending = null;
      }
    } else if (dist < p.fleeRadius && d.m >= p.doorEnter * 0.6) {
      // the human is close: the imp means to jump, but may be late
      const late = this.random() < this.pLate();
      const [lo, hi] = late ? p.lateDelay : p.quickDelay;
      imp.pending = { at: now + lo + (hi - lo) * this.random(), late };
      if (late) this.events.push({ t: 'imp', what: 'late', jumps: imp.jumps });
    } else {
      // out of reach: drift back towards the wall nearest the human, to draw them on
      const beyond = Math.hypot(d.x - space.cx, d.y - space.cy) - space.radiusAt(Math.atan2(d.y - space.cy, d.x - space.cx));
      if (dist > p.lureFar || beyond > p.lureBeyond) {
        if (imp.lureOffset === null) imp.lureOffset = (this.random() - 0.5) * 1.4; // not straight at you: off to one side
        const a = Math.atan2(body.y - space.cy, body.x - space.cx) + imp.lureOffset, r = Math.max(1, space.radiusAt(a) - 1);
        const tx = space.cx + Math.cos(a) * r, ty = space.cy + Math.sin(a) * r, gap = Math.hypot(tx - d.x, ty - d.y);
        if (gap > 0.05) { const step = Math.min(gap, p.lureSpeed * dt); d.x += ((tx - d.x) / gap) * step; d.y += ((ty - d.y) / gap) * step; }
        imp.luring = true;
      } else { imp.luring = false; imp.lureOffset = null; }
    }
    return null;
  }

  // chance that the imp is too late this time
  pLate() { const p = this.p; return Math.min(p.lateMax, p.lateBase + p.lateGrow * this.imp.jumps); }

  // away to the far side of the space, just inside the wall
  jump(body, space, wasLate) {
    const d = this.door, from = { x: r2(d.x), y: r2(d.y) }, base = Math.atan2(body.y - space.cy, body.x - space.cx) + Math.PI;
    for (let tries = 0; tries < 20; tries++) {
      const a = base + (this.random() - 0.5) * Math.PI * 0.7, r = Math.max(1, space.radiusAt(a) - 1 - this.random() * 2);
      const x = space.cx + Math.cos(a) * r, y = space.cy + Math.sin(a) * r;
      if (Math.hypot(x - body.x, y - body.y) >= Math.min(8, space.rEq()) || tries === 19) { d.x = x; d.y = y; break; }
    }
    this.imp.jumps++; this.imp.lureOffset = null; d.jumpFrom = from;
    this.events.push({ t: 'imp', what: wasLate ? 'jumped late' : 'jumped', from, to: { x: r2(d.x), y: r2(d.y) }, jumps: this.imp.jumps });
  }

  // what the imp did since last asked (for the secret log)
  takeEvents() { const e = this.events; this.events = []; return e; }

  // the cells the door stands on: no tree may grow there
  doorCells() { if (!this.door) return []; const x = Math.floor(this.door.x), y = Math.floor(this.door.y); return [[x, y], [x, y - 1]]; }

  // jumpFrom is sent once, on the tick the imp jumps, so a renderer can show where it vanished from
  wireDoor() {
    if (!this.door) return { m: 0 };
    const w = { x: r2(this.door.x), y: r2(this.door.y), m: r2(this.door.m) };
    if (this.door.jumpFrom) { w.jumpFrom = this.door.jumpFrom; delete this.door.jumpFrom; }
    return w;
  }

  // ---------- for the designer (debug) and for the one who reaches the door ----------
  state() {
    return {
      lever: Object.fromEntries(Object.entries(this.lever).map(([k, v]) => [k, r2(v)])),
      pBirth: this.pBirth.map(r2), pSurvive: this.pSurvive.map(r2), U: r2(this.U), seen: this.seen, stir: r2(this.stir),
      door: this.door ? { x: r2(this.door.x), y: r2(this.door.y), m: r2(this.door.m) } : { m: 0 },
      imp: { jumps: this.imp.jumps, pLate: r2(this.pLate()), pending: this.imp.pending ? (this.imp.pending.late ? 'late' : 'quick') : null, luring: this.imp.luring },
      history: this.history.slice(-30),
    };
  }

  reveal() { return { lever: this.state().lever, pBirth: this.pBirth.map(r2), pSurvive: this.pSurvive.map(r2), history: this.history, impJumps: this.imp.jumps }; }
}
