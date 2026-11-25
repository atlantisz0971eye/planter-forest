// The kin: Yasmine's mind (learn.js) living in the forest.
//
// Who may change what (the same boundary as Jasmine and Yasmine):
//   - the mind's feelings, energy, memory and concepts are computed by learn.js only;
//   - the language model only reads how the mind feels and answers with sentences and a direction;
//   - code decides when and where to plant, from the mind's state; the kin can only change the forest, never the human.
//
// One mind moment per generation:
//   features of the human's walk -> mind.perceive -> surprise, concepts (GNG), PAD, energy
//   arousal builds an urge to plant; dominance sets how close to the human's path it plants;
//   hunger (low energy) sends it foraging for sentences;
//   a concept that is forgotten makes its species wither.
//
// The entanglement. Nobody controls the forest; everyone can only sow, and the rules decide:
//   the human's walking plants trees, and pushing against trees plants cells into them;
//   when the human is held, the kin's urge rises and it sows its sentences into the trees in front of them,
//     aimed by dominance (sure: on target; unsure: scattered) and dense or sparse by displeasure or pleasure;
//   a crowded cell dies in the Game of Life, so any seed may clear the way or grow into more trees;
//   if the human walks free soon after a rescue seed, the kin is fed (a sentence of witness) and content;
//     if not, it is disappointed, frustration builds, arousal rises and it sows faster and more wildly.
//   Who freed the human (their push, the kin's seed, or the forest's own change) is never settled.
import { Mind, rng } from './learn.js';
import { textPattern, place } from './patterns.js';
import { forage } from './llm.js';

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const r3 = (v) => Math.round(v * 1000) / 1000;
const FEATURES = 14, FACT_DIM = 32; // what the mind senses each moment (see features()), and learn.js's text vector size

const WITNESS = {
  zh: (t) => `「${t}」种下之后，人从树丛里走了出来。`,
  en: (t) => `After "${t}" was sown, the human walked out of the thicket.`,
};

export const KIN_PARAMS = {
  urgeBase: 0.03, urgeArousal: 0.15, // urge gained per moment; planting at 1
  plantCost: 0.01,                   // energy spent per sentence sown
  forageGapMs: 15000,                // at least this long between calls to the model
  forageHunger: 0.3,                 // forage when this hungry, or when there is nothing left to sow
  witherProb: 0.05,                  // per generation, for each cell of a forgotten species
  nearD: 4, farD: 14,                // planting distance at full and at no dominance
  rescueDelay: 0.7,                  // seconds the human must be held before the kin tries to free them
                                     // (1.0 until 2026-11-24: in first person nobody leans on a tree that long. See body.js.)
  urgeRescue: 0.12,                  // extra urge per moment while the human is held (a rescue seed every few seconds)
  rescueForageGapMs: 6000,           // it forages sooner when it has nothing to sow and the human is held
  rescueWindow: 10,                  // generations for the human to walk free before a rescue counts as failed
  rescueScatter: 3,                  // cells of aim error at no dominance
  // breath: when the space is close to collapse, the kin sows faster, and at the wall, to give the human room
  breathAt: 8,                       // equivalent radius below which it starts (danger rises to 1 at the space's minimum)
  urgeBreath: 0.25,                  // extra urge per moment at full danger
  breathForageGapMs: 6000,           // and it forages sooner
  mind: { eBase: 0.0015, eFact: 0.1 }, // overrides of learn.js MIND_PARAMS, tuned to a 2 Hz forest
  // What feeds her (2026-11-24). It used to be the sentences themselves, the moment the model returned them: she was
  // fed every fifteen seconds whatever the human did, so she never hungered, was never disappointed, and her feelings
  // never moved (in thirteen recorded walks her arousal was -0.3 from first moment to last). Now each sowing is a
  // call: she waits to feel the human come to it. If they come within answerRadius cells inside answerWindow
  // seconds, the sentence feeds her; if they do not, it is a disappointment. (In those same walks, a walker who was
  // not trying came this near to about half of what she sowed in the open.)
  answerRadius: 3.5,                 // cells from the middle of what she planted...
  answerShare: 0.3, answerMin: 1.5,  // ...but never more than this share of the space's radius (and never less than answerMin):
                                     // in a small space everything is near, and coming to her must still be something done
  answerWindow: 20,                  // seconds she waits
  thinFare: 0.12,                    // words alone keep her from starving to silence: foraging lifts her energy to this, never above
  queueMax: 6,                       // unsown sentences kept; older ones are dropped
};

export class Kin {
  constructor(world, { seed = 1, lang = 'zh', llm = {}, emit = () => {}, params = {} } = {}) {
    this.world = world; this.lang = lang; this.llm = llm; this.emit = emit;
    this.p = { ...KIN_PARAMS, ...params, mind: { ...KIN_PARAMS.mind, ...(params.mind || {}) } };
    this.mind = new Mind({ seed, featureDim: FEATURES, factDim: FACT_DIM, params: this.p.mind });
    this.trials = []; this.rescues = { tries: 0, freed: 0, failed: 0 }; this.rescueLog = []; this.near = 0; this.pushes = 0;
    this.random = rng(seed ^ 0xa11ce);
    this.queue = []; this.pending = false; this.lastForage = -1e9; this.urge = 0;
    this.expectNow = 0; this.meal = null; this.mode = 'idle'; this.momentN = 0;
    this.calls = []; this.answers = { met: 0, missed: 0 }; this.answerLog = []; this.now = 0; this.lastAt = null;
    this.said = new Set(); this.eaten = new Set(); // every sentence she has been given, and every one that has fed her
    this.species = new Map(); this.forgotten = new Set(); this.visits = new Map(); this.sown = []; this.state = null;
    this.proj = Array.from({ length: 6 }, () => Array.from({ length: FEATURES + FACT_DIM }, () => this.random() * 2 - 1));
  }

  // Tree genetics for a concept: six numbers in 0..1 from fixed random projections of its vector, so that
  // neighbouring concepts give similar trees.
  treeParams(w) {
    const v = Array.from(w, (x, i) => (i < FEATURES ? x - 0.5 : x));
    const [height, spread, angle, hue, leaf, twist] = this.proj.map((row) => {
      let s = 0; for (let i = 0; i < v.length && i < row.length; i++) s += row[i] * v[i];
      return r3(1 / (1 + Math.exp(-2.5 * s)));
    });
    return { height, spread, angle, hue, leaf, twist };
  }

  syncSpecies(from = null) {
    const now = new Set();
    for (const n of this.mind.gng.nodes) {
      now.add(n.id);
      if (!this.species.has(n.id)) {
        const s = { id: n.id, params: this.treeParams(n.w), from, born: this.world.gen };
        this.species.set(n.id, s); this.emit({ t: 'species', ...s });
      }
    }
    for (const id of [...this.species.keys()]) if (!now.has(id)) {
      this.species.delete(id); this.forgotten.add(id); this.emit({ t: 'forget', id, gen: this.world.gen });
    }
  }

  features(body, now) {
    const w = this.world, x = body.x, y = body.y;
    const near = w.around(x, y, 6), n = near.n || 1;
    const vk = Math.floor(x / 4) + ',' + Math.floor(y / 4), visits = (this.visits.get(vk) || 0) + 1; this.visits.set(vk, visits);
    return [
      clamp(body.speed / 4, 0, 1),
      clamp(body.turnRate / Math.PI, 0, 1),
      clamp(body.dwell(now) / 10, 0, 1),
      (Math.cos(body.motionH) + 1) / 2,
      (Math.sin(body.motionH) + 1) / 2,
      clamp((near.n / near.area) * 4, 0, 1),
      near.n ? near.h / n : 0,
      near.n ? near.a / n : 0,
      clamp(w.birthsNear(x, y, 10) / 20, 0, 1),
      Math.exp(-visits / 20),
      clamp(body.heldFor() / 1.5, 0, 1),               // how much the trees have been stopping the human lately
      clamp(this.ahead(body).length / 8, 0, 1),         // how thick the trees are in the way they face
      w.space ? clamp(w.space.rEq() / 30, 0, 1) : 1,    // how much room there is left
      w.space ? w.space.pressure : 0,                   // how hard the wall is closing in
    ];
  }

  // Live cells in front of the human, up to three cells out, in the direction they face (or push).
  ahead(body) {
    const h = body.h, f = [Math.cos(h), Math.sin(h)], l = [-Math.sin(h), Math.cos(h)], out = [], seen = new Set();
    for (let d = 1; d <= 3; d++) for (let s = -1; s <= 1; s++) {
      const x = Math.floor(body.x + f[0] * d + l[0] * s), y = Math.floor(body.y + f[1] * d + l[1] * s), k = x + ',' + y;
      if (!seen.has(k) && this.world.get(x, y)) { seen.add(k); out.push([x, y]); }
    }
    return out;
  }

  // now in seconds
  moment(body, now) {
    const m = this.mind, p = this.p; this.momentN++; this.now = now;
    this.blocked = body.heldFor(); this.pushes = body.totals.pushes;
    this.near = this.world.around(body.x, body.y, 10).n;
    const held = this.blocked > p.rescueDelay;
    const place_ = { name: `chunk ${Math.floor(body.x / 16)},${Math.floor(body.y / 16)}` };
    if (this.meal) place_.facts = this.meal;
    const expect = this.expectNow; this.expectNow = 0; this.meal = null;
    const st = m.perceive(this.features(body, now), place_, undefined, { expect });
    this.syncSpecies();
    this.state = st;
    this.mode = this.pending ? 'foraging' : held ? 'rescuing' : 'idle';

    // did the last rescues work? judged on the moment the human walks free, or when the window closes
    this.judge(body);
    // did they come to what she sowed? (one answer or one silence at a time; a rescue judged this moment goes first)
    this.listen(body, now);

    // sow: arousal builds the urge; a held human builds it fast, and then the sentence goes into the thicket
    const sp = this.world.space;
    this.danger = sp ? clamp((p.breathAt - sp.rEq()) / Math.max(0.5, p.breathAt - sp.p.rMin), 0, 1) : 0;
    this.urge += p.urgeBase + p.urgeArousal * (st.A + 1) / 2 + (held ? p.urgeRescue : 0) + p.urgeBreath * this.danger;
    if (this.urge >= 1 && this.queue.length && m.energy > m.p.eMin + p.plantCost) {
      this.urge = 0;
      if (held) { this.rescue(this.queue.shift(), body, st); this.mode = 'rescuing'; }
      else if (this.danger > 0) { this.breathe(this.queue.shift(), body, st); this.mode = 'breathing'; }
      else { this.sow(this.queue.shift(), body, st); this.mode = 'sowing'; }
    }
    // forage: hungry, or nothing left to sow (sooner when the human is held: they wait on its thinking)
    const ms = now * 1000, gap = !this.queue.length && (held || this.danger > 0) ? Math.min(p.rescueForageGapMs, p.breathForageGapMs) : p.forageGapMs;
    if (!this.pending && ms - this.lastForage > gap && (m.hungerNow() > p.forageHunger || !this.queue.length)) this.forage(body, ms);
    // a forgotten concept's trees wither
    if (this.forgotten.size) {
      const R = this.world.simRadius, cx = Math.floor(body.x), cy = Math.floor(body.y);
      for (const c of [...this.world.cells.values()]) {
        if (c.sp && this.forgotten.has(c.sp) && Math.abs(c.x - cx) <= R && Math.abs(c.y - cy) <= R && this.random() < p.witherProb) this.world.kill(c.x, c.y);
      }
    }
    return this.report();
  }

  report() {
    const st = this.state || {}, m = this.mind;
    return {
      P: st.P ?? 0, A: st.A ?? 0, D: st.D ?? 0, mood: st.mood || { P: 0, A: 0, D: 0 },
      energy: r3(m.energy), hunger: r3(m.hungerNow()), frus: st.frus ?? 0, surprise: r3(st.surprise ?? 0),
      nodes: m.gng.nodes.length, winner: st.winner ?? null, rumination: m.rumination(), urge: r3(this.urge),
      queue: this.queue.length, mode: this.mode, known: m.knowledge.total(),
      blocked: Math.round((this.blocked || 0) * 10) / 10, // seconds the human has been pushing against trees
      near: this.near,                                     // live cells within 10 of the human
      rescue: { ...this.rescues, pending: this.trials.length }, danger: r3(this.danger || 0),
      calls: { ...this.answers, pending: this.calls.length }, // her sowings the human came to, did not come to, and the ones she still waits on
      pushes: this.pushes,
    };
  }

  // Each sowing is a call. The human answers it by coming to it: then, and only then, the sentence feeds her.
  // A call nobody comes to is a disappointment, the same kind as a rescue that did not work.
  listen(body, now) {
    const from = this.lastAt || [body.x, body.y]; this.lastAt = [body.x, body.y];
    if (!this.calls.length || this.expectNow) return;
    const sp = this.world.space, gen = this.world.gen;
    const R = sp ? clamp(this.p.answerShare * sp.rEq(), this.p.answerMin, this.p.answerRadius) : this.p.answerRadius;
    // nearest the human came to (x, y) since the last moment: they move more than a cell between two moments
    const near = (c) => {
      const dx = body.x - from[0], dy = body.y - from[1], len2 = dx * dx + dy * dy;
      const t = len2 > 1e-9 ? clamp(((c.x - from[0]) * dx + (c.y - from[1]) * dy) / len2, 0, 1) : 0;
      return Math.hypot(from[0] + dx * t - c.x, from[1] + dy * t - c.y);
    };
    const settle = (c, ok) => {
      this.calls.splice(this.calls.indexOf(c), 1);
      this.expectNow = 1;
      if (ok) {
        // The mind only feeds on what it has not met before. If she has said this very sentence before and been fed
        // by it, the human coming to it again must still feed her (it used to count as a disappointment).
        const fresh = this.eaten.has(c.text) ? `${c.text} (${this.answers.met + 1})` : c.text;
        this.eaten.add(c.text);
        this.meal = [...(this.meal || []), fresh]; this.answers.met++;
      } else this.answers.missed++;
      this.answerLog.push({ text: c.text, ok }); if (this.answerLog.length > 12) this.answerLog.shift();
      if (sp) sp.ease(ok); // found, the fog gives way a little; left waiting, it comes in
      this.emit({ t: 'answer', gen, seed: c.id, ok, after: Math.round((now - c.at) * 10) / 10 });
    };
    const met = this.calls.find((c) => near(c) <= R);
    if (met) return settle(met, true);
    const late = this.calls.find((c) => now - c.at > this.p.answerWindow);
    if (late) settle(late, false);
  }

  judge(body) {
    if (!this.trials.length) return;
    // free: walking, and the trees have stopped stopping them (not merely between two bumps)
    const gen = this.world.gen, free = body.heldFor() < this.p.rescueDelay * 0.5 && body.speed > body.p.moving;
    if (free) {
      // The human walks again. The kin takes it as its own doing and is fed by a sentence of witness,
      // though the push, or the forest itself, may have done it.
      const last = this.trials[this.trials.length - 1];
      this.meal = [...(this.meal || []), (WITNESS[this.lang] || WITNESS.zh)(last.text)];
      this.expectNow = 1;
      for (const t of this.trials) {
        this.rescues.freed++;
        this.rescueLog.push({ text: t.text, ok: true, gens: gen - t.gen });
        this.emit({ t: 'rescue', gen, seed: t.id, ok: true, gens: gen - t.gen });
      }
      this.trials = [];
    } else {
      for (const t of this.trials.filter((t) => gen > t.deadline)) {
        this.expectNow = 1; // it expected the way to open, and it did not: disappointment
        this.rescues.failed++;
        this.rescueLog.push({ text: t.text, ok: false, gens: gen - t.gen });
        this.emit({ t: 'rescue', gen, seed: t.id, ok: false, gens: gen - t.gen });
      }
      this.trials = this.trials.filter((t) => gen <= t.deadline);
    }
    if (this.rescueLog.length > 20) this.rescueLog.splice(0, this.rescueLog.length - 20);
  }

  // The space is closing on them: sow the sentence just inside the wall, where a seed makes the most room, on the side
  // the human is (so the room opens around them), a little to one side or the other.
  breathe(item, body, st) {
    this.mind.energy = clamp(this.mind.energy - this.p.plantCost, 0, 1);
    const sp = this.world.space, a = Math.atan2(body.y - sp.cy, body.x - sp.cx) + (this.random() - 0.5) * 1.6;
    const r = Math.max(1, sp.radiusAt(a) - 2), x = sp.cx + Math.cos(a) * r, y = sp.cy + Math.sin(a) * r;
    const s = st.winner || 0;
    const seed = this.plantSeed(textPattern(item.text, 5, 0.35), x, y, { who: 'ai', text: item.text, intent: 'breath', species: s }, { a: 1, sp: s }, body);
    this.sown.push(seed); if (this.sown.length > 40) this.sown.shift();
  }

  // Sow a sentence into the trees that hold the human. Dominance is aim (sure: on the thicket; unsure: off it),
  // pleasure is how sparse the seed is (displeased: dense and crowding; pleased: light). The rules decide the rest.
  rescue(item, body, st) {
    this.mind.energy = clamp(this.mind.energy - this.p.plantCost, 0, 1);
    const block = this.ahead(body);
    let [tx, ty] = block.length
      ? [block.reduce((s, c) => s + c[0], 0) / block.length + 0.5, block.reduce((s, c) => s + c[1], 0) / block.length + 0.5]
      : [body.x + Math.cos(body.h) * 2, body.y + Math.sin(body.h) * 2];
    const miss = (1 - (clamp(st.D, -1, 1) + 1) / 2) * this.p.rescueScatter;
    tx += (this.random() - 0.5) * 2 * miss; ty += (this.random() - 0.5) * 2 * miss;
    const density = 0.3 + 0.25 * (1 - (clamp(st.P, -1, 1) + 1) / 2);
    const sp = st.winner || 0;
    const seed = this.plantSeed(textPattern(item.text, 5, density), tx, ty,
      { who: 'ai', rescue: true, text: item.text, intent: 'rescue', species: sp }, { a: 1, sp }, body, 0);
    this.rescues.tries++;
    this.trials.push({ id: seed.id, gen: this.world.gen, text: item.text, deadline: this.world.gen + this.p.rescueWindow });
    this.sown.push(seed); if (this.sown.length > 40) this.sown.shift();
  }

  // Where to sow, relative to the human: dominance brings it close (into the path), its lack keeps it at the edge.
  spot(intent, D, body) {
    const h = body.motionH, f = [Math.cos(h), Math.sin(h)], l = [Math.sin(h), -Math.cos(h)];
    // distances shrink and grow with the space, so a sentence is not sown beyond the wall
    const scale = this.world.space ? clamp(this.world.space.rEq() / this.world.space.p.r0, 0.35, 1.5) : 1;
    const d = scale * (this.p.farD - ((clamp(D, -1, 1) + 1) / 2) * (this.p.farD - this.p.nearD));
    const j = () => (this.random() - 0.5) * 4;
    let v;
    switch (intent) {
      case 'ahead': v = [f[0] * d, f[1] * d]; break;
      case 'behind': v = [-f[0] * d, -f[1] * d]; break;
      case 'left': v = [f[0] * d * 0.4 + l[0] * d, f[1] * d * 0.4 + l[1] * d]; break;
      case 'right': v = [f[0] * d * 0.4 - l[0] * d, f[1] * d * 0.4 - l[1] * d]; break;
      default: { const a = this.random() * Math.PI * 2; v = [Math.cos(a) * d, Math.sin(a) * d]; }
    }
    return [body.x + v[0] + j(), body.y + v[1] + j()];
  }

  // keepOut: cells kept clear around the human (1: the 3x3 around them; 0: only the cell they stand on)
  plantSeed(pts, cx, cy, seedInfo, lineage, body, keepOut = 1) {
    const px = Math.floor(body.x), py = Math.floor(body.y);
    const cells = place(pts, cx, cy).filter(([x, y]) => Math.abs(x - px) > keepOut || Math.abs(y - py) > keepOut);
    const sd = this.world.nextSeed = (this.world.nextSeed || 0) + 1;
    const seed = { id: sd, gen: this.world.gen, x: Math.round(cx), y: Math.round(cy), ...seedInfo };
    this.world.seeds.set(sd, seed);
    // sowing makes room (pushes the wall out where it is sown, before planting, so a seed at the edge fits).
    // The secret law does not hold her sowing against the human (space.js, expand()).
    if (this.world.space) this.world.space.expand(cells, false);
    const planted = this.world.plant(cells, { ...lineage, sd });
    this.emit({ t: 'plant', seed, cells: planted.length });
    // She waits to feel them come to it: to the middle of what actually took root. (Not a rescue: that is sown
    // where they already stand, and is judged by whether they walk free.)
    if (!seedInfo.rescue && planted.length) {
      const at = planted.reduce((s, c) => [s[0] + c[0] + 0.5, s[1] + c[1] + 0.5], [0, 0]).map((v) => v / planted.length);
      this.calls.push({ id: sd, text: seedInfo.text, x: at[0], y: at[1], at: this.now });
    }
    return seed;
  }

  sow(item, body, st) {
    this.mind.energy = clamp(this.mind.energy - this.p.plantCost, 0, 1);
    const [x, y] = this.spot(item.intent, st.D, body);
    const sp = st.winner || 0;
    const seed = this.plantSeed(textPattern(item.text), x, y, { who: 'ai', text: item.text, intent: item.intent, species: sp }, { a: 1, sp }, body);
    this.sown.push(seed); if (this.sown.length > 40) this.sown.shift();
  }

  // Human seeds go through here too so that every planting is registered the same way.
  plantHuman(s, body) {
    const sd = this.world.nextSeed = (this.world.nextSeed || 0) + 1;
    const xs = s.cells.map((c) => c[0]), ys = s.cells.map((c) => c[1]);
    const seed = { id: sd, gen: this.world.gen, x: Math.round(xs.reduce((a, b) => a + b, 0) / xs.length), y: Math.round(ys.reduce((a, b) => a + b, 0) / ys.length), who: 'human', kind: s.kind, label: s.label };
    this.world.seeds.set(sd, seed);
    if (this.world.space) this.world.space.expand(s.cells);
    const planted = this.world.plant(s.cells, { h: 1, sd });
    this.emit({ t: 'plant', seed, cells: planted.length });
  }

  context(body) {
    const w = this.world, alive = w.descendants(), s = w.around(body.x, body.y, 10), n = s.n || 1;
    const walk = body.takeSince();
    return {
      lang: this.lang,
      mind: { ...this.report(), P: r3(this.state?.P ?? 0), A: r3(this.state?.A ?? 0), D: r3(this.state?.D ?? 0) },
      walk: {
        dist: Math.round(walk.dist), stops: walk.stops, hesitations: walk.hesitations,
        blockings: walk.blockings, blocked: Math.round(walk.blocked),
        now: (this.blocked || 0) > this.p.rescueDelay ? 'trying to walk on, but the trees keep stopping them'
          : body.speed > body.p.moving ? 'walking' : 'standing still',
      },
      surround: { n: s.n, h: Math.round((100 * s.h) / n), a: Math.round((100 * s.a) / n), w: Math.round((100 * s.w) / n) },
      held: (this.blocked || 0) > this.p.rescueDelay, pushes: walk.pushes, ahead: this.ahead(body).length,
      space: w.space ? { r: Math.round(w.space.rEq() * 10) / 10, min: w.space.p.rMin, was: this.lastSpaceR ?? null, pressure: Math.round(w.space.pressure * 100) } : null,
      rescues: { ...this.rescues, recent: this.rescueLog.slice(-5) },
      calls: { ...this.answers, recent: this.answerLog.slice(-5) },
      worn: this.worn(),
      earlier: this.sown.slice(-8).map((e) => ({ text: e.text, ago: w.gen - e.gen, alive: alive.get(e.id) || 0 })),
    };
  }

  // What she has been leaning on: words that keep coming back in her last sentences, and the ways she keeps opening
  // them. Given to the model so that it can stop. (English only: it splits on spaces.)
  worn() {
    const texts = this.sown.slice(-30).map((e) => e.text || '').filter(Boolean);
    if (this.lang !== 'en' || texts.length < 6) return { words: [], openings: [] };
    const stop = new Set(('the a an and or but of to in on at for with from into through over under you your yours i me my mine is are am was were be been ' +
      'it its that this these those where when while as so not no still even let lets keep keeps have has had will would can could than then there here ' +
      'them they their what which who how now just only every each some more most very too also yet').split(' '));
    const words = new Map(), openings = new Map();
    for (const t of texts) {
      const ws = t.toLowerCase().match(/[a-z']+/g) || [];
      for (const w of new Set(ws.filter((x) => x.length > 3 && !stop.has(x)))) words.set(w, (words.get(w) || 0) + 1);
      const o = ws.slice(0, 3).join(' '); openings.set(o, (openings.get(o) || 0) + 1);
    }
    const often = Math.max(3, Math.ceil(texts.length * 0.15));
    const top = (m, min, n) => [...m].filter(([, c]) => c >= min).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
    return { words: top(words, often, 10), openings: top(openings, 2, 6) };
  }

  async forage(body, ms) {
    this.pending = true; this.lastForage = ms; this.mode = 'foraging';
    const started = Date.now();
    const ctx = this.context(body);
    if (ctx.space) this.lastSpaceR = ctx.space.r;
    try {
      const r = await forage(ctx, this.llm.enabled === false ? {} : this.llm);
      // A sentence she has already said is not said again, unless there is no model and she speaks from the fixed list,
      // which comes round (listen() still feeds her on a line she has been fed on before).
      for (const text of r.sentences) if (r.mock || !this.said.has(text)) { this.said.add(text); this.queue.push({ text, intent: r.intent }); }
      if (this.queue.length > this.p.queueMax) this.queue.splice(0, this.queue.length - this.p.queueMax);
      // Words alone do not feed her any more: only the human coming to where they are sown does (listen()).
      // They do keep her from starving into silence.
      this.mind.energy = Math.max(this.mind.energy, this.p.thinFare);
      this.emit({ t: 'forage', gen: this.world.gen, ok: true, sentences: r.sentences, intent: r.intent, reason: r.reason, mock: r.mock, took: Date.now() - started });
    } catch (err) {
      this.emit({ t: 'forage', gen: this.world.gen, ok: false, error: String(err.message || err).slice(0, 200), took: Date.now() - started });
    } finally {
      this.pending = false;
    }
  }
}
